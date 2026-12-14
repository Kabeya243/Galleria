import { GetObjectCommand } from "@aws-sdk/client-s3";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getR2Bucket, getR2Client, isR2Configured, r2PublicUrl } from "@/lib/r2";

export const runtime = "nodejs";

// Serve an R2-stored artwork image same-origin. R2 public URLs cannot be
// used as WebGL textures: three.js loads textures with crossOrigin
// "anonymous" and the bucket has no CORS policy, so the load fails and
// useTexture throws, crashing the whole editor (the "Replace image"
// crash). Served from this same-origin route the image needs no CORS, so
// the texture loads and the wall shows the image. The upload proxy
// (/api/uploads/r2) returns this URL instead of the raw R2 public URL.
// Access mirrors the legacy database-image route: a public exhibition's
// images are open to anyone, otherwise only the owner may see them (a
// just-uploaded image, not attached to a saved artwork yet, is only
// visible to the user whose id is in the key, so the editor preview
// works right after upload, before saving).
const CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
};

type RouteContext = { params: Promise<{ key: string[] }> };

export async function GET(_request: Request, { params }: RouteContext) {
  const { key } = await params;
  const objectKey = key.join("/");
  // Artwork uploads (uploads/<userId>/<uuid>) et images importées
  // depuis l'éditeur Atelier (atelier/uploads/<userId>/<uuid>, sans
  // tirets) : les secondes rejoignent la bibliothèque et peuvent être
  // réutilisées dans une expo, donc elles se servent ici avec les
  // mêmes règles d'accès (publique si l'œuvre est dans une expo
  // publique, sinon propriétaire seulement).
  const match = /^(?:uploads\/([A-Za-z0-9_-]+)\/([a-f0-9-]{36})|atelier\/uploads\/([A-Za-z0-9_-]+)\/([a-f0-9]{32}))\.(png|jpe?g|webp|avif|heic|heif)$/i.exec(objectKey);
  if (!match) return NextResponse.json({ error: "Image not found." }, { status: 404 });
  const ownerId = match[1] ?? match[3];
  const extension = match[5].toLowerCase();
  if (!isR2Configured()) return NextResponse.json({ error: "Image not found." }, { status: 404 });

  const servingUrl = `/api/r2/${objectKey}`;
  const publicUrl = r2PublicUrl(objectKey);
  const imageMatch = {
    OR: [
      { imageUrl: servingUrl },
      { imageUrl: publicUrl },
      // A stored public URL from an older R2 host still ends with the
      // same key, so match the suffix instead of the exact host — a
      // public exhibition's cover used to 404 here for visitors when
      // the host had changed, and the card showed a black box.
      { imageUrl: { endsWith: `/${objectKey}` } },
    ],
  };
  // The same image can back several artwork rows (a library copy hung
  // in a public show and in a draft duplicate of it, for instance).
  // It is public if ANY of those rows sits in a public exhibition:
  // a plain findFirst could land on the draft row and 404 every
  // visitor of the public show, which is what happened to the
  // Fatoumata Diabaté exhibition (public show + draft duplicate
  // sharing the same uploads).
  const publicArtwork = await db.artwork.findFirst({
    where: { ...imageMatch, exhibition: { status: "public" } },
    select: { id: true },
  });
  let isPublic = Boolean(publicArtwork);
  if (!isPublic) {
    // Magazine images are uploaded through the same presign flow but are
    // attached to an article, not an artwork: a published article's
    // cover and body images are public, exactly like a public
    // exhibition's works. Without this, the editor preview (owner
    // session) showed them while every visitor got a 404.
    const article = await db.magazineArticle.findFirst({
      where: {
        status: "published",
        OR: [
          { coverImageUrl: servingUrl },
          { coverImageUrl: publicUrl },
          { coverImageUrl: { endsWith: `/${objectKey}` } },
          { content: { contains: servingUrl } },
          { content: { contains: `/${objectKey}` } },
        ],
      },
      select: { id: true },
    });
    isPublic = Boolean(article);
  }
  if (!isPublic) {
    // A creator avatar is public identity, shown next to their name on
    // public pages (the exhibition header, for one). It is uploaded
    // through the same flow and stored in the owner's profile row
    // (SavedWork kind "profile", data = { avatarUrl, bio }), attached
    // to no artwork, so without this the Lakisa Official avatar 404'd
    // for every visitor while the owner saw it fine.
    const profile = await db.savedWork.findFirst({
      where: { userId: ownerId, kind: "profile", data: { contains: objectKey } },
      select: { data: true },
    });
    if (profile) {
      try {
        const parsed = JSON.parse(profile.data) as { avatarUrl?: unknown };
        isPublic =
          typeof parsed.avatarUrl === "string" &&
          (parsed.avatarUrl === servingUrl || parsed.avatarUrl.endsWith(`/${objectKey}`));
      } catch {
        isPublic = false;
      }
    }
  }
  if (!isPublic) {
    const artwork = await db.artwork.findFirst({
      where: imageMatch,
      select: { exhibition: { select: { ownerId: true } } },
    });
    if (artwork) {
      const user = await getCurrentUser();
      if (!user || user.id !== artwork.exhibition.ownerId) {
        return NextResponse.json({ error: "Image not found." }, { status: 404 });
      }
    } else {
      // Not attached to a saved artwork yet (just uploaded): only its
      // owner may see it, so the preview works right after upload.
      const user = await getCurrentUser();
      if (!user || user.id !== ownerId) {
        return NextResponse.json({ error: "Image not found." }, { status: 404 });
      }
    }
  }

  try {
    const object = await getR2Client().send(
      new GetObjectCommand({ Bucket: getR2Bucket(), Key: objectKey }),
    );
    if (!object.Body) return NextResponse.json({ error: "Image not found." }, { status: 404 });
    const bytes = await object.Body.transformToByteArray();
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "Content-Type": object.ContentType ?? CONTENT_TYPES[extension] ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": isPublic ? "public, max-age=3600" : "private, no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "Image not found." }, { status: 404 });
  }
}

// Atelier uploads — presigned PUT URL for direct-to-R2 image uploads.
// Same pattern as /api/uploads/presign: the browser PUTs the file
// straight to R2, so the bytes never pass through Vercel and the 4.5 MB
// request-body cap does not apply. Unlike the artwork presign route,
// there is NO size cap here on purpose: the Atelier editor accepts
// images of any size. Only raster images go through this route — SVG
// files must use the server proxy (/api/atelier/uploads POST), which
// runs the UNSAFE_SVG safety check server-side before storing.
// The returned `url` is the same-origin serving URL
// (/api/atelier/file/…), exactly as if the file had come through the
// proxy. The browser PUT needs the bucket CORS policy (PUT from the
// site origin, Content-Type header allowed) — the same policy the
// artwork direct uploads already rely on.

import { randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getR2Bucket, getR2Client, isR2Configured } from "@/lib/r2";
import { atelierFileUrl, atelierUploadKey } from "@/lib/atelier-store";

export const runtime = "nodejs";

const RASTER_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ detail: "Connectez-vous pour importer une image." }, { status: 401 });
  if (!isR2Configured()) {
    return NextResponse.json({ detail: "Le stockage des images n’est pas configuré." }, { status: 501 });
  }

  let body: { filename?: unknown; contentType?: unknown; size?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ detail: "Envoyez le nom, le type et la taille du fichier." }, { status: 400 });
  }

  const contentType = typeof body.contentType === "string" ? body.contentType.toLowerCase() : "";
  const extension = RASTER_TYPES[contentType];
  if (!extension) {
    return NextResponse.json(
      { detail: "Import direct réservé aux images JPG, PNG et WebP (les SVG passent par le serveur)." },
      { status: 415 },
    );
  }
  const size = typeof body.size === "number" ? body.size : 0;
  if (!Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ detail: "Taille de fichier invalide." }, { status: 400 });
  }

  const fileName = `${randomUUID().replace(/-/g, "")}.${extension}`;
  const key = atelierUploadKey(user.id, fileName);
  const uploadUrl = await getSignedUrl(
    getR2Client(),
    new PutObjectCommand({ Bucket: getR2Bucket(), Key: key, ContentType: contentType }),
    // One hour: a very large upload on a slow connection takes a while,
    // and a signature that expires mid-upload fails the whole PUT.
    { expiresIn: 3600 },
  );
  return NextResponse.json({ uploadUrl, url: atelierFileUrl(key), key, contentType }, { status: 200 });
}

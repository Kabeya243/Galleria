// Atelier editor — standalone page. The Atelier Kiggundu design editor
// (Fabric.js canvas + server-side PDF/JPG/PNG export) hosted inside SANAA,
// replacing the old 50-template print-based portfolio builder (deleted
// 8 Nov 2026 on Kabeya's decision). Owner-only: the user's own artworks
// are available inside the editor ("Mes œuvres" tab) as placeable images.
//
// Like Canva, the tool opens on a home page (AtelierHome: saved designs
// + templates) and the editor opens after a choice — ?project=<id> for a
// saved design, ?template=<id> for a template, ?new=1 for a blank page.
// The page is NOT wrapped in the platform shell: like Canva, the editor
// owns the screen. The platform menu (Sidebar) stays on the Atelier
// home page only; once the editor is open, only the editor's own menu
// remains (its top bar links back to /tools/portfolio-pdf).

import { redirect } from "next/navigation";
import Sidebar from "@/components/sidebar";
import AtelierEditor from "@/components/atelier-editor";
import AtelierHome from "@/components/atelier-home";
import { getCurrentUser } from "@/lib/auth";
import { requireToolAccess } from "@/lib/subscriptions";
import { logToolUse } from "@/lib/tool-use";
import { listLibraryWorks } from "@/lib/library";
import { db } from "@/lib/db";

export const metadata = {
  title: "Atelier: Lakisa",
  description:
    "Design posters, posts, CVs, invitations and presentations in the Atelier editor (8 original templates, text, shapes, images and your own artworks) and export a real vector PDF, JPG or PNG.",
};

export default async function PortfolioPdfRoute({
  searchParams,
}: {
  searchParams: Promise<{ project?: string; template?: string; new?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  await requireToolAccess(user, "portfolio-pdf");
  await logToolUse("portfolio-pdf", user.id);
  const params = await searchParams;
  const projectId = typeof params.project === "string" ? params.project : "";
  const templateId = typeof params.template === "string" ? params.template : "";
  const openEditor = projectId !== "" || templateId !== "" || params.new !== undefined;
  const [exhibitionCount, artworks, libraryWorks] = await Promise.all([
    db.exhibition.count({ where: { ownerId: user.id } }),
    db.artwork.findMany({
      where: { exhibition: { ownerId: user.id } },
      select: { id: true, title: true, imageUrl: true },
      orderBy: { createdAt: "desc" },
    }),
    // Only the editor needs the works; the home page skips the
    // library read (and its backfill) entirely.
    openEditor ? listLibraryWorks(user.id) : Promise.resolve([]),
  ]);
  // "Mes œuvres" is fed by the central library first, then by
  // exhibition artworks whose image is not already in the library,
  // deduplicated by image URL (the documents page pattern), so a
  // library-only work is placeable here too and nothing shows twice.
  const seenImages = new Set<string>();
  const pickerArtworks: { id: string; title: string; imageUrl: string }[] = [];
  for (const work of libraryWorks) {
    if (!work.imageUrl || seenImages.has(work.imageUrl)) continue;
    seenImages.add(work.imageUrl);
    pickerArtworks.push({ id: work.id, title: work.title, imageUrl: work.imageUrl });
  }
  for (const artwork of artworks) {
    if (!artwork.imageUrl || seenImages.has(artwork.imageUrl)) continue;
    seenImages.add(artwork.imageUrl);
    pickerArtworks.push({ id: artwork.id, title: artwork.title, imageUrl: artwork.imageUrl });
  }

  return (
    <div className="atelier-standalone-page">
      {!openEditor && <Sidebar user={user} active="tools" exhibitionCount={exhibitionCount} collapsible />}
      <div className={openEditor ? "atelier-standalone-main atelier-standalone-main--full" : "atelier-standalone-main"}>
        {openEditor ? (
          <AtelierEditor
            key={projectId}
            standalone
            artworks={pickerArtworks}
          />
        ) : (
          <AtelierHome />
        )}
      </div>
    </div>
  );
}

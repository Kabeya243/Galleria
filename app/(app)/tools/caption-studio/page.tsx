import { redirect } from "next/navigation";
import CaptionStudio from "@/components/caption-studio";
import ToolsShell from "@/components/tools-shell";
import { getCurrentUser } from "@/lib/auth";
import { requireToolAccess } from "@/lib/subscriptions";
import { logToolUse } from "@/lib/tool-use";
import { db } from "@/lib/db";

export const metadata = {
  title: "Caption Studio: Lakisa Tools",
  description:
    "Ready to post captions for an artwork in seconds: pick a work, choose the platform and the tone, then copy one of three options, with hashtags and alt text.",
};

export default async function CaptionStudioRoute() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  await requireToolAccess(user, "caption-studio");
  await logToolUse("caption-studio", user.id);
  const exhibitionCount = await db.exhibition.count({ where: { ownerId: user.id } });
  return (
    <ToolsShell
      user={user}
      exhibitionCount={exhibitionCount}
      redesign
      redesignActive="caption"
      title="captionStudio"
      eyebrow="captionStudioEyebrow"
      description="captionStudioDesc"
    >
      <CaptionStudio userName={user.name} />
    </ToolsShell>
  );
}

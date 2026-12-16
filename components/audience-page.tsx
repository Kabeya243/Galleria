"use client";

import Link from "next/link";
import ToolsShell from "@/components/tools-shell";
import { useT, type DictionarySection } from "@/lib/i18n";
import styles from "./tools.module.css";

// One layout for the four audience pages (artists, curators, galleries,
// collectors): what SANAA does for them, in a few plain lines, and where to
// start. The copy is SANAA's own. Title, eyebrow, description and points
// are dictionary keys (lib/i18n.ts, section "toolpages") so the pages
// switch language with the rest of the site.
export default function AudiencePage({
  user,
  exhibitionCount,
  title,
  eyebrow,
  description,
  points,
  links = [],
}: {
  user: { id: string; name: string; email: string; isAdmin?: boolean };
  exhibitionCount: number;
  title: DictionarySection<"toolpages">;
  eyebrow: DictionarySection<"toolpages">;
  description: DictionarySection<"toolpages">;
  points: { heading: DictionarySection<"toolpages">; text: DictionarySection<"toolpages"> }[];
  // Direct links to the live tools this audience uses most, so the
  // page is not a dead end that only points at the full hub.
  links?: { href: string; label: DictionarySection<"tools"> }[];
}) {
  const t = useT();
  return (
    <ToolsShell
      user={user}
      exhibitionCount={exhibitionCount}
      title={title}
      eyebrow={eyebrow}
      description={description}
    >
      <div className={styles.audiencePoints}>
        {points.map((point) => (
          <div key={point.heading}>
            <h3>{t("toolpages", point.heading)}</h3>
            <p>{t("toolpages", point.text)}</p>
          </div>
        ))}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {links.map((link) => (
          <Link key={link.href} href={link.href} className="galleries-open-button">
            {t("tools", link.label)}
          </Link>
        ))}
        <Link href="/tools" className="galleries-open-button">
          {t("toolpages", "seeAllTools")}
        </Link>
      </div>
    </ToolsShell>
  );
}

"use client";

import { usePathname } from "next/navigation";

// Filigrane Lakisa : le cube en fil de fer en arrière-plan de toutes les
// pages du site (voir .site-watermark dans app/globals.css). Les routes
// plein écran sont exclues : le visualiseur 3D des expositions
// (/exhibition, /embed), le constructeur 3D (/editor), l'outil de
// capture (/capture) et l'éditeur Atelier (/tools/portfolio-pdf), qui
// ont leur propre fond et ne doivent pas être recouverts.
const EXCLUDED_PREFIXES = [
  "/exhibition/",
  "/embed/",
  "/editor/",
  "/capture/",
  "/tools/portfolio-pdf",
];
const EXCLUDED_EXACT = ["/exhibition", "/embed", "/editor", "/capture"];

export default function SiteWatermark() {
  const pathname = usePathname() || "";
  const excluded =
    EXCLUDED_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ||
    EXCLUDED_EXACT.includes(pathname);
  if (excluded) return null;
  return <div aria-hidden="true" className="site-watermark" />;
}

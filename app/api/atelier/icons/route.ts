// Atelier icons API — the editor's icon catalogue (1634 Boxicons,
// boxicons.com, MIT licence): Contour (regular), Plein (solid), Logos.
// Public data (icon names only, no login needed): the editor fetches
// it once when the Elements tab opens. The SVG files themselves are
// served from public/atelier/icons/<category>/<id>.svg.

import { NextResponse } from "next/server";
import { ATELIER_ICONS, ATELIER_ICONS_POPULAR } from "@/lib/atelier-icons";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({ icons: ATELIER_ICONS, popular: ATELIER_ICONS_POPULAR });
}

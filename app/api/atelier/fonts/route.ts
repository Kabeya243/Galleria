// Atelier fonts API — the editor's font catalogue (108 fonts): the 8
// built-ins plus 100 Google Fonts organised by type. Public data
// (a subset of the Google Fonts catalogue), no login needed: the
// editor fetches it once and loads each Google Font on demand.

import { NextResponse } from "next/server";
import { ATELIER_FONTS } from "@/lib/atelier-fonts";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({ fonts: ATELIER_FONTS });
}

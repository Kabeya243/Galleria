import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { deleteLibraryWorkAndCopies, updateLibraryWork } from "@/lib/library";

type RouteContext = { params: Promise<{ id: string }> };

// Update the details of one library work (title, artist, year,
// medium, dimensions, description, frame, tags). The media URL never
// changes here: it is the work's identity. Copies already hanging in
// exhibitions keep their own details; the new details apply to future
// reuses.
export async function PATCH(request: Request, { params }: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in to edit an artwork." }, { status: 401 });
  const { id } = await params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid artwork details." }, { status: 400 });
  }
  const data = body as Record<string, unknown>;
  const clean = (value: unknown, max = 500): string =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
  const title = clean(data.title, 200);
  if (data.title !== undefined && !title) {
    return NextResponse.json({ error: "A title is required." }, { status: 400 });
  }
  const rawTags = Array.isArray(data.tags)
    ? data.tags
    : typeof data.tags === "string"
      ? data.tags.split(",")
      : [];
  const tags = [
    ...new Set(
      rawTags
        .filter((tag): tag is string => typeof tag === "string")
        .map((tag) => tag.trim().toLowerCase())
        .filter((tag) => tag.length > 0 && tag.length <= 40),
    ),
  ].slice(0, 20);
  const result = await updateLibraryWork(user.id, id, {
    ...(data.title !== undefined ? { title } : {}),
    ...(data.artist !== undefined ? { artist: clean(data.artist, 200) } : {}),
    ...(data.year !== undefined ? { year: clean(data.year, 20) } : {}),
    ...(data.medium !== undefined ? { medium: clean(data.medium, 200) } : {}),
    ...(data.dimensions !== undefined ? { dimensions: clean(data.dimensions, 100) } : {}),
    ...(data.description !== undefined ? { description: clean(data.description, 2000) } : {}),
    // A custom Frame Studio configuration is an encoded string
    // well over 200 characters: keep the same ceiling as the
    // artwork frame validation so it is never truncated.
    ...(data.frame !== undefined ? { frame: clean(data.frame, 2100) } : {}),
    ...(data.tags !== undefined ? { tags } : {}),
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ work: result.work });
}

// Delete one work from the library — the one explicit, confirmed
// delete. It removes the library row AND every copy hanging in the
// signed-in user's exhibitions (same image), otherwise the next
// library read would backfill the row straight back from the copy
// still on the wall. The R2 file itself is never deleted. Deleting a
// single copy from an exhibition (DELETE /api/artworks/[id]) is a
// different, non-destructive act: it only ever removes that copy.
export async function DELETE(_request: Request, { params }: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in to delete an artwork." }, { status: 401 });
  const { id } = await params;
  const result = await deleteLibraryWorkAndCopies(user.id, id);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, deletedCopies: result.deletedCopies });
}

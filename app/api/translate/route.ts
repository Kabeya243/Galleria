import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getProvider } from "@/lib/ai-providers";
import type { Locale } from "@/lib/i18n";
import { alreadyInLocale, isTranslateLocale, TRANSLATE_LANGUAGE_NAMES } from "@/lib/translate-shared";

// Curatorial text translation for the public exhibition page
// (16 Dec 2026, Kabeya: "traduire aussi le curatorial texte quand on
// change de langue depuis la page des expos").
//
// POST { texts: string[], targetLocale } -> { translations: string[] }
// Display only: the stored curatorial text is never modified, and any
// failure answers with the original texts so the wall never breaks.
//
// This route is public (visitors are anonymous), so it is kept tight
// to protect the site's Gemini quota: few short texts per call, a
// per-IP rate limit, a server-side cache keyed by text hash + locale,
// and a source-language check that skips the model entirely when the
// text already reads as the target language. Translation goes through
// the shared provider adapter (lib/ai-providers.ts, gemini-3.5-flash
// with minimal thinking since commit 822c7e3).

export const dynamic = "force-dynamic";

const MAX_TEXTS = 4;
const MAX_TEXT_CHARS = 2000;
const MAX_TOTAL_CHARS = 4000;
const CACHE_MAX_ENTRIES = 500;
const RATE_LIMIT_PER_MINUTE = 10;

// Server cache: sha256(text) + locale -> translation. Module scope,
// so it lives as long as the serverless instance does; the client
// cache (lib/translate-client.ts) covers repeat visits.
const cache = new Map<string, string>();

// Per-IP request timestamps for the rate limit, pruned on each call.
const rateBuckets = new Map<string, number[]>();

function cacheKey(text: string, locale: Locale): string {
  return `${locale}:${createHash("sha256").update(text).digest("hex")}`;
}

function rateLimited(request: Request): boolean {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown";
  const now = Date.now();
  const recent = (rateBuckets.get(ip) ?? []).filter((at) => now - at < 60_000);
  if (recent.length >= RATE_LIMIT_PER_MINUTE) {
    rateBuckets.set(ip, recent);
    return true;
  }
  recent.push(now);
  rateBuckets.set(ip, recent);
  if (rateBuckets.size > 1000) {
    for (const [key, stamps] of rateBuckets) {
      if (stamps.every((at) => now - at >= 60_000)) rateBuckets.delete(key);
    }
  }
  return false;
}

/** Extract the JSON string array from a model reply, or null. */
function parseTranslations(reply: string, expected: number): string[] | null {
  const start = reply.indexOf("[");
  const end = reply.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(reply.slice(start, end + 1)) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== expected) return null;
    if (!parsed.every((entry) => typeof entry === "string" && entry.trim())) return null;
    return parsed as string[];
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const { texts, targetLocale } = (body ?? {}) as { texts?: unknown; targetLocale?: unknown };
  if (
    !isTranslateLocale(targetLocale) ||
    !Array.isArray(texts) ||
    texts.length === 0 ||
    texts.length > MAX_TEXTS ||
    !texts.every((text) => typeof text === "string" && text.length <= MAX_TEXT_CHARS) ||
    texts.reduce((sum: number, text: string) => sum + text.length, 0) > MAX_TOTAL_CHARS
  ) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const originals = texts as string[];
  const locale = targetLocale as Locale;

  // Resolve everything that needs no model call first: empty texts,
  // texts already in the target language, and cache hits.
  const translations: (string | null)[] = originals.map((text) => {
    if (!text.trim() || alreadyInLocale(text, locale)) return text;
    return cache.get(cacheKey(text, locale)) ?? null;
  });
  const pendingIndexes = translations
    .map((value, index) => (value === null ? index : -1))
    .filter((index) => index >= 0);
  if (pendingIndexes.length === 0) {
    return NextResponse.json({ translations });
  }

  // Rate limit and provider problems fall back to the original text:
  // the visitor keeps reading the wall, just untranslated.
  if (rateLimited(request)) {
    return NextResponse.json({
      translations: translations.map((value, index) => value ?? originals[index]),
    });
  }
  const provider = getProvider();
  if (!provider) {
    return NextResponse.json({
      translations: translations.map((value, index) => value ?? originals[index]),
    });
  }

  const pendingTexts = pendingIndexes.map((index) => originals[index]);
  const language = TRANSLATE_LANGUAGE_NAMES[locale];
  try {
    const result = await provider.generateText(
      [
        {
          role: "system",
          content:
            `You translate curatorial wall texts for an art gallery into ${language}. ` +
            "Translate faithfully and naturally, keeping the tone of a gallery text. " +
            "Keep proper names untranslated: artist names, exhibition titles, series titles, place names and the gallery name Lakisa stay exactly as written. " +
            "Keep line breaks. Do not add commentary, notes or quotation marks around the translation. " +
            `If a text is already in ${language}, return it unchanged. ` +
            "Reply with a JSON array of strings only, one translation per input text, in the same order.",
        },
        {
          role: "user",
          content: `Translate these ${pendingTexts.length} text(s) into ${language}. Input JSON array:\n${JSON.stringify(pendingTexts)}`,
        },
      ],
      { temperature: 0.2, maxTokens: 2048 },
    );
    const parsed = parseTranslations(result.text, pendingTexts.length);
    if (!parsed) throw new Error("Unparsable translation reply.");
    pendingIndexes.forEach((index, position) => {
      const translated = parsed[position];
      translations[index] = translated;
      if (cache.size >= CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest) cache.delete(oldest);
      }
      cache.set(cacheKey(originals[index], locale), translated);
    });
  } catch (error) {
    // Silent fallback to the originals below; logged for diagnosis.
    console.error("Curatorial translation failed:", error instanceof Error ? error.message : error);
  }
  return NextResponse.json({
    translations: translations.map((value, index) => value ?? originals[index]),
  });
}

// Shared helpers for curatorial text translation (16 Dec 2026).
//
// The public exhibition page translates the curatorial wall text into
// the visitor's chosen locale (lib/i18n.ts). The stored text is never
// modified: translation is display only, cached on the client and on
// the server, and every failure falls back to the original silently.
//
// This module is imported by both the client hook
// (lib/translate-client.ts) and the API route (app/api/translate), so
// it must stay free of server-only and browser-only code.

import type { Locale } from "@/lib/i18n";

// The eleven locales, mirrored from lib/i18n.ts. That module carries
// React hooks, so server code cannot import its values; the type
// import above is erased at build time and is safe on both sides.
export const TRANSLATE_LOCALES: Locale[] = ["en", "fr", "de", "it", "es", "pt", "zh", "ja", "ko", "sw", "ln"];

export function isTranslateLocale(value: unknown): value is Locale {
  return typeof value === "string" && (TRANSLATE_LOCALES as string[]).includes(value);
}

/** English name of each locale, for the translation prompt. */
export const TRANSLATE_LANGUAGE_NAMES: Record<Locale, string> = {
  en: "English",
  fr: "French",
  de: "German",
  it: "Italian",
  es: "Spanish",
  pt: "Portuguese",
  zh: "Simplified Chinese",
  ja: "Japanese",
  ko: "Korean",
  sw: "Swahili",
  ln: "Lingala",
};

// Stopwords for a cheap source-language guess. The guess only decides
// whether a translation call can be skipped because the text already
// reads as the target language; when the guess is uncertain the text
// goes to the model, which is instructed to return it unchanged when
// it is already in the target language.
const STOPWORDS: Partial<Record<Locale, string[]>> = {
  en: ["the", "and", "of", "to", "in", "is", "are", "with", "for", "this", "that", "from", "her", "his", "their", "work", "works"],
  fr: ["le", "la", "les", "de", "des", "du", "et", "est", "dans", "une", "un", "qui", "pour", "sur", "avec", "cette", "aux", "par"],
  de: ["der", "die", "das", "und", "ist", "in", "den", "von", "mit", "für", "auf", "eine", "ein", "nicht", "sich", "dem"],
  it: ["il", "lo", "la", "di", "e", "che", "in", "una", "un", "per", "con", "del", "della", "le", "gli", "sono"],
  es: ["el", "la", "los", "las", "de", "y", "en", "una", "un", "para", "con", "del", "es", "por", "que", "su"],
  pt: ["o", "a", "os", "as", "de", "e", "em", "uma", "um", "para", "com", "do", "da", "que", "por", "são"],
  sw: ["ya", "wa", "kwa", "na", "katika", "ni", "za", "kama", "hii", "huyu", "wake", "yake", "ambayo", "kutoka"],
  ln: ["ya", "na", "mpe", "ezali", "na", "kati", "oyo", "yango", "bango", "mpo", "lokola", "wuta"],
};

/**
 * Best-effort source language of a text, or null when uncertain.
 * Script checks cover Chinese, Japanese and Korean; stopword counts
 * cover the Latin-script locales. A clear winner is required (at
 * least 3 stopword hits and strictly more than every other locale),
 * otherwise null, so short or ambiguous texts are never wrongly
 * treated as already translated.
 */
export function detectTextLocale(text: string): Locale | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/[\u3040-\u30ff]/.test(trimmed)) return "ja";
  if (/[\uac00-\ud7a3]/.test(trimmed)) return "ko";
  if (/[\u4e00-\u9fff]/.test(trimmed)) return "zh";
  const words = trimmed
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\s'-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 6) return null;
  let best: Locale | null = null;
  let bestHits = 0;
  let secondHits = 0;
  for (const [locale, stopwords] of Object.entries(STOPWORDS) as [Locale, string[]][]) {
    const set = new Set(stopwords);
    const hits = words.filter((word) => set.has(word)).length;
    if (hits > bestHits) {
      secondHits = bestHits;
      bestHits = hits;
      best = locale;
    } else if (hits > secondHits) {
      secondHits = hits;
    }
  }
  if (best && bestHits >= 3 && bestHits > secondHits) return best;
  return null;
}

/** True when the text clearly already reads as the target locale. */
export function alreadyInLocale(text: string, target: Locale): boolean {
  return detectTextLocale(text) === target;
}

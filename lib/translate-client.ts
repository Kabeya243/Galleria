"use client";

// Client side of curatorial text translation (16 Dec 2026).
//
// useTranslatedTexts(texts, enabled) returns the texts translated
// into the visitor's locale (lib/i18n.ts), or the originals while the
// translation loads, when disabled (the editor always shows the
// original), or when anything fails. The stored text is never
// modified; this is display only.
//
// Requests from every panel on the page are batched into one call to
// /api/translate per locale. Results are cached in memory and in
// localStorage, so flipping languages back and forth, or returning
// to the exhibition later, does not call the API again. Texts that
// already read as the target language are never sent.

import { useEffect, useMemo, useState } from "react";
import { useLocale, type Locale } from "@/lib/i18n";
import { alreadyInLocale } from "@/lib/translate-shared";

const STORAGE_KEY = "lakisa-curatorial-translations-v1";
const STORAGE_MAX_ENTRIES = 200;

// In-memory cache: locale + text -> translation.
const memoryCache = new Map<string, string>();
let storageLoaded = false;

function cacheKey(text: string, locale: Locale): string {
  return `${locale}\n${text}`;
}

function loadStorageCache(): void {
  if (storageLoaded || typeof window === "undefined") return;
  storageLoaded = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") memoryCache.set(key, value);
    }
  } catch {
    // A corrupt cache is ignored; translations are refetched.
  }
}

function saveStorageCache(): void {
  if (typeof window === "undefined") return;
  try {
    const entries = [...memoryCache.entries()].slice(-STORAGE_MAX_ENTRIES);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage full or blocked: the in-memory cache still works.
  }
}

// Pending batch per locale: texts waiting for the next flush, with
// the resolvers of every caller waiting on each text.
type PendingEntry = { resolvers: ((translation: string) => void)[] };
const pendingByLocale = new Map<Locale, Map<string, PendingEntry>>();
const flushTimers = new Map<Locale, ReturnType<typeof setTimeout>>();

function flushLocale(locale: Locale): void {
  flushTimers.delete(locale);
  const pending = pendingByLocale.get(locale);
  if (!pending || pending.size === 0) return;
  pendingByLocale.delete(locale);
  const texts = [...pending.keys()];
  // The API accepts at most 4 texts per call; chunk larger batches.
  for (let start = 0; start < texts.length; start += 4) {
    const chunk = texts.slice(start, start + 4);
    void fetch("/api/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texts: chunk, targetLocale: locale }),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Translation request failed.");
        const data = (await response.json()) as { translations?: unknown };
        if (!Array.isArray(data.translations) || data.translations.length !== chunk.length) {
          throw new Error("Translation reply malformed.");
        }
        return data.translations as string[];
      })
      .then((translations) => {
        chunk.forEach((text, index) => {
          const translated = translations[index];
          const value = typeof translated === "string" && translated.trim() ? translated : text;
          if (value !== text) memoryCache.set(cacheKey(text, locale), value);
          pending.get(text)?.resolvers.forEach((resolve) => resolve(value));
        });
        saveStorageCache();
      })
      .catch(() => {
        // Silent fallback: every waiter keeps the original text.
        chunk.forEach((text) => {
          pending.get(text)?.resolvers.forEach((resolve) => resolve(text));
        });
      });
  }
}

function requestTranslation(text: string, locale: Locale): Promise<string> {
  loadStorageCache();
  const cached = memoryCache.get(cacheKey(text, locale));
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve) => {
    let pending = pendingByLocale.get(locale);
    if (!pending) {
      pending = new Map();
      pendingByLocale.set(locale, pending);
    }
    const entry = pending.get(text) ?? { resolvers: [] };
    entry.resolvers.push(resolve);
    pending.set(text, entry);
    if (!flushTimers.has(locale)) {
      // A short window so every panel mounting in the same render
      // joins one batched request.
      flushTimers.set(locale, setTimeout(() => flushLocale(locale), 60));
    }
  });
}

/**
 * The given texts in the visitor's locale. Originals are returned
 * immediately and swapped for translations when they arrive; when
 * `enabled` is false (editor) the originals are always returned.
 */
export function useTranslatedTexts(texts: string[], enabled: boolean): string[] {
  const { locale } = useLocale();
  const joined = texts.join("\u0000");
  const originals = useMemo(() => joined.split("\u0000"), [joined]);
  const [translated, setTranslated] = useState<string[] | null>(null);

  useEffect(() => {
    setTranslated(null);
    if (!enabled) return;
    let alive = true;
    const jobs = originals.map(async (text) => {
      if (!text.trim() || text.length > 2000 || alreadyInLocale(text, locale)) {
        return text;
      }
      const first = await requestTranslation(text, locale);
      if (first !== text) return first;
      // The API fell back to the original (the model can be slow
      // under free-tier load, verified 16 Dec 2026: 17s to over
      // 60s). One retry after a short pause usually lands; the
      // original stays on the wall meanwhile.
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return requestTranslation(text, locale);
    });
    void Promise.all(jobs).then((results) => {
      if (alive) setTranslated(results);
    });
    return () => {
      alive = false;
    };
  }, [originals, enabled, locale]);

  if (!enabled || !translated || translated.length !== originals.length) return originals;
  return translated;
}

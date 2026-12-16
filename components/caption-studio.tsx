"use client";

import { useEffect, useState } from "react";
import { callAiGenerate } from "@/lib/ai-generate-client";
import { parseAiJson } from "@/lib/ai-tools-prompts";
import { useT } from "@/lib/i18n";
import LibraryPicker, { type LibraryPickerWork } from "@/components/library-picker";
import page from "./redesign-pages.module.css";
import dash from "./redesign-dashboard.module.css";

// Caption Studio: ready to post social captions for one artwork.
// Pick a work from the library (or upload one, it registers in the
// library), or type the details by hand. Choose the platform, the
// tone and the caption language, then generate three options with
// the shared AI route (POST /api/ai/generate, gemini-3.5-flash with
// minimal thinking server side). If the AI does not answer, three
// template captions are built locally from the same inputs, so the
// tool always ends with something copyable. Hashtags, a first
// comment variant and alt text come with every pack. Packs can be
// copied, downloaded as .txt, or saved (saved-work kind
// "caption-pack") and reopened later. Nothing is posted from here.

type Platform = "instagram" | "story" | "facebook" | "x" | "whatsapp" | "announcement";
type Tone = "editorial" | "warm" | "collector" | "minimal";
type CaptionLanguage = "en" | "fr" | "both";

const PLATFORMS: Platform[] = ["instagram", "story", "facebook", "x", "whatsapp", "announcement"];
const TONES: Tone[] = ["editorial", "warm", "collector", "minimal"];
const PLATFORM_LIMITS: Partial<Record<Platform, number>> = { x: 280, whatsapp: 700 };

type Inputs = {
  title: string;
  medium: string;
  dimensions: string;
  year: string;
  artistName: string;
  handle: string;
  about: string;
  eventDetails: string;
  link: string;
  price: string;
  showPrice: boolean;
  includeHashtags: boolean;
  firstComment: boolean;
  platform: Platform;
  tone: Tone;
  language: CaptionLanguage;
};

type SavedPack = { id: string; title: string; data: Record<string, unknown>; updatedAt: string };

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function sentence(text: string): string {
  const clean = text.trim();
  if (!clean) return "";
  return /[.!?…]$/.test(clean) ? clean : `${clean}.`;
}

function factsLine(input: Inputs): string {
  return [input.medium.trim(), input.dimensions.trim(), input.year.trim()].filter(Boolean).join(", ");
}

function cleanHandle(handle: string): string {
  const clean = handle.trim().replace(/\s+/g, "");
  if (!clean) return "";
  return clean.startsWith("@") ? clean : `@${clean}`;
}

// One template caption in one language. Three variants: title first,
// story first, short. Tone changes the voice, platform changes the
// length and the call to action.
function templateCaption(input: Inputs, lang: "en" | "fr", variant: number): string {
  const title = input.title.trim();
  const artist = input.artistName.trim();
  const facts = factsLine(input);
  const about = sentence(input.about);
  const handle = cleanHandle(input.handle);
  const fr = lang === "fr";

  const priceLine =
    input.showPrice && input.price.trim()
      ? fr
        ? `Disponible à ${input.price.trim()}.`
        : `Available at ${input.price.trim()}.`
      : input.tone === "collector"
        ? fr
          ? "Écrivez-moi pour toute demande."
          : "Write to me to enquire."
        : "";
  const eventLine = input.eventDetails.trim() ? sentence(input.eventDetails) : "";
  const linkLine = input.link.trim()
    ? input.platform === "instagram" || input.platform === "story"
      ? fr
        ? "Lien en bio pour la voir de près."
        : "Link in bio to see it up close."
      : input.link.trim()
    : "";
  const handleLine =
    handle && input.platform !== "whatsapp"
      ? fr
        ? `Suivez ${handle} pour voir la suite.`
        : `Follow ${handle} for more work.`
      : "";
  const extras = [eventLine, priceLine, linkLine, handleLine].filter(Boolean);

  if (input.tone === "minimal" && input.platform !== "announcement") {
    return [title, facts, ...extras].filter(Boolean).join("\n");
  }
  if (input.platform === "story") {
    const head = fr ? `Nouvelle œuvre : ${title}` : `New work: ${title}`;
    return [head, facts, eventLine, priceLine, handle || linkLine].filter(Boolean).join("\n");
  }

  const titleLine =
    input.tone === "warm"
      ? fr
        ? `Je vous présente « ${title} ».`
        : `Here is "${title}", a work close to my heart.`
      : input.tone === "editorial"
        ? artist
          ? fr
            ? `${artist} présente « ${title} ».`
            : `${artist} presents "${title}".`
          : `« ${title} »`
        : artist
          ? fr
            ? `« ${title} », par ${artist}.`
            : `"${title}" by ${artist}.`
          : `« ${title} »`;
  const announceLine =
    input.platform === "announcement"
      ? fr
        ? "Vous êtes invités à la découvrir en vrai."
        : "You are invited to see it in person."
      : "";
  const cta =
    input.platform === "x" || input.platform === "whatsapp"
      ? ""
      : fr
        ? "Dites-moi ce que vous y voyez."
        : "Tell me what you see in it.";

  const blocks =
    variant === 0
      ? [titleLine, about, facts ? sentence(facts) : "", announceLine, ...extras, cta]
      : variant === 1
        ? [about || titleLine, about ? titleLine : "", facts ? sentence(facts) : "", announceLine, ...extras]
        : [titleLine, facts ? sentence(facts) : "", announceLine, ...extras];
  const text = blocks.filter(Boolean).join("\n\n");
  return input.platform === "x" ? text.replace(/\n\n/g, " ") : text;
}

function templateHashtags(input: Inputs): string {
  const medium = input.medium.toLowerCase();
  const tags = new Set<string>();
  if (/charcoal|fusain/.test(medium)) tags.add("#CharcoalArt");
  if (/acrylic|acrylique/.test(medium)) tags.add("#AcrylicPainting");
  if (/\boil\b|huile/.test(medium)) tags.add("#OilPainting");
  if (/pastel/.test(medium)) tags.add("#PastelArt");
  if (/photo/.test(medium)) tags.add("#Photography");
  if (/sculpt|bronze|ceramic|céramique/.test(medium)) tags.add("#Sculpture");
  if (/portrait/.test(`${input.title} ${input.about}`.toLowerCase())) tags.add("#PortraitArt");
  for (const tag of ["#ContemporaryArt", "#AfricanArt", "#OriginalArtwork", "#ArtCollector", "#ArtistOnInstagram", "#ArtOfTheDay"]) {
    tags.add(tag);
  }
  if (input.language !== "en") tags.add("#ArtContemporain");
  const handle = cleanHandle(input.handle).replace("@", "");
  if (handle) tags.add(`#${handle.replace(/[^A-Za-z0-9]/g, "")}`);
  return [...tags].slice(0, 12).join(" ");
}

function templateAltText(input: Inputs, lang: "en" | "fr"): string {
  const facts = factsLine(input);
  const about = sentence(input.about);
  if (lang === "fr") {
    return [
      `Œuvre intitulée « ${input.title.trim()} »${input.artistName.trim() ? `, par ${input.artistName.trim()}` : ""}.`,
      facts ? sentence(facts) : "",
      about,
    ]
      .filter(Boolean)
      .join(" ");
  }
  return [
    `Artwork titled "${input.title.trim()}"${input.artistName.trim() ? ` by ${input.artistName.trim()}` : ""}.`,
    facts ? sentence(facts) : "",
    about,
  ]
    .filter(Boolean)
    .join(" ");
}

function buildTemplatePack(input: Inputs): { captions: string[]; hashtags: string; altText: string } {
  const captions = [0, 1, 2].map((variant) =>
    input.language === "both"
      ? `${templateCaption(input, "en", variant)}\n\n${templateCaption(input, "fr", variant)}`
      : templateCaption(input, input.language, variant),
  );
  const altText =
    input.language === "both"
      ? `${templateAltText(input, "en")} ${templateAltText(input, "fr")}`
      : templateAltText(input, input.language);
  return { captions, hashtags: templateHashtags(input), altText };
}

const PLATFORM_PROMPT: Record<Platform, string> = {
  instagram: "an Instagram post caption, 60 to 130 words, short paragraphs",
  story: "Instagram story text, very short lines, under 40 words total",
  facebook: "a Facebook post, 50 to 110 words, friendly and clear",
  x: "an X post, strictly under 280 characters",
  whatsapp: "a WhatsApp status text, short and direct, under 90 words",
  announcement: "an exhibition announcement post, 60 to 120 words, with a clear invitation",
};

const TONE_PROMPT: Record<Tone, string> = {
  editorial: "editorial, like a gallery or art magazine caption: third person, calm, precise, no hype",
  warm: "warm and personal, first person, like the artist speaking to people who follow the work",
  collector: "for collectors: quiet confidence, facts first, availability and enquiry handled plainly, no sales pressure",
  minimal: "minimal: very few words, title and facts, almost no adjectives",
};

function buildAiPrompt(input: Inputs): { system: string; prompt: string } {
  const languageLine =
    input.language === "both"
      ? "Each caption is bilingual: the English version first, then a blank line, then the French version of the same caption."
      : input.language === "fr"
        ? "Write every caption and the alt text in French."
        : "Write every caption and the alt text in English.";
  const details = [
    `Artwork title: ${input.title.trim()}`,
    input.artistName.trim() ? `Artist: ${input.artistName.trim()}` : "",
    input.medium.trim() ? `Medium: ${input.medium.trim()}` : "",
    input.dimensions.trim() ? `Dimensions: ${input.dimensions.trim()}` : "",
    input.year.trim() ? `Year: ${input.year.trim()}` : "",
    input.about.trim() ? `What the work is about, in the artist's words: ${input.about.trim()}` : "",
    input.eventDetails.trim() ? `Exhibition details: ${input.eventDetails.trim()}` : "",
    cleanHandle(input.handle) ? `Artist handle: ${cleanHandle(input.handle)}` : "",
    input.link.trim() ? `Link to include where the platform allows it: ${input.link.trim()}` : "",
    input.showPrice && input.price.trim()
      ? `Price to show: ${input.price.trim()}`
      : "Do not mention any price.",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    system:
      "You write social media captions for visual artists. Simple, plain, human words. Short sentences. " +
      "No art jargon and no AI sounding phrases. Never use the em dash character, use commas or periods. " +
      "Never invent facts: use only the details given. Reply with valid JSON only, no markdown fences.",
    prompt:
      `Write 3 different captions for ${PLATFORM_PROMPT[input.platform]}. Tone: ${TONE_PROMPT[input.tone]}. ` +
      `${languageLine} Do not put hashtags inside the captions. ` +
      `Also give 8 to 12 hashtags (each starting with #) and one alt text sentence describing the artwork image for screen readers.\n\n` +
      `${details}\n\n` +
      `Reply with JSON exactly in this shape: {"captions": ["...", "...", "..."], "hashtags": ["#...", "#..."], "altText": "..."}`,
  };
}

type AiPack = { captions: string[]; hashtags: string; altText: string };

function parseAiPack(text: string): AiPack | null {
  const parsed = parseAiJson<{ captions?: unknown; hashtags?: unknown; altText?: unknown }>(text);
  if (!parsed || !Array.isArray(parsed.captions)) return null;
  const captions = parsed.captions
    .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
    .map((c) => c.trim().replace(/\u2014/g, ","));
  if (captions.length === 0) return null;
  while (captions.length < 3) captions.push(captions[captions.length - 1]);
  const rawTags = Array.isArray(parsed.hashtags)
    ? parsed.hashtags.filter((h): h is string => typeof h === "string")
    : typeof parsed.hashtags === "string"
      ? parsed.hashtags.split(/\s+/)
      : [];
  const hashtags = rawTags
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith("#") ? h : `#${h.replace(/\s+/g, "")}`))
    .slice(0, 15)
    .join(" ");
  return {
    captions: captions.slice(0, 3),
    hashtags,
    altText: typeof parsed.altText === "string" ? parsed.altText.trim() : "",
  };
}

export default function CaptionStudio({ userName }: { userName: string }) {
  const t = useT();
  const fill = (template: string, values: Record<string, string>) =>
    Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), template);

  const [input, setInput] = useState<Inputs>({
    title: "",
    medium: "",
    dimensions: "",
    year: "",
    artistName: userName,
    handle: "",
    about: "",
    eventDetails: "",
    link: "",
    price: "",
    showPrice: false,
    includeHashtags: true,
    firstComment: false,
    platform: "instagram",
    tone: "editorial",
    language: "en",
  });
  const [picked, setPicked] = useState<LibraryPickerWork | null>(null);
  const [pickedNote, setPickedNote] = useState<string | null>(null);
  const [captions, setCaptions] = useState<string[]>([]);
  const [hashtags, setHashtags] = useState("");
  const [altText, setAltText] = useState("");
  const [source, setSource] = useState<"ai" | "template" | "template-fallback" | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedPack[]>([]);
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof Inputs>(key: K, value: Inputs[K]) =>
    setInput((all) => ({ ...all, [key]: value }));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/saved-work?kind=caption-pack");
        if (!res.ok) return;
        const data = (await res.json()) as { saved?: SavedPack[] };
        if (!cancelled && Array.isArray(data.saved)) setSaved(data.saved);
      } catch {
        // Saved packs are a bonus; the tool works without them.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function pickLibraryWork(work: LibraryPickerWork) {
    setPicked(work);
    setInput((all) => ({
      ...all,
      title: work.title || all.title,
      medium: work.medium || all.medium,
      dimensions: work.dimensions || all.dimensions,
      year: work.year || all.year,
      artistName: work.artist || all.artistName,
      about: work.description || all.about,
    }));
    if (work.altText) setAltText(work.altText);
    setPickedNote(fill(t("captionTool", "pickedFrom"), { title: work.title }));
  }

  function applyPack(pack: AiPack, from: "ai" | "template" | "template-fallback") {
    setCaptions(pack.captions);
    setHashtags(pack.hashtags);
    setAltText(pack.altText);
    setSource(from);
  }

  async function generate(withAi: boolean) {
    if (busy) return;
    setNote(null);
    setError(null);
    if (!input.title.trim()) {
      setError(t("captionTool", "needTitle"));
      return;
    }
    if (!withAi) {
      applyPack(buildTemplatePack(input), "template");
      return;
    }
    setBusy(true);
    try {
      const { system, prompt } = buildAiPrompt(input);
      const reply = await callAiGenerate({ prompt, system, maxTokens: 1400 });
      const pack = parseAiPack(reply.text);
      if (!pack) throw new Error("unparseable");
      if (!pack.hashtags) pack.hashtags = templateHashtags(input);
      if (!pack.altText) pack.altText = buildTemplatePack(input).altText;
      applyPack(pack, "ai");
    } catch {
      // The tool must still deliver: template captions from the inputs.
      applyPack(buildTemplatePack(input), "template-fallback");
    } finally {
      setBusy(false);
    }
  }

  const copyText = (caption: string) =>
    input.includeHashtags && !input.firstComment && hashtags.trim()
      ? `${caption.trim()}\n\n${hashtags.trim()}`
      : caption.trim();
  const firstCommentText = input.includeHashtags && input.firstComment ? hashtags.trim() : "";
  const limit = PLATFORM_LIMITS[input.platform];

  async function copy(value: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(value);
      setNote(t("captionTool", "copied"));
    } catch {
      setError(t("captionTool", "actionFailed"));
    }
  }

  function packText(): string {
    const lines = [
      fill(t("captionTool", "packFor"), { title: input.title.trim() || t("captionTool", "untitled") }),
      "",
      ...captions.flatMap((caption, i) => [
        fill(t("captionTool", "option"), { n: String(i + 1) }),
        copyText(caption),
        "",
      ]),
    ];
    if (firstCommentText) lines.push(t("captionTool", "firstComment"), firstCommentText, "");
    if (hashtags.trim()) lines.push(t("captionTool", "hashtags"), hashtags.trim(), "");
    if (altText.trim()) lines.push(t("captionTool", "altText"), altText.trim(), "");
    return lines.join("\n");
  }

  function downloadPack() {
    const blob = new Blob([packText()], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(input.title.trim() || "caption-pack").replace(/[^\w-]+/g, "-").toLowerCase()}-captions.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function savePack() {
    if (saving || captions.length === 0) return;
    setSaving(true);
    setError(null);
    setNote(null);
    try {
      const res = await fetch("/api/saved-work", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "caption-pack",
          title: (input.title.trim() || t("captionTool", "untitled")).slice(0, 200),
          data: { input, captions, hashtags, altText, source, libraryWorkId: picked?.id ?? null },
          ...(picked ? { artworkId: picked.id } : {}),
        }),
      });
      if (!res.ok) throw new Error("save");
      const data = (await res.json()) as { saved?: SavedPack };
      if (data.saved) setSaved((rows) => [data.saved as SavedPack, ...rows]);
      setNote(t("captionTool", "saved"));
    } catch {
      setError(t("captionTool", "actionFailed"));
    } finally {
      setSaving(false);
    }
  }

  function loadPack(row: SavedPack) {
    const d = row.data;
    const savedInput = (d.input ?? {}) as Partial<Inputs>;
    setInput((all) => ({
      ...all,
      ...savedInput,
      platform: PLATFORMS.includes(savedInput.platform as Platform) ? (savedInput.platform as Platform) : all.platform,
      tone: TONES.includes(savedInput.tone as Tone) ? (savedInput.tone as Tone) : all.tone,
      language: ["en", "fr", "both"].includes(savedInput.language ?? "")
        ? (savedInput.language as CaptionLanguage)
        : all.language,
    }));
    setCaptions(Array.isArray(d.captions) ? d.captions.filter((c): c is string => typeof c === "string") : []);
    setHashtags(str(d.hashtags));
    setAltText(str(d.altText));
    setSource(d.source === "ai" ? "ai" : "template");
    setPicked(null);
    setPickedNote(null);
    setNote(null);
    setError(null);
  }

  async function deletePack(id: string) {
    try {
      const res = await fetch(`/api/saved-work?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("delete");
      setSaved((rows) => rows.filter((row) => row.id !== id));
    } catch {
      setError(t("captionTool", "actionFailed"));
    }
  }

  const chip = (on: boolean) => `${page.chip} ${on ? page.chipOn : ""}`;
  const stepHead = (index: number, label: string) => (
    <div className={dash.cardHead}>
      <div>
        <span className={dash.eyebrow}>{index} / 3</span>
        <h2>{label}</h2>
      </div>
    </div>
  );

  const platformLabel: Record<Platform, string> = {
    instagram: t("captionTool", "pInstagram"),
    story: t("captionTool", "pStory"),
    facebook: t("captionTool", "pFacebook"),
    x: t("captionTool", "pX"),
    whatsapp: t("captionTool", "pWhatsapp"),
    announcement: t("captionTool", "pAnnouncement"),
  };
  const toneLabel: Record<Tone, string> = {
    editorial: t("captionTool", "toneEditorial"),
    warm: t("captionTool", "toneWarm"),
    collector: t("captionTool", "toneCollector"),
    minimal: t("captionTool", "toneMinimal"),
  };

  return (
    <div className={page.sectionStack}>
      <p className={dash.cardSub} style={{ margin: 0 }}>{t("captionTool", "intro")}</p>

      <section className={dash.card} aria-label={t("captionTool", "step1")}>
        {stepHead(1, t("captionTool", "step1"))}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", margin: "14px 0" }}>
          <LibraryPicker media="image" allowUpload artistName={input.artistName} onPick={pickLibraryWork} />
          <span className={dash.cardSub} style={{ margin: 0 }}>{t("captionTool", "pickHint")}</span>
        </div>
        {pickedNote && <p className={dash.cardSub} role="status" style={{ margin: "0 0 14px" }}>{pickedNote}</p>}
        {picked?.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={picked.imageUrl}
            alt={picked.title}
            style={{ maxWidth: 220, width: "100%", borderRadius: 12, display: "block", marginBottom: 14 }}
          />
        )}
        <div className={page.formGrid}>
          <label className={page.field}>
            <span>{t("captionTool", "title")}</span>
            <input type="text" value={input.title} onChange={(e) => set("title", e.target.value)} className={page.input} placeholder={t("captionTool", "titlePlaceholder")} />
          </label>
          <label className={page.field}>
            <span>{t("captionTool", "medium")}</span>
            <input type="text" value={input.medium} onChange={(e) => set("medium", e.target.value)} className={page.input} placeholder={t("captionTool", "mediumPlaceholder")} />
          </label>
          <label className={page.field}>
            <span>{t("captionTool", "dimensions")}</span>
            <input type="text" value={input.dimensions} onChange={(e) => set("dimensions", e.target.value)} className={page.input} placeholder={t("captionTool", "dimensionsPlaceholder")} />
          </label>
          <label className={page.field}>
            <span>{t("captionTool", "year")}</span>
            <input type="text" inputMode="numeric" value={input.year} onChange={(e) => set("year", e.target.value)} className={page.input} placeholder="2026" />
          </label>
          <label className={page.field}>
            <span>{t("captionTool", "artistName")}</span>
            <input type="text" value={input.artistName} onChange={(e) => set("artistName", e.target.value)} className={page.input} />
          </label>
          <label className={page.field}>
            <span>{t("captionTool", "handle")}</span>
            <input type="text" value={input.handle} onChange={(e) => set("handle", e.target.value)} className={page.input} placeholder={t("captionTool", "handlePlaceholder")} />
          </label>
          <label className={page.field} style={{ gridColumn: "1 / -1" }}>
            <span>{t("captionTool", "about")}</span>
            <textarea rows={3} value={input.about} onChange={(e) => set("about", e.target.value)} className={page.textarea} placeholder={t("captionTool", "aboutPlaceholder")} />
          </label>
        </div>
      </section>

      <section className={dash.card} aria-label={t("captionTool", "step2")}>
        {stepHead(2, t("captionTool", "step2"))}
        <div className={page.formGrid} style={{ marginTop: 14 }}>
          <div className={page.field} style={{ gridColumn: "1 / -1" }}>
            <span>{t("captionTool", "platform")}</span>
            <div className={page.chips}>
              {PLATFORMS.map((key) => (
                <button key={key} type="button" className={chip(input.platform === key)} onClick={() => set("platform", key)}>
                  {platformLabel[key]}
                </button>
              ))}
            </div>
          </div>
          <div className={page.field}>
            <span>{t("captionTool", "tone")}</span>
            <div className={page.chips}>
              {TONES.map((key) => (
                <button key={key} type="button" className={chip(input.tone === key)} onClick={() => set("tone", key)}>
                  {toneLabel[key]}
                </button>
              ))}
            </div>
          </div>
          <div className={page.field}>
            <span>{t("captionTool", "language")}</span>
            <div className={page.chips}>
              <button type="button" className={chip(input.language === "en")} onClick={() => set("language", "en")}>{t("captionTool", "langEn")}</button>
              <button type="button" className={chip(input.language === "fr")} onClick={() => set("language", "fr")}>{t("captionTool", "langFr")}</button>
              <button type="button" className={chip(input.language === "both")} onClick={() => set("language", "both")}>{t("captionTool", "langBoth")}</button>
            </div>
          </div>
          <label className={page.field}>
            <span>{t("captionTool", "eventDetails")}</span>
            <input type="text" value={input.eventDetails} onChange={(e) => set("eventDetails", e.target.value)} className={page.input} placeholder={t("captionTool", "eventPlaceholder")} />
          </label>
          <label className={page.field}>
            <span>{t("captionTool", "exhibitionLink")}</span>
            <input type="url" value={input.link} onChange={(e) => set("link", e.target.value)} className={page.input} placeholder={t("captionTool", "exhibitionLinkPlaceholder")} />
          </label>
          <label className={page.field}>
            <span>{t("captionTool", "price")}</span>
            <input type="text" value={input.price} onChange={(e) => set("price", e.target.value)} className={page.input} placeholder={t("captionTool", "pricePlaceholder")} />
          </label>
          <div className={page.field}>
            <span>{t("captionTool", "showPrice")}</span>
            <div className={page.chips}>
              <button type="button" className={chip(input.showPrice)} aria-pressed={input.showPrice} onClick={() => set("showPrice", !input.showPrice)}>
                {t("captionTool", "showPrice")}
              </button>
              <button type="button" className={chip(input.includeHashtags)} aria-pressed={input.includeHashtags} onClick={() => set("includeHashtags", !input.includeHashtags)}>
                {t("captionTool", "includeHashtags")}
              </button>
              <button type="button" className={chip(input.firstComment)} aria-pressed={input.firstComment} onClick={() => set("firstComment", !input.firstComment)}>
                {t("captionTool", "firstCommentOption")}
              </button>
            </div>
          </div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 18 }}>
          <button type="button" className={`${page.btn} ${page.btnCta}`} disabled={busy} onClick={() => void generate(true)}>
            {busy ? t("captionTool", "generating") : t("captionTool", "generate")}
          </button>
          <button type="button" className={page.btn} disabled={busy} onClick={() => void generate(false)}>
            {t("captionTool", "writeWithoutAi")}
          </button>
        </div>
        {error && <p role="alert" style={{ color: "var(--rd-red)", marginTop: 12 }}>{error}</p>}
        {note && <p role="status" className={dash.cardSub} style={{ marginTop: 12 }}>{note}</p>}
      </section>

      {captions.length > 0 && (
        <section className={dash.card} aria-label={t("captionTool", "step3")}>
          {stepHead(3, t("captionTool", "step3"))}
          <p className={dash.cardSub} style={{ marginTop: 10 }}>
            {source === "ai"
              ? t("captionTool", "aiNote")
              : source === "template-fallback"
                ? t("captionTool", "templateNote")
                : t("captionTool", "templateChosenNote")}
          </p>
          <div style={{ display: "grid", gap: 16, marginTop: 14 }}>
            {captions.map((caption, i) => {
              const full = copyText(caption);
              return (
                <div key={i} className={page.field}>
                  <span>{fill(t("captionTool", "option"), { n: String(i + 1) })}</span>
                  <textarea
                    rows={6}
                    value={caption}
                    onChange={(e) =>
                      setCaptions((all) => all.map((c, j) => (j === i ? e.target.value : c)))
                    }
                    className={page.textarea}
                    aria-label={fill(t("captionTool", "option"), { n: String(i + 1) })}
                  />
                  <span className={page.fieldHint}>
                    {fill(t("captionTool", "charCount"), { n: String(full.length) })}
                    {limit && full.length > limit
                      ? ` · ${fill(t("captionTool", "overLimit"), { limit: String(limit) })}`
                      : ""}
                  </span>
                  <div>
                    <button type="button" className={`${page.btn} ${page.btnCta}`} onClick={() => void copy(full)}>
                      {t("captionTool", "copy")}
                    </button>
                  </div>
                </div>
              );
            })}
            {input.includeHashtags && (
              <div className={page.field}>
                <span>{firstCommentText ? t("captionTool", "firstComment") : t("captionTool", "hashtags")}</span>
                <textarea rows={2} value={hashtags} onChange={(e) => setHashtags(e.target.value)} className={page.textarea} aria-label={t("captionTool", "hashtags")} />
                <div>
                  <button type="button" className={page.btn} onClick={() => void copy(hashtags.trim())}>
                    {firstCommentText ? t("captionTool", "copyFirstComment") : t("captionTool", "copyHashtags")}
                  </button>
                </div>
              </div>
            )}
            <div className={page.field}>
              <span>{t("captionTool", "altText")}</span>
              <textarea rows={2} value={altText} onChange={(e) => setAltText(e.target.value)} className={page.textarea} aria-label={t("captionTool", "altText")} />
              <span className={page.fieldHint}>{t("captionTool", "altHint")}</span>
              <div>
                <button type="button" className={page.btn} onClick={() => void copy(altText.trim())}>
                  {t("captionTool", "copyAlt")}
                </button>
              </div>
            </div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 18 }}>
            <button type="button" className={page.btn} onClick={downloadPack}>
              {t("captionTool", "download")}
            </button>
            <button type="button" className={page.btn} disabled={saving} onClick={() => void savePack()}>
              {saving ? t("captionTool", "saving") : t("captionTool", "save")}
            </button>
          </div>
        </section>
      )}

      <section className={dash.card} aria-label={t("captionTool", "savedPacks")}>
        <div className={dash.cardHead}>
          <div>
            <h2>{t("captionTool", "savedPacks")}</h2>
          </div>
        </div>
        {saved.length === 0 ? (
          <p className={dash.cardSub} style={{ marginTop: 10 }}>{t("captionTool", "noSaved")}</p>
        ) : (
          <ul style={{ listStyle: "none", margin: "14px 0 0", padding: 0, display: "grid", gap: 10 }}>
            {saved.map((row) => (
              <li
                key={row.id}
                style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between" }}
              >
                <span>
                  <strong>{row.title}</strong>{" "}
                  <span className={dash.cardSub}>
                    {new Date(row.updatedAt).toLocaleDateString()}
                  </span>
                </span>
                <span style={{ display: "flex", gap: 8 }}>
                  <button type="button" className={page.btn} onClick={() => loadPack(row)}>
                    {t("captionTool", "load")}
                  </button>
                  <button type="button" className={`${page.btn} ${page.btnDanger}`} onClick={() => void deletePack(row.id)}>
                    {t("captionTool", "delete")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

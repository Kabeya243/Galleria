import { z } from "zod";
import { isR2ImageUrl, toServingImageUrl } from "@/lib/r2";
import { isVideoServingUrl } from "@/lib/video";
import { isSculptureServingUrl } from "@/lib/sculpture";
import { galleryRoomSchema } from "@/lib/rooms";
import { guidedTourSchema } from "@/lib/tour";
import { FRAME_VARIANTS } from "@/lib/demo-data";
import type { FrameVariant } from "@/lib/demo-data";

export const credentialsSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(10).max(72),
  rememberMe: z.boolean().optional(),
});

// Roles offered on the signup form — what the account does on SANAA.
export const USER_ROLES = [
  "Artist",
  "Curator",
  "Gallery",
  "Collector",
  "Art Advisor",
  "Institution",
  "Other",
] as const;

export const registrationSchema = credentialsSchema.extend({
  name: z.string().trim().min(2).max(60),
  password: z
    .string()
    .min(10)
    .max(72)
    .regex(/[a-z]/, "Password must include a lowercase letter.")
    .regex(/[A-Z]/, "Password must include an uppercase letter.")
    .regex(/[0-9]/, "Password must include a number."),
  // Mandatory since Nov 2026: the visitor must tick "I agree to the
  // Terms of Use and Privacy Policy" — a direct API call without it
  // is rejected here, not just in the form.
  acceptTerms: z.boolean().refine((value) => value === true, {
    message: "You must accept the Terms of Use and Privacy Policy to create an account.",
  }),
  // Optional: older clients and accounts created before these fields
  // existed send nothing, and the account still works.
  role: z.enum(USER_ROLES).optional(),
  country: z.string().trim().max(80).optional(),
  // Optional referral code (Nov 2026): the code of the account that
  // invited this visitor. Unknown codes are ignored, never a signup
  // failure; the code is uppercased and capped here.
  referralCode: z.string().trim().toUpperCase().max(20).optional(),
});

export const profileUpdateSchema = z.object({
  name: z.string().trim().min(2).max(60),
  // Role and country (Nov 2026): what the account does on Lakisa
  // (Artist, Curator, Gallery, Collector, Art Advisor, Institution,
  // Other) and where they are based. Email signup asks for both, but
  // Google sign-in cannot — Google gives no role or country — so
  // accounts created that way arrive with both empty, and the
  // dashboard prompts them to complete their profile. Optional here
  // so a name-only update (avatar, bio) never has to resend them.
  role: z.enum(USER_ROLES).optional(),
  country: z.string().trim().max(80).optional(),
  // Profile extras (avatar photo URL from the R2 upload proxy, short bio).
  // Stored in the "profile" SavedWork row, not on the User table — see
  // lib/profile.ts. Nullable so the avatar can be removed (null clears it).
  // The avatar URL is either an absolute URL (Google avatar, …) or a
  // same-origin path from the R2 upload proxy (/api/r2/…). Zod's .url()
  // alone rejects the relative path, so every avatar upload failed with
  // "Invalid URL" even though the file was stored fine, hence this
  // refinement, which accepts both shapes.
  avatarUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (value) => {
        if (value.startsWith("/")) return /^\/\S+$/.test(value);
        try {
          new URL(value);
          return true;
        } catch {
          return false;
        }
      },
      { message: "Invalid URL." },
    )
    .nullable()
    .optional(),
  bio: z.string().trim().max(500).nullable().optional(),
});

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(72),
  newPassword: z
    .string()
    .min(10)
    .max(72)
    .regex(/[a-z]/, "Password must include a lowercase letter.")
    .regex(/[A-Z]/, "Password must include an uppercase letter.")
    .regex(/[0-9]/, "Password must include a number."),
});

// --- Live password checks (registration form) ---------------------------
// The same rules as registrationSchema, exposed as booleans so the form
// can show each rule ticking off as the visitor types — no waiting for
// the server round-trip to learn a password is too short.
export type PasswordCheck = {
  length: boolean;
  lowercase: boolean;
  uppercase: boolean;
  number: boolean;
};

export function passwordChecks(password: string): PasswordCheck {
  return {
    length: password.length >= 10,
    lowercase: /[a-z]/.test(password),
    uppercase: /[A-Z]/.test(password),
    number: /[0-9]/.test(password),
  };
}

export function isPasswordValid(password: string): boolean {
  const checks = passwordChecks(password);
  return checks.length && checks.lowercase && checks.uppercase && checks.number;
}

// The image URLs the server accepts for an artwork (same allow-list
// as the editor's isAllowedImageUrl in components/editor.tsx — the two
// must stay in sync, or a save the editor allows is rejected here).
export function isAllowedArtworkImageUrl(url: string): boolean {
  return (
    /^\/api\/(?:uploads\/[a-f0-9-]+\.webp|portfolio-artworks\/[a-z0-9-]+\.(?:jpg|jpeg|webp)|r2\/uploads\/[A-Za-z0-9_-]+\/[a-f0-9-]{36}\.(?:png|jpe?g|webp|avif|heic|heif)|r2\/atelier\/uploads\/[A-Za-z0-9_-]+\/[a-f0-9]{32}\.(?:png|jpe?g|webp))$/i.test(url) ||
    isR2ImageUrl(url)
  );
}

// Strip the media links the server will not accept from an artwork
// payload, instead of rejecting the whole save for one dead link: a
// stored R2 public URL from an older host is first normalized to the
// same-origin serving URL (same file, current host) and kept; a link
// that is still not accepted becomes null and the artwork stays on
// the wall as a placeholder. The editor does the same client-side and
// names the affected artworks; this is the last line of defence for
// any other client, so a stale tab can never wedge a save the way a
// dead image link did in November 2026.
export function sanitizeArtworkMediaUrls<T extends { imageUrl?: string | null; videoUrl?: string | null; sculptureUrl?: string | null }>(
  artwork: T,
): T {
  const cleaned = { ...artwork };
  const servingImageUrl = toServingImageUrl(cleaned.imageUrl);
  if (servingImageUrl && isAllowedArtworkImageUrl(servingImageUrl)) cleaned.imageUrl = servingImageUrl;
  else if (cleaned.imageUrl) cleaned.imageUrl = null;
  if (cleaned.videoUrl && !isVideoServingUrl(cleaned.videoUrl)) cleaned.videoUrl = null;
  if (cleaned.sculptureUrl && !isSculptureServingUrl(cleaned.sculptureUrl)) cleaned.sculptureUrl = null;
  return cleaned;
}

const artworkSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  // Optional with an empty default: an artwork created before its
  // artist is typed (a fresh upload, a curatorial text) must never
  // block the save — the database column defaults to "" the same way,
  // and the public panel falls back to the exhibition owner's name.
  artist: z.string().max(120).optional().default(""),
  year: z.string().max(20),
  medium: z.string().max(160),
  dimensions: z.string().max(80),
  description: z.string().max(2000),
  color: z.string().regex(/^#[\da-f]{6}$/i),
  accent: z.string().regex(/^#[\da-f]{6}$/i),
  position: z.tuple([
    z.number().finite().min(-100).max(100),
    z.number().finite().min(-10).max(30),
    z.number().finite().min(-100).max(100),
  ]),
  rotation: z.number().finite().min(-Math.PI * 8).max(Math.PI * 8),
  scale: z.number().finite().min(0.1).max(5),
  // Frame finish around the artwork in the 3D room: any built-in
  // variant, or a custom Frame Studio configuration encoded as
  // "custom:<base64url JSON>" (see lib/demo-data.ts). The encoded form
  // is validated as a string here; the renderer falls back to wood for
  // anything it cannot decode, so a bad value never breaks the room.
  frame: z
    .union([
      z.enum(Object.keys(FRAME_VARIANTS) as [FrameVariant, ...FrameVariant[]]),
      z.string().regex(/^custom:[A-Za-z0-9_-]{1,2000}={0,2}$/),
    ])
    .default("wood"),
  // An artwork image is either a legacy database upload, a portfolio
  // image, a new R2 upload — served same-origin from /api/r2/... (the
  // raw R2 public URL cannot load as a WebGL texture: the bucket has no
  // CORS policy) — or the raw R2 public URL itself. Keep in sync with
  // isAllowedImageUrl in components/editor.tsx: the editor's pre-save
  // check and this server-side check must accept exactly the same
  // URLs, or a save the editor allows is rejected here.
  imageUrl: z
    .string()
    .refine((url) => isAllowedArtworkImageUrl(url), { message: "Invalid image URL." })
    .nullable()
    .optional(),
  // Video artwork (Nov 2026): a same-origin serving URL only
  // (/api/video/videos/<userId>/<uuid>.mp4), so a wall video can never
  // point at a third-party stream — a foreign mp4 would need CORS
  // headers to load as a WebGL texture, and most hosts do not send
  // them. When set, the wall renders a VideoTexture from it and the
  // imageUrl above, if any, is only the fallback poster.
  videoUrl: z
    .string()
    .refine((url) => isVideoServingUrl(url), { message: "Invalid video URL." })
    .nullable()
    .optional(),
  // Sculpture artwork (Nov 2026): a same-origin serving URL only
  // (/api/sculpture/sculptures/<userId>/<uuid>.glb), so a sculpture
  // can never point at a third-party file — a foreign .glb would
  // need CORS headers for GLTFLoader's fetch, and most hosts do not
  // send them. When set, the room renders the GLB on an automatic
  // pedestal on the floor and the imageUrl above, if any, is only
  // a poster for list views.
  sculptureUrl: z
    .string()
    .refine((url) => isSculptureServingUrl(url), { message: "Invalid sculpture URL." })
    .nullable()
    .optional(),
  // Colour palette extracted from the artwork image (ColorThief, in the
  // browser): up to 8 hex colours, dominant first. Optional — older
  // artworks and artworks without an image have none, and the editor
  // computes it lazily on selection.
  palette: z
    .array(z.string().regex(/^#[0-9a-f]{6}$/i))
    .min(1)
    .max(8)
    .nullable()
    .optional(),
  // Alt-text for the artwork image (BLIP in the browser, or Gemini via
  // /api/describe when configured): a one-sentence description in
  // English, proposed at upload time and validated or corrected by the
  // artist before saving. Optional — older artworks have none until one
  // is generated or written.
  altText: z.string().trim().max(500).nullable().optional(),
  // Curatorial wall text (the reference room's "Texte curatorial"):
  // when set, the artwork is a canvas text panel, not an image, in one
  // of the four typefaces (d Bold display, s Clean sans, g Serif,
  // m Typewriter). Saved with the exhibition, like any artwork.
  text: z.string().trim().max(2000).nullable().optional(),
  // Either a plain typeface key ("d"/"s"/"g"/"m", legacy) or the
  // encoded curatorial-text style JSON (title + colours) — see
  // parseCuratorialTextStyle in lib/sunlight-elements.ts.
  textFont: z.string().trim().max(1200).nullable().optional(),
  roomId: z.string().min(1).max(64),
});

export const exhibitionUpdateSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(2000),
  rooms: z.array(galleryRoomSchema).min(1).max(12),
  artworks: z.array(artworkSchema).max(100),
  // Background music (option A): same-origin serving URL only, so a
  // track can never point at a third-party stream. Null clears it.
  audioUrl: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .refine((url) => url === null || url === undefined || url.startsWith("/api/audio/"), {
      message: "Music must be uploaded to this exhibition.",
    }),
  audioTitle: z.string().trim().max(120).nullable().optional(),
  audioLoop: z.boolean().optional(),
  audioVolume: z.number().min(0).max(1).optional(),
  // Guided tour (one per exhibition, JSON in the Exhibition.tour
  // column — see lib/tour.ts): null clears it, omitted keeps the
  // stored tour (older saves that do not send it). Stops that point
  // at a room the exhibition no longer has are pruned on save, not
  // rejected — deleting a room must never block saving.
  tour: guidedTourSchema.nullable().optional(),
}).superRefine((exhibition, context) => {
  const roomIds = new Set(exhibition.rooms.map((room) => room.id));
  if (roomIds.size !== exhibition.rooms.length) {
    context.addIssue({ code: "custom", message: "Room IDs must be unique.", path: ["rooms"] });
  }
  exhibition.artworks.forEach((artwork, index) => {
    if (!roomIds.has(artwork.roomId)) {
      context.addIssue({
        code: "custom",
        message: "Every artwork must belong to an exhibition room.",
        path: ["artworks", index, "roomId"],
      });
    }
  });
});

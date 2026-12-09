"use client";

import { Footprints, Headset, List, Route, Volume2, VolumeX } from "lucide-react";
import Avatar from "@/components/avatar";
import type { XrSupport } from "@/lib/webxr";
import { useT } from "@/lib/i18n";

// Entry screen (public exhibition): shown before the visitor enters the
// 3D room. Minimal on purpose: artist, title, artwork and room counts,
// a sound toggle, and the entry buttons — with "Enter the room" first
// and visible without scrolling. No control scheme, no estimated visit
// time, no music line: the room itself teaches the controls and plays
// the music. The exhibition always renders at High quality now — there
// is no quality choice here anymore. Pure black & white, editorial,
// mobile-first.
export default function ExhibitionEntryScreen({
  title,
  ownerName,
  ownerAvatarUrl,
  artworkCount,
  roomCount,
  soundOn,
  onSoundChange,
  onEnter,
  onOpenListView,
  tourAvailable = false,
  onStartTour,
  // VR visit (WebXR): the button is offered only when this
  // device/browser reports immersive-vr support; while the check is
  // running the button waits disabled, and when VR is unavailable the
  // screen says why instead of promising a session that cannot start.
  xrSupport = "unknown",
  onEnterVR,
  vrStatus = null,
}: {
  title: string;
  ownerName: string;
  ownerAvatarUrl?: string | null;
  artworkCount: number;
  roomCount: number;
  soundOn: boolean;
  onSoundChange: (on: boolean) => void;
  onEnter: () => void;
  onOpenListView: () => void;
  // Guided tour: when the exhibition has an enabled tour, a third
  // entry button starts it at the first stop instead of free walking.
  tourAvailable?: boolean;
  onStartTour?: () => void;
  xrSupport?: XrSupport;
  onEnterVR?: () => void;
  vrStatus?: string | null;
}) {
  const t = useT();

  return (
    <div className="exhibition-entry" role="dialog" aria-modal="true" aria-label={title}>
      <div className="entry-creator">
        <Avatar name={ownerName} avatarUrl={ownerAvatarUrl} className="entry-creator-avatar" />
        <span className="panel-kicker">{ownerName.toUpperCase()} PRESENTS</span>
      </div>
      <h1>{title}</h1>
      <p className="entry-meta">
        {artworkCount} {t("listView", "artworks")} · {roomCount} {t("minimap", "room").toLowerCase()}
        {roomCount > 1 ? "s" : ""}
      </p>

      <div className="entry-options">
        <button
          type="button"
          className="entry-option"
          onClick={() => onSoundChange(!soundOn)}
          aria-pressed={soundOn}
        >
          {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
          <span>
            <strong>{t("entry", "sound")}</strong>
            <small>{soundOn ? t("entry", "soundOn") : t("entry", "soundOff")}</small>
          </span>
        </button>
      </div>

      <div className="entry-actions">
        <button type="button" className="entry-enter" onClick={onEnter}>
          <Footprints size={16} /> {t("entry", "enterRoom")}
        </button>
        {onEnterVR && xrSupport === "supported" && (
          <button type="button" className="entry-list" onClick={onEnterVR}>
            <Headset size={15} /> {t("vr", "enterVR")}
          </button>
        )}
        {onEnterVR && xrSupport === "unknown" && (
          <button type="button" className="entry-list" disabled>
            <Headset size={15} /> {t("vr", "checking")}
          </button>
        )}
        {tourAvailable && onStartTour && (
          <button type="button" className="entry-list" onClick={onStartTour}>
            <Route size={15} /> {t("tour", "guidedTour")}
          </button>
        )}
        <button type="button" className="entry-list" onClick={onOpenListView}>
          <List size={15} /> {t("listView", "listView")}
        </button>
      </div>
      {(xrSupport === "unsupported" || xrSupport === "error") && (
        <p className="entry-vr-note">{t("vr", "notSupportedHint")}</p>
      )}
      {vrStatus && (
        <p className="entry-vr-note" role="status">{vrStatus}</p>
      )}
    </div>
  );
}

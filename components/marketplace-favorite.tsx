"use client";

import { useEffect, useState } from "react";
import { Heart } from "lucide-react";

// Favourite heart on public marketplace cards and the listing page.
// There is no favourites table for listings, so favourites live in this
// browser only (localStorage), the same pattern as favourite galleries.

const KEY = "lakisa:favourite-listings";

function readFavourites(): string[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export default function MarketplaceFavorite({ listingId, title }: { listingId: string; title: string }) {
  const [favourite, setFavourite] = useState(false);

  useEffect(() => {
    setFavourite(readFavourites().includes(listingId));
  }, [listingId]);

  function toggle(event: React.MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const current = readFavourites();
    const next = current.includes(listingId)
      ? current.filter((id) => id !== listingId)
      : [...current, listingId];
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Private browsing or a full store: the heart still toggles here.
    }
    setFavourite(next.includes(listingId));
  }

  return (
    <button
      type="button"
      className="mp-fav"
      aria-pressed={favourite}
      aria-label={favourite ? `Remove ${title} from favourites` : `Save ${title} to favourites`}
      onClick={toggle}
    >
      <Heart fill={favourite ? "currentColor" : "none"} />
    </button>
  );
}

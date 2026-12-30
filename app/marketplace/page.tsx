import type { Metadata } from "next";
import Link from "next/link";
import { Search } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import CurrencySelector, { RatesNote } from "@/components/currency-selector";
import InDevelopmentBox from "@/components/in-development-box";
import BrandLogo from "@/components/brand-logo";
import PublicNav from "@/components/public-nav";
import ListingPrice from "@/components/listing-price";
import MarketplaceFavorite from "@/components/marketplace-favorite";
import "@/components/marketplace-public.css";

export const metadata: Metadata = {
  title: "Marketplace: Lakisa",
  description: "Originals, editions, prints and digital works for sale by artists on Lakisa.",
};

const KINDS = ["original", "edition", "print", "digital"] as const;

type SearchParams = { q?: string; kind?: string; min?: string; max?: string; sort?: string };

function kindLabel(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function tagLabel(listing: { kind: string; editionNumber: number | null; editionSize: number | null }): string {
  if (listing.kind === "edition" && listing.editionSize) {
    return `Edition ${listing.editionNumber ?? "N/A"}/${listing.editionSize}`;
  }
  if (listing.kind === "original") return "Original · 1 of 1";
  return kindLabel(listing.kind);
}

// Public marketplace: anyone can browse active listings. Search by
// title, artist or medium; filter by kind and price range; sort by
// newest, price or title. Filters are plain GET parameters, so the page
// works with no JavaScript at all. V2 design (maquette Marketplace):
// the works are the heroes, filters are tactile chips, search is a
// discreet pill.
export default async function MarketplaceBrowsePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const kind = params.kind ?? "";
  const min = params.min ?? "";
  const max = params.max ?? "";
  const sort = params.sort ?? "newest";
  const user = await getCurrentUser();

  const minPrice = min !== "" ? Number(min) : NaN;
  const maxPrice = max !== "" ? Number(max) : NaN;

  const listings = await db.listing.findMany({
    where: {
      status: "active",
      ...(KINDS.includes(kind as (typeof KINDS)[number]) ? { kind } : {}),
      ...(!Number.isNaN(minPrice) || !Number.isNaN(maxPrice)
        ? {
            price: {
              ...(!Number.isNaN(minPrice) ? { gte: Math.max(0, Math.floor(minPrice)) } : {}),
              ...(!Number.isNaN(maxPrice) ? { lte: Math.floor(maxPrice) } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" } },
              { artist: { contains: q, mode: "insensitive" } },
              { medium: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: { seller: { select: { name: true } } },
    orderBy:
      sort === "price-asc"
        ? { price: "asc" }
        : sort === "price-desc"
          ? { price: "desc" }
          : sort === "title"
            ? { title: "asc" }
            : { createdAt: "desc" },
    take: 200,
  });

  // Chip links keep every other filter, so chips, search, price range
  // and sort compose exactly like the GET form did before.
  function chipHref(next: Partial<SearchParams>): string {
    const merged: SearchParams = { q, kind, min, max, sort, ...next };
    const query = new URLSearchParams();
    if (merged.q) query.set("q", merged.q);
    if (merged.kind) query.set("kind", merged.kind);
    if (merged.min) query.set("min", merged.min);
    if (merged.max) query.set("max", merged.max);
    if (merged.sort && merged.sort !== "newest") query.set("sort", merged.sort);
    const text = query.toString();
    return text ? `/marketplace?${text}` : "/marketplace";
  }

  const chips: { label: string; href: string; active: boolean }[] = [
    { label: "All works", href: chipHref({ kind: "", max: "", q: "" }), active: !kind && !max && !q },
    ...KINDS.map((k) => ({
      label: `${kindLabel(k)}s`,
      href: chipHref({ kind: k }),
      active: kind === k,
    })),
    { label: "Photography", href: chipHref({ q: "Photograph" }), active: q === "Photograph" },
    { label: "Charcoal", href: chipHref({ q: "Charcoal" }), active: q === "Charcoal" },
    { label: "Under $500", href: chipHref({ max: "500" }), active: max === "500" },
  ];
  const hasFilters = Boolean(q || kind || min || max || sort !== "newest");

  return (
    <main className="galleries-page mp-public">
      <header className="galleries-header">
        <Link className="brand-lockup" href="/">
          <BrandLogo variant="horizontal" height={52} />
        </Link>
        <PublicNav
          links={[
            { href: "/explore", label: "Exhibitions" },
            { href: "/magazine", label: "Magazine" },
            { href: "/marketplace", label: "Marketplace" },
            user
              ? { href: "/tools/marketplace", label: "Sell your work", primary: true }
              : { href: "/login", label: "Sign in", primary: true },
          ]}
        />
      </header>

      <div className="mp-wrap">
        <div className="mp-head">
          <div>
            <p className="eyebrow">MARKETPLACE</p>
            <h1>Works for sale.</h1>
            <p className="mp-head-sub">
              Originals, editions and prints, listed by the artists themselves.
            </p>
          </div>
          <form method="get" action="/marketplace" className="mp-search" role="search">
            {kind && <input type="hidden" name="kind" value={kind} />}
            {min && <input type="hidden" name="min" value={min} />}
            {max && <input type="hidden" name="max" value={max} />}
            {sort !== "newest" && <input type="hidden" name="sort" value={sort} />}
            <Search size={17} aria-hidden />
            <input
              type="search"
              name="q"
              defaultValue={q}
              placeholder="Search artist, title, medium"
              aria-label="Search listings"
            />
            <button type="submit">Search</button>
          </form>
        </div>

        <div className="mp-devnote">
          <InDevelopmentBox title="In development">
            The marketplace is still being built. You can browse listings and send inquiries, but
            buying, payments and shipping are not handled on Lakisa yet: price, shipping and
            payment are agreed directly with the seller.
          </InDevelopmentBox>
        </div>

        <div className="mp-filters">
          {chips.map((chip) => (
            <Link key={chip.label} href={chip.href} className={`mp-chip${chip.active ? " is-active" : ""}`}>
              {chip.label}
            </Link>
          ))}
          <form method="get" action="/marketplace" className="mp-sort">
            {q && <input type="hidden" name="q" value={q} />}
            {kind && <input type="hidden" name="kind" value={kind} />}
            <span className="mp-price-range">
              <input type="number" name="min" defaultValue={min} placeholder="Min" min={0} aria-label="Minimum price" />
              <span aria-hidden>–</span>
              <input type="number" name="max" defaultValue={max} placeholder="Max" min={0} aria-label="Maximum price" />
            </span>
            <select name="sort" defaultValue={sort} aria-label="Sort listings">
              <option value="newest">Newest first</option>
              <option value="price-asc">Price: low to high</option>
              <option value="price-desc">Price: high to low</option>
              <option value="title">Title A–Z</option>
            </select>
            <button type="submit" className="mp-clear" style={{ border: 0, background: "transparent", cursor: "pointer", font: "inherit" }}>
              Apply
            </button>
            {hasFilters && (
              <Link href="/marketplace" className="mp-clear">
                Clear filters
              </Link>
            )}
          </form>
        </div>

        <div className="mp-currency-row">
          <CurrencySelector id="mp-currency" />
          <RatesNote />
        </div>

        {listings.length === 0 ? (
          <div className="mp-empty">
            <strong>No works match that search.</strong>
            <p>Try a different word, or clear the filters to see everything for sale.</p>
          </div>
        ) : (
          <div className="mp-grid">
            {listings.map((listing) => (
              <article key={listing.id}>
                <Link href={`/marketplace/${listing.id}`} className="mp-card" aria-label={listing.title}>
                  <div className="mp-card-media">
                    <span className="mp-tag">{tagLabel(listing)}</span>
                    <MarketplaceFavorite listingId={listing.id} title={listing.title} />
                    {listing.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={listing.imageUrl} alt={listing.title} loading="lazy" />
                    ) : (
                      <div className="mp-card-media-empty">
                        <span>No image</span>
                      </div>
                    )}
                  </div>
                  <div className="mp-card-body">
                    <div className="mp-card-line">
                      <h3 className="mp-card-title">{listing.title}</h3>
                      <span className="mp-card-price">
                        <ListingPrice price={listing.price} currency={listing.currency} variant="browse" />
                      </span>
                    </div>
                    <p className="mp-card-meta">
                      {listing.artist}
                      {listing.medium ? ` · ${listing.medium}` : ""}
                      {listing.dimensions ? ` · ${listing.dimensions}` : ""}
                      {!listing.medium && !listing.dimensions
                        ? ` · ${kindLabel(listing.kind)}${listing.editionSize ? ` of ${listing.editionSize}` : ""}`
                        : ""}
                      {listing.year ? ` · ${listing.year}` : ""}
                    </p>
                    <p className="mp-card-meta">by {listing.seller.name}</p>
                  </div>
                </Link>
              </article>
            ))}
          </div>
        )}

        <div className="mp-trust">
          <div>
            <strong>Certificate</strong>
            <span>Ask the artist about the certificate of authenticity</span>
          </div>
          <div>
            <strong>Artist first</strong>
            <span>Lakisa commission of 5 to 10%, shown openly on every work</span>
          </div>
          <div>
            <strong>Payment</strong>
            <span>Mobile Money or transfer, confirmed by hand</span>
          </div>
        </div>
      </div>
    </main>
  );
}

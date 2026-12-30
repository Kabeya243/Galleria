"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { SellerGuide } from "@/components/marketplace-guides";
import { ManualPaymentSellerBox, PaymentMethodLabel } from "@/components/manual-payment";
import LibraryPicker, { type LibraryPickerWork } from "@/components/library-picker";
import type { ClientOffer, ClientOrder } from "@/lib/marketplace-sales";
import { convert } from "@/lib/currency";
import { useExchangeRates } from "@/lib/use-exchange-rates";

// Marketplace — the seller's tool. Create listings from your own
// artworks, manage prices and status, and answer purchase inquiries.
// Payments are NOT taken here: the offer and order flow is the path
// to a sale, and the public listing page carries a clearly-labelled
// Flutterwave integration point instead of a fake checkout (Stripe
// cannot operate from Uganda).
//
// Design v2 (30 Dec 2026, maquette 09 Marketplace vendeur): warm gallery
// white, Lakisa night blue #203E64, Lakisa gold, no green. The selected
// listing is a gallery page: artwork hero with cartel, serif price with
// its FCFA equivalent, segmented status, kind chips, serif counts
// (offers / inquiries / orders — the real counters; there is no views
// or favourites counter in the data, so none is invented), small
// discreet buttons. Component styles live in the <style> block at the
// bottom of this file so globals.css and the public marketplace stay
// untouched.

export type MarketplaceArtwork = {
  id: string;
  title: string;
  artist: string;
  year: string;
  medium: string;
  dimensions: string;
  description: string;
  imageUrl: string | null;
  exhibitionTitle: string;
};

export type MarketplaceListing = {
  id: string;
  sellerId: string;
  sellerName: string;
  artworkId: string | null;
  title: string;
  artist: string;
  year: string;
  medium: string;
  dimensions: string;
  description: string;
  imageUrl: string | null;
  price: number | null;
  minPrice: number | null;
  saleConditions: string;
  shippingIncluded: boolean;
  shippingDelay: string;
  returnsAccepted: boolean;
  oneTimePayment: boolean;
  currency: string;
  kind: string;
  editionSize: number | null;
  editionNumber: number | null;
  status: string;
  inquiryCount: number;
  createdAt: string;
  updatedAt: string;
};

// Offers and orders reuse the serialised shapes from
// lib/marketplace-sales, so the fee split the seller sees here is
// exactly the split recorded on the order.
export type MarketplaceOffer = ClientOffer;
export type MarketplaceOrder = ClientOrder;

export type MarketplaceInquiry = {
  id: string;
  // Null for an artist-contact message (no marketplace listing).
  listingId: string | null;
  listingTitle: string;
  listingPrice: number | null;
  listingCurrency: string;
  listingStatus: string;
  buyerId: string | null;
  buyerName: string;
  buyerEmail: string;
  message: string;
  status: string;
  createdAt: string;
};

const KINDS = [
  { value: "original", label: "Original" },
  { value: "edition", label: "Edition" },
  { value: "print", label: "Print" },
  { value: "digital", label: "Digital" },
];

const CURRENCIES = ["USD", "EUR", "GBP", "UGX", "KES", "ZAR", "XOF", "CHF"];

const STATUSES = ["active", "reserved", "sold", "withdrawn"] as const;

export function formatPrice(price: number | null, currency: string): string {
  if (price === null || price === undefined) return "Price on request";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(price);
  } catch {
    return `${price} ${currency}`;
  }
}

function kindLabel(kind: string): string {
  return KINDS.find((k) => k.value === kind)?.label ?? kind;
}

function statusLabel(status: string): string {
  return status === "active" ? "For sale" : status.charAt(0).toUpperCase() + status.slice(1);
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const result = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) throw new Error(result.error ?? "Something went wrong.");
  return result as T;
}

export default function MarketplaceTool({
  artworks: initialArtworks,
  listings: initialListings,
  inquiries: initialInquiries,
  offers: initialOffers,
  orders: initialOrders,
}: {
  artworks: MarketplaceArtwork[];
  listings: MarketplaceListing[];
  inquiries: MarketplaceInquiry[];
  offers: MarketplaceOffer[];
  orders: MarketplaceOrder[];
}) {
  const [artworks] = useState(initialArtworks);
  const [listings, setListings] = useState<MarketplaceListing[]>(initialListings);
  const [inquiries, setInquiries] = useState<MarketplaceInquiry[]>(initialInquiries);
  const [offers, setOffers] = useState<MarketplaceOffer[]>(initialOffers);
  const [orders, setOrders] = useState<MarketplaceOrder[]>(initialOrders);

  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Seller guide: shown the first time the seller opens this tool,
  // and again from the "How selling works" button. It explains the
  // fees, the minimum and maximum price, the sale conditions, the
  // negotiation and when the seller is paid.
  const [showSellerGuide, setShowSellerGuide] = useState(false);
  useEffect(() => {
    try {
      if (window.localStorage.getItem("lakisa-seller-guide-seen") !== "seen") {
        setShowSellerGuide(true);
      }
    } catch {
      // Storage unavailable: leave the guide closed.
    }
  }, []);
  function closeSellerGuide() {
    setShowSellerGuide(false);
    try {
      window.localStorage.setItem("lakisa-seller-guide-seen", "seen");
    } catch {
      // Storage unavailable: the guide shows again next time.
    }
  }

  // --- New listing form ----------------------------------------------
  const [artworkId, setArtworkId] = useState("");
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [year, setYear] = useState("");
  const [medium, setMedium] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [description, setDescription] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [price, setPrice] = useState("");
  const [minPrice, setMinPrice] = useState("");
  const [saleConditions, setSaleConditions] = useState("");
  const [shippingIncluded, setShippingIncluded] = useState(false);
  const [shippingDelay, setShippingDelay] = useState("");
  const [returnsAccepted, setReturnsAccepted] = useState(false);
  const [oneTimePayment, setOneTimePayment] = useState(true);
  const [currency, setCurrency] = useState("USD");
  const [kind, setKind] = useState("original");
  const [editionSize, setEditionSize] = useState("");
  const [editionNumber, setEditionNumber] = useState("");

  // --- Per-listing editing -------------------------------------------
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [priceDraft, setPriceDraft] = useState("");
  const [minPriceDraft, setMinPriceDraft] = useState("");
  const [conditionsDraft, setConditionsDraft] = useState("");
  const [shippingIncludedDraft, setShippingIncludedDraft] = useState(false);
  const [shippingDelayDraft, setShippingDelayDraft] = useState("");
  const [returnsAcceptedDraft, setReturnsAcceptedDraft] = useState(false);
  const [oneTimePaymentDraft, setOneTimePaymentDraft] = useState(true);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [inquiryFilter, setInquiryFilter] = useState("all");

  // Counter offers: one draft amount per offer.
  const [counterDrafts, setCounterDrafts] = useState<Record<string, string>>({});

  // The hero listing: the one shown as a gallery page at the top.
  // Selecting another listing below swaps the hero; every management
  // action (status, kind, sale terms, delete) acts on the hero.
  const [selectedId, setSelectedId] = useState<string | null>(initialListings[0]?.id ?? null);
  const selected = listings.find((l) => l.id === selectedId) ?? listings[0] ?? null;
  const rates = useExchangeRates();
  const selectedOffers = selected ? offers.filter((o) => o.listingId === selected.id).length : 0;
  const selectedOrders = selected ? orders.filter((o) => o.listingId === selected.id).length : 0;
  // FCFA equivalent of the hero price (XOF), from the same daily rates
  // the public pages use. Null until rates load: never a guessed figure.
  const fcfa =
    selected && selected.price !== null && rates.status === "ready"
      ? convert(selected.price, selected.currency, "XOF", rates.rates)
      : null;

  const openOffers = useMemo(
    () => offers.filter((o) => o.status === "open" || o.status === "countered").length,
    [offers],
  );
  const openInquiries = useMemo(() => inquiries.filter((i) => i.status === "open").length, [inquiries]);
  const visibleInquiries = useMemo(
    () => (inquiryFilter === "all" ? inquiries : inquiries.filter((i) => i.status === inquiryFilter)),
    [inquiries, inquiryFilter],
  );
  // Seller totals, grouped by currency (orders can be priced in
  // different currencies, so the sums never mix them): what Lakisa
  // kept, and what is still to be paid to the seller once the
  // payment clears (pending orders) versus already paid orders.
  const orderTotals = useMemo(() => {
    const live = orders.filter((o) => o.status !== "cancelled" && o.status !== "refunded");
    const byCurrency = (rows: MarketplaceOrder[]) => {
      const map = new Map<string, { commission: number; net: number }>();
      for (const o of rows) {
        const entry = map.get(o.currency) ?? { commission: 0, net: 0 };
        entry.commission += o.commissionAmount;
        entry.net += o.sellerNet;
        map.set(o.currency, entry);
      }
      return [...map.entries()].map(([currency, value]) => ({ currency, ...value }));
    };
    return {
      commission: byCurrency(live).map(({ currency, commission }) => ({ currency, amount: commission })),
      netPaid: byCurrency(live.filter((o) => o.status !== "pending_payment")).map(({ currency, net }) => ({
        currency,
        amount: net,
      })),
      netPending: byCurrency(live.filter((o) => o.status === "pending_payment")).map(({ currency, net }) => ({
        currency,
        amount: net,
      })),
    };
  }, [orders]);

  function pickArtwork(id: string) {
    setArtworkId(id);
    const artwork = artworks.find((a) => a.id === id);
    if (!artwork) return;
    setTitle(artwork.title);
    setArtist(artwork.artist);
    setYear(artwork.year);
    setMedium(artwork.medium);
    setDimensions(artwork.dimensions);
    setDescription(artwork.description);
    setImageUrl(artwork.imageUrl ?? "");
  }

  // Prefill from the library: any work in "Mes œuvres", including a
  // fresh upload registered there, not only exhibition works. The
  // listing keeps no artwork link for a library work (its id is not
  // an exhibition artwork id), the details and image carry over.
  function pickLibraryWork(work: LibraryPickerWork) {
    setArtworkId("");
    setTitle(work.title);
    setArtist(work.artist);
    setYear(work.year);
    setMedium(work.medium);
    setDimensions(work.dimensions);
    setDescription(work.description);
    setImageUrl(work.imageUrl ?? "");
    setNotice({ kind: "ok", text: `“${work.title}” filled in from your library. Set the price, then publish.` });
  }

  function resetForm() {
    setArtworkId("");
    setTitle("");
    setArtist("");
    setYear("");
    setMedium("");
    setDimensions("");
    setDescription("");
    setImageUrl("");
    setPrice("");
    setMinPrice("");
    setSaleConditions("");
    setShippingIncluded(false);
    setShippingDelay("");
    setReturnsAccepted(false);
    setOneTimePayment(true);
    setCurrency("USD");
    setKind("original");
    setEditionSize("");
    setEditionNumber("");
  }

  async function createListing(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim()) {
      setNotice({ kind: "error", text: "Give the listing a title." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const result = await api<{ listing: MarketplaceListing }>("/api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(artworkId ? { artworkId } : {}),
          title: title.trim(),
          artist: artist.trim(),
          year: year.trim(),
          medium: medium.trim(),
          dimensions: dimensions.trim(),
          description: description.trim(),
          ...(imageUrl.trim() ? { imageUrl: imageUrl.trim() } : {}),
          price: price.trim() === "" ? null : Math.max(0, Math.floor(Number(price))),
          minPrice: minPrice.trim() === "" ? null : Math.max(0, Math.floor(Number(minPrice))),
          saleConditions: saleConditions.trim(),
          shippingIncluded,
          shippingDelay: shippingDelay.trim(),
          returnsAccepted,
          oneTimePayment,
          currency,
          kind,
          editionSize: kind === "edition" && editionSize.trim() !== "" ? Math.floor(Number(editionSize)) : null,
          editionNumber: kind === "edition" && editionNumber.trim() !== "" ? Math.floor(Number(editionNumber)) : null,
        }),
      });
      setListings((current) => [result.listing, ...current]);
      setSelectedId(result.listing.id);
      resetForm();
      setNotice({ kind: "ok", text: `“${result.listing.title}” is live on the public marketplace.` });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Could not create the listing." });
    } finally {
      setBusy(false);
    }
  }

  async function updateListing(id: string, patch: Partial<MarketplaceListing>, successText?: string) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api<{ listing: MarketplaceListing }>(`/api/listings/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      setListings((current) => current.map((l) => (l.id === id ? result.listing : l)));
      if (successText) setNotice({ kind: "ok", text: successText });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Could not update the listing." });
    } finally {
      setBusy(false);
    }
  }

  async function deleteListing(id: string) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/api/listings/${encodeURIComponent(id)}`, { method: "DELETE" });
      setListings((current) => current.filter((l) => l.id !== id));
      setSelectedId((current) => (current === id ? null : current));
      setConfirmingDeleteId(null);
      setNotice({ kind: "ok", text: "Listing deleted." });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Could not delete the listing." });
    } finally {
      setBusy(false);
    }
  }

  async function updateInquiry(id: string, status: "open" | "answered" | "closed") {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/api/inquiries/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      setInquiries((current) => current.map((i) => (i.id === id ? { ...i, status } : i)));
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Could not update the inquiry." });
    } finally {
      setBusy(false);
    }
  }

  // --- Offers: accept, counter or decline ---------------------------
  async function actOnOffer(
    id: string,
    action: "accept" | "counter" | "decline",
    counterAmount?: number,
  ) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api<{ offer: MarketplaceOffer }>(`/api/offers/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(counterAmount !== undefined ? { counterAmount } : {}) }),
      });
      setOffers((current) => current.map((o) => (o.id === id ? result.offer : o)));
      setCounterDrafts((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      setNotice({
        kind: "ok",
        text:
          action === "accept"
            ? "Offer accepted. The buyer can now pay the agreed price through Lakisa."
            : action === "counter"
              ? "Counter offer sent to the buyer."
              : "Offer declined.",
      });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Could not update the offer." });
    } finally {
      setBusy(false);
    }
  }

  // --- Orders: cancel a pending order --------------------------------
  async function cancelOrder(id: string) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api<{ order: MarketplaceOrder }>(`/api/orders/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      setOrders((current) => current.map((o) => (o.id === id ? result.order : o)));
      setNotice({ kind: "ok", text: "Order cancelled. The work is back for sale." });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Could not cancel the order." });
    } finally {
      setBusy(false);
    }
  }

  function startEditing(listing: MarketplaceListing) {
    setEditingPriceId(listing.id);
    setPriceDraft(listing.price === null ? "" : String(listing.price));
    setMinPriceDraft(listing.minPrice === null ? "" : String(listing.minPrice));
    setConditionsDraft(listing.saleConditions);
    setShippingIncludedDraft(listing.shippingIncluded);
    setShippingDelayDraft(listing.shippingDelay);
    setReturnsAcceptedDraft(listing.returnsAccepted);
    setOneTimePaymentDraft(listing.oneTimePayment);
  }

  async function shareListing(listing: MarketplaceListing) {
    const url = `${window.location.origin}/marketplace/${listing.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setNotice({ kind: "ok", text: `Buyer link copied: ${url}` });
    } catch {
      setNotice({ kind: "ok", text: `Buyer link: ${url}` });
    }
  }

  return (
    <div className="mp-wrap">
      {showSellerGuide && <SellerGuide onClose={closeSellerGuide} />}
      {notice && (
        <p className={`mp-notice ${notice.kind === "error" ? "mp-notice-error" : ""}`} role="status">
          {notice.text}
        </p>
      )}


      <div className="mp-toprow">
        <p className="mp-seller-eyebrow">Marketplace · Seller</p>
        <p className="mp-topcount">
          My listings · {listings.length}
          {openOffers > 0 ? ` · ${openOffers} open ${openOffers === 1 ? "offer" : "offers"}` : ""}
          {openInquiries > 0 ? ` · ${openInquiries} open ${openInquiries === 1 ? "inquiry" : "inquiries"}` : ""}
        </p>
      </div>

      {selected ? (
        <section className="mp-hero" aria-label={`Listing: ${selected.title}`}>
          <div className="mp-hero-art">
            {selected.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={selected.imageUrl} alt={selected.title} />
            ) : (
              <div className="mp-hero-art-empty">
                <strong>{selected.title}</strong>
                <span>No image yet</span>
              </div>
            )}
            <span className="mp-kind-badge">
              <i aria-hidden="true" /> {kindLabel(selected.kind)}
              {selected.editionSize ? ` · ${selected.editionNumber ?? "N/A"}/${selected.editionSize}` : ""}
            </span>
            <div className="mp-cartel">
              <h2>{selected.title}</h2>
              <p>
                {[selected.medium, selected.dimensions, selected.year].filter(Boolean).join(" · ") ||
                  "Details to complete"}
              </p>
            </div>
          </div>

          <div className="mp-hero-panel">
            <p className="mp-eyebrow">Listing</p>
            <h2 className="mp-hero-title">{selected.title}</h2>
            <p className="mp-hero-sub">
              {[selected.artist || selected.sellerName, selected.year,
                selected.kind === "original" ? "unique piece" : kindLabel(selected.kind)]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="mp-hero-price">
              {selected.price === null ? "Price on request" : formatPrice(selected.price, selected.currency)}
            </p>
            <p className="mp-hero-equivalent">
              {fcfa !== null && selected.currency !== "XOF"
                ? `≈ ${fcfa.toLocaleString("fr-FR")} FCFA`
                : selected.currency === "XOF" && selected.price !== null
                  ? `${selected.price.toLocaleString("fr-FR")} FCFA`
                  : ""}
              {selected.minPrice !== null && selected.price !== null
                ? `${fcfa !== null || selected.currency === "XOF" ? " · " : ""}offers from ${formatPrice(selected.minPrice, selected.currency)}`
                : ""}
            </p>

            <div className="mp-status-row">
              <div className="mp-segmented" role="group" aria-label="Listing status">
                {STATUSES.map((status) => (
                  <button
                    key={status}
                    type="button"
                    className={selected.status === status ? "mp-seg-on" : ""}
                    aria-pressed={selected.status === status}
                    disabled={busy || selected.status === status}
                    onClick={() =>
                      void updateListing(selected.id, { status }, `Listing ${statusLabel(status).toLowerCase()}.`)
                    }
                  >
                    {status === "active" ? "Published" : statusLabel(status)}
                  </button>
                ))}
              </div>
              {selected.status === "active" && (
                <span className="mp-online">
                  <i aria-hidden="true" /> Live
                </span>
              )}
            </div>

            <div className="mp-kind-chips" role="group" aria-label="Listing kind">
              {KINDS.map((k) => (
                <button
                  key={k.value}
                  type="button"
                  className={selected.kind === k.value ? "mp-chip-on" : ""}
                  aria-pressed={selected.kind === k.value}
                  disabled={busy || selected.kind === k.value}
                  onClick={() => void updateListing(selected.id, { kind: k.value }, `Kind set to ${k.label}.`)}
                >
                  {k.label}
                </button>
              ))}
            </div>

            <dl className="mp-stats">
              <div>
                <dd>{selectedOffers}</dd>
                <dt>{selectedOffers === 1 ? "offer" : "offers"}</dt>
              </div>
              <div>
                <dd>{selected.inquiryCount}</dd>
                <dt>{selected.inquiryCount === 1 ? "inquiry" : "inquiries"}</dt>
              </div>
              <div>
                <dd>{selectedOrders}</dd>
                <dt>{selectedOrders === 1 ? "order" : "orders"}</dt>
              </div>
            </dl>

            <ul className="mp-conditions">
              <li>
                {selected.shippingIncluded ? "Shipping included in the price" : "Shipping not included"}
                {selected.shippingDelay ? ` · ships ${selected.shippingDelay}` : ""}
              </li>
              <li>{selected.returnsAccepted ? "Returns accepted" : "No returns"}</li>
              <li>{selected.oneTimePayment ? "Payment in one instalment" : "Instalments possible"}</li>
              {selected.saleConditions && <li>{selected.saleConditions}</li>}
            </ul>

            {editingPriceId === selected.id ? (
              <form
                className="mp-terms-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const nextPrice = priceDraft.trim() === "" ? null : Math.max(0, Math.floor(Number(priceDraft)));
                  const nextMin = minPriceDraft.trim() === "" ? null : Math.max(0, Math.floor(Number(minPriceDraft)));
                  void updateListing(
                    selected.id,
                    {
                      price: nextPrice,
                      minPrice: nextMin,
                      saleConditions: conditionsDraft.trim(),
                      shippingIncluded: shippingIncludedDraft,
                      shippingDelay: shippingDelayDraft.trim(),
                      returnsAccepted: returnsAcceptedDraft,
                      oneTimePayment: oneTimePaymentDraft,
                    },
                    "Sale terms updated.",
                  );
                  setEditingPriceId(null);
                }}
              >
                <label>
                  <span>Maximum price (shown)</span>
                  <input value={priceDraft} onChange={(e) => setPriceDraft(e.target.value)} inputMode="numeric" placeholder="New price (empty = on request)" autoFocus />
                </label>
                <label>
                  <span>Minimum price</span>
                  <input value={minPriceDraft} onChange={(e) => setMinPriceDraft(e.target.value)} inputMode="numeric" placeholder="Lowest price you accept" />
                </label>
                <label>
                  <span>Sale conditions</span>
                  <textarea value={conditionsDraft} onChange={(e) => setConditionsDraft(e.target.value)} rows={2} />
                </label>
                <label className="mp-check">
                  <input type="checkbox" checked={shippingIncludedDraft} onChange={(e) => setShippingIncludedDraft(e.target.checked)} />
                  <span>Shipping included in the price</span>
                </label>
                <label>
                  <span>Shipping time</span>
                  <input value={shippingDelayDraft} onChange={(e) => setShippingDelayDraft(e.target.value)} placeholder="e.g. Within 7 days" />
                </label>
                <label className="mp-check">
                  <input type="checkbox" checked={returnsAcceptedDraft} onChange={(e) => setReturnsAcceptedDraft(e.target.checked)} />
                  <span>Returns accepted</span>
                </label>
                <label className="mp-check">
                  <input type="checkbox" checked={oneTimePaymentDraft} onChange={(e) => setOneTimePaymentDraft(e.target.checked)} />
                  <span>Payment in one instalment</span>
                </label>
                <div className="mp-actions">
                  <button type="submit" className="mp-btn mp-btn-primary" disabled={busy}>
                    Save
                  </button>
                  <button type="button" className="mp-btn" onClick={() => setEditingPriceId(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="mp-hero-actions">
                <button type="button" className="mp-btn mp-btn-primary" disabled={busy} onClick={() => startEditing(selected)}>
                  Edit
                </button>
                <Link className="mp-btn" href={`/marketplace/${selected.id}`}>
                  Buyer preview
                </Link>
                <button type="button" className="mp-btn" disabled={busy} onClick={() => void shareListing(selected)}>
                  Share
                </button>
                {confirmingDeleteId === selected.id ? (
                  <>
                    <button type="button" className="mp-btn mp-btn-danger" disabled={busy} onClick={() => void deleteListing(selected.id)}>
                      Delete for good?
                    </button>
                    <button type="button" className="mp-btn mp-btn-quiet" onClick={() => setConfirmingDeleteId(null)}>
                      Keep it
                    </button>
                  </>
                ) : (
                  <button type="button" className="mp-btn mp-btn-quiet" disabled={busy} onClick={() => setConfirmingDeleteId(selected.id)}>
                    Delete
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      ) : (
        <section className="mp-hero-empty">
          <p className="mp-eyebrow">Listing</p>
          <h2>Your first listing, hung like a gallery page.</h2>
          <p>
            Pick an artwork in the form below, set a price, publish. It appears here as the hero
            listing, and on the public marketplace for buyers.
          </p>
        </section>
      )}

      {listings.length > 0 && (
        <section className="mp-others" aria-label="Your listings">
          <h2>Other listings</h2>
          <div className="mp-others-row">
            {listings.map((listing) => (
              <button
                key={listing.id}
                type="button"
                className={`mp-other ${selected?.id === listing.id ? "mp-other-on" : ""}`}
                aria-pressed={selected?.id === listing.id}
                onClick={() => {
                  setSelectedId(listing.id);
                  setEditingPriceId(null);
                  setConfirmingDeleteId(null);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                {listing.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={listing.imageUrl} alt="" loading="lazy" />
                ) : (
                  <span className="mp-other-noimg" aria-hidden="true" />
                )}
                <span className="mp-other-copy">
                  <strong>{listing.title}</strong>
                  <span className="mp-other-price">{formatPrice(listing.price, listing.currency)}</span>
                  <span className="mp-other-status">
                    <i aria-hidden="true" /> {statusLabel(listing.status)}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="mp-section">
        <h2>New listing</h2>
        <p className="mp-hint">
          Pick one of your own artworks to prefill the details, or list a work manually. It appears
          on the public marketplace at <Link href="/marketplace">/marketplace</Link> as soon as you
          save it. Buyers pay Lakisa, not you directly: Lakisa keeps its commission, pays the
          payment fee, and sends you the rest once the payment clears. Until automatic payments
          open, a buyer can also pay you directly by Mobile Money or bank transfer: put your
          payment details in your sale conditions, and confirm receipt in your Orders.{" "}
          <button type="button" className="mp-link-button" onClick={() => setShowSellerGuide(true)}>
            How selling works
          </button>
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", margin: "0 0 14px" }}>
          <LibraryPicker media="image" allowUpload onPick={pickLibraryWork} />
          <span className="mp-hint" style={{ margin: 0 }}>
            Pick any work from your library, or add a new one, and the listing below fills itself in.
          </span>
        </div>
        <form onSubmit={createListing} className="mp-form">
          <label>
            <span>From your artworks</span>
            <select value={artworkId} onChange={(e) => pickArtwork(e.target.value)}>
              <option value="">List manually, or pick an artwork</option>
              {artworks.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title} · {a.exhibitionTitle}
                </option>
              ))}
            </select>
          </label>
          <div className="mp-grid">
            <label>
              <span>Title *</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. The Nose Ring" required />
            </label>
            <label>
              <span>Artist</span>
              <input value={artist} onChange={(e) => setArtist(e.target.value)} placeholder="Artist name" />
            </label>
            <label>
              <span>Year</span>
              <input value={year} onChange={(e) => setYear(e.target.value)} placeholder="2026" />
            </label>
            <label>
              <span>Medium</span>
              <input value={medium} onChange={(e) => setMedium(e.target.value)} placeholder="Charcoal and acrylic on paper" />
            </label>
            <label>
              <span>Dimensions</span>
              <input value={dimensions} onChange={(e) => setDimensions(e.target.value)} placeholder="130 × 94 cm" />
            </label>
            <label>
              <span>Kind</span>
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Price (maximum price, shown on the listing)</span>
              <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="numeric" placeholder="Leave empty for price on request" />
            </label>
            <label>
              <span>Minimum price (lowest price you accept)</span>
              <input value={minPrice} onChange={(e) => setMinPrice(e.target.value)} inputMode="numeric" placeholder="Offers below this are refused automatically" />
            </label>
            <label>
              <span>Currency</span>
              <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            {kind === "edition" && (
              <>
                <label>
                  <span>Edition size</span>
                  <input value={editionSize} onChange={(e) => setEditionSize(e.target.value)} inputMode="numeric" placeholder="e.g. 10" />
                </label>
                <label>
                  <span>Edition number</span>
                  <input value={editionNumber} onChange={(e) => setEditionNumber(e.target.value)} inputMode="numeric" placeholder="e.g. 3" />
                </label>
              </>
            )}
          </div>
          <label>
            <span>Description</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="What should a buyer know about this work?" />
          </label>
          <label>
            <span>Image URL (optional, prefilled from the artwork)</span>
            <input value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="https://…" />
          </label>
          <fieldset className="mp-fieldset">
            <legend>Sale conditions</legend>
            <label>
              <span>Your conditions, in your own words</span>
              <textarea
                value={saleConditions}
                onChange={(e) => setSaleConditions(e.target.value)}
                rows={3}
                placeholder="e.g. The work ships rolled in a tube from Kampala. Framing is not included."
              />
            </label>
            <div className="mp-grid">
              <label className="mp-check">
                <input type="checkbox" checked={shippingIncluded} onChange={(e) => setShippingIncluded(e.target.checked)} />
                <span>Shipping included in the price</span>
              </label>
              <label className="mp-check">
                <input type="checkbox" checked={returnsAccepted} onChange={(e) => setReturnsAccepted(e.target.checked)} />
                <span>Returns accepted</span>
              </label>
              <label className="mp-check">
                <input type="checkbox" checked={oneTimePayment} onChange={(e) => setOneTimePayment(e.target.checked)} />
                <span>Payment in one instalment</span>
              </label>
              <label>
                <span>Shipping time</span>
                <input value={shippingDelay} onChange={(e) => setShippingDelay(e.target.value)} placeholder="e.g. Within 7 days" />
              </label>
            </div>
          </fieldset>
          <button type="submit" className="primary-button" disabled={busy}>
            {busy ? "Saving…" : "Publish listing"}
          </button>
        </form>
      </section>

      <section className="mp-section">
        <h2>
          Offers <span className="mp-count">{openOffers} open</span>
        </h2>
        <p className="mp-hint">
          Buyers make offers on your listings, between your minimum price and your maximum price.
          Accept an offer and the buyer pays that price through Lakisa; propose another price and
          the buyer can accept it or offer again; decline and the buyer can still make a new offer.
        </p>
        {offers.length === 0 ? (
          <div className="mp-empty">
            <strong>No offers yet.</strong>
            <p>When a buyer makes an offer on one of your listings, it lands here.</p>
          </div>
        ) : (
          <ul className="mp-inquiries">
            {offers.map((offer) => (
              <li key={offer.id} className="mp-inquiry">
                <div className="mp-inquiry-head">
                  <strong>{offer.buyerName}</strong>
                  <span className={`mp-badge mp-badge-${offer.status}`}>{offer.status}</span>
                </div>
                <p className="mp-inquiry-listing">
                  About: <Link href={`/marketplace/${offer.listingId}`}>{offer.listingTitle}</Link> ·{" "}
                  {new Date(offer.createdAt).toLocaleString()}
                </p>
                <p className="mp-inquiry-message">
                  Offer: {formatPrice(offer.amount, offer.currency)}
                  {offer.counterAmount !== null && ` · your counter: ${formatPrice(offer.counterAmount, offer.currency)}`}
                  {offer.message ? ` · “${offer.message}”` : ""}
                </p>
                {(offer.status === "open" || offer.status === "countered") && (
                  <div className="mp-actions">
                    <button type="button" className="mp-small-button" disabled={busy} onClick={() => void actOnOffer(offer.id, "accept")}>
                      Accept {formatPrice(offer.amount, offer.currency)}
                    </button>
                    <button type="button" className="mp-small-button" disabled={busy} onClick={() => void actOnOffer(offer.id, "decline")}>
                      Decline
                    </button>
                  </div>
                )}
                {offer.status === "open" && (
                  <form
                    className="mp-price-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const amount = Math.floor(Number(counterDrafts[offer.id] ?? ""));
                      if (!amount || amount <= 0) {
                        setNotice({ kind: "error", text: "Enter a counter price." });
                        return;
                      }
                      void actOnOffer(offer.id, "counter", amount);
                    }}
                  >
                    <input
                      value={counterDrafts[offer.id] ?? ""}
                      onChange={(e) => setCounterDrafts((current) => ({ ...current, [offer.id]: e.target.value }))}
                      inputMode="numeric"
                      placeholder={`Counter price (${offer.currency})`}
                    />
                    <button type="submit" className="mp-small-button" disabled={busy}>
                      Send counter offer
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mp-section">
        <h2>
          Orders <span className="mp-count">{orders.length}</span>
        </h2>
        <p className="mp-hint">
          When a buyer pays, the money goes through Lakisa: the price minus the Lakisa commission
          minus the payment fee is yours. Automatic orders stay pending payment until Flutterwave
          is connected, so no money moves yet. For a manual payment (Mobile Money or bank
          transfer, outside Lakisa), the buyer sends you the transaction reference and you confirm
          receipt below: the order moves to paid and the work is marked sold. Manual payments
          carry no payment fee, only the Lakisa commission.
        </p>
        {orders.length > 0 && (
          <div className="mp-totals">
            <div>
              <strong>
                {orderTotals.commission.length > 0
                  ? orderTotals.commission.map((t) => formatPrice(t.amount, t.currency)).join(" · ")
                  : "0"}
              </strong>
              <span>Lakisa commission on your sales</span>
            </div>
            <div>
              <strong>
                {orderTotals.netPaid.length > 0
                  ? orderTotals.netPaid.map((t) => formatPrice(t.amount, t.currency)).join(" · ")
                  : "0"}
              </strong>
              <span>Your share from paid orders</span>
            </div>
            <div>
              <strong>
                {orderTotals.netPending.length > 0
                  ? orderTotals.netPending.map((t) => formatPrice(t.amount, t.currency)).join(" · ")
                  : "0"}
              </strong>
              <span>Your share from orders waiting for payment</span>
            </div>
          </div>
        )}
        {orders.length === 0 ? (
          <div className="mp-empty">
            <strong>No orders yet.</strong>
            <p>When a buyer pays for one of your works, the order and its fee split land here.</p>
          </div>
        ) : (
          <ul className="mp-inquiries">
            {orders.map((order) => (
              <li key={order.id} className="mp-inquiry">
                <div className="mp-inquiry-head">
                  <strong>{order.listingTitle}</strong>
                  <span className={`mp-badge mp-badge-${order.status}`}>{order.status.replace(/_/g, " ")}</span>
                </div>
                <p className="mp-inquiry-listing">
                  Buyer: {order.buyerName} · <PaymentMethodLabel method={order.paymentMethod} /> ·{" "}
                  {new Date(order.createdAt).toLocaleString()}
                </p>
                {order.paymentReference && (
                  <p className="mp-inquiry-listing">Transaction reference: {order.paymentReference}</p>
                )}
                <dl className="mp-fees">
                  <div>
                    <dt>Agreed price</dt>
                    <dd>{formatPrice(order.finalPrice, order.currency)}</dd>
                  </div>
                  <div>
                    <dt>Lakisa commission ({Math.round(order.commissionRate * 100)}%)</dt>
                    <dd>-{formatPrice(order.commissionAmount, order.currency)}</dd>
                  </div>
                  <div>
                    <dt>
                      Payment fee (
                      {order.paymentFeeRate > 0
                        ? `${Math.round(order.paymentFeeRate * 100)}%, indicative`
                        : "no payment fee"}
                      )
                    </dt>
                    <dd>-{formatPrice(order.paymentFeeAmount, order.currency)}</dd>
                  </div>
                  <div>
                    <dt>You receive</dt>
                    <dd>{formatPrice(order.sellerNet, order.currency)}</dd>
                  </div>
                </dl>
                {order.status === "pending_payment" && (
                  <ManualPaymentSellerBox
                    order={order}
                    onUpdated={(updated) =>
                      setOrders((current) => current.map((o) => (o.id === updated.id ? updated : o)))
                    }
                  />
                )}
                {order.status === "pending_payment" && (
                  <div className="mp-actions">
                    <button type="button" className="mp-small-button" disabled={busy} onClick={() => void cancelOrder(order.id)}>
                      Cancel order
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mp-section">
        <h2>
          Purchase inquiries <span className="mp-count">{openInquiries} open</span>
        </h2>
        <p className="mp-hint">
          Buyers write to you through the listing page. There is no email notification yet. Check
          back here and reply directly to the buyer&apos;s email address.
        </p>
        <div className="mp-filter-row">
          {(["all", "open", "answered", "closed"] as const).map((f) => (
            <button
              key={f}
              type="button"
              className={`mp-filter ${inquiryFilter === f ? "mp-filter-active" : ""}`}
              onClick={() => setInquiryFilter(f)}
            >
              {f === "all" ? "All" : f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
        {visibleInquiries.length === 0 ? (
          <div className="mp-empty">
            <strong>No inquiries here yet.</strong>
            <p>
              {inquiryFilter === "all"
                ? "When a visitor asks about one of your listings, their message lands here with their email address."
                : `No ${inquiryFilter} inquiries.`}
            </p>
          </div>
        ) : (
          <ul className="mp-inquiries">
            {visibleInquiries.map((inquiry) => (
              <li key={inquiry.id} className="mp-inquiry">
                <div className="mp-inquiry-head">
                  <strong>{inquiry.buyerName}</strong>
                  <a href={`mailto:${inquiry.buyerEmail}`}>{inquiry.buyerEmail}</a>
                  <span className={`mp-badge mp-badge-${inquiry.status}`}>{inquiry.status}</span>
                </div>
                <p className="mp-inquiry-listing">
                  About: <Link href={`/marketplace/${inquiry.listingId}`}>{inquiry.listingTitle}</Link> ·{" "}
                  {formatPrice(inquiry.listingPrice, inquiry.listingCurrency)} · {new Date(inquiry.createdAt).toLocaleString()}
                </p>
                <p className="mp-inquiry-message">{inquiry.message}</p>
                <div className="mp-actions">
                  {inquiry.status !== "answered" && (
                    <button type="button" className="mp-small-button" disabled={busy} onClick={() => void updateInquiry(inquiry.id, "answered")}>
                      Mark answered
                    </button>
                  )}
                  {inquiry.status !== "closed" && (
                    <button type="button" className="mp-small-button" disabled={busy} onClick={() => void updateInquiry(inquiry.id, "closed")}>
                      Close
                    </button>
                  )}
                  {inquiry.status !== "open" && (
                    <button type="button" className="mp-small-button mp-small-button-quiet" disabled={busy} onClick={() => void updateInquiry(inquiry.id, "open")}>
                      Reopen
                    </button>
                  )}
                  <a className="mp-small-button mp-small-button-link" href={`mailto:${inquiry.buyerEmail}?subject=${encodeURIComponent(`About “${inquiry.listingTitle}” on Lakisa`)}`}>
                    Reply by email
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <style>{`
        .mp-wrap {
          --navy: #203e64; --gold: #b08d4f; --gold-soft: #d2af69;
          --ink: #203e64; --paper: #ffffff; --muted: #6f7680;
          --line: #e8e0d2; --surface-2: #f3ead9; --surface-3: #ffffff;
          display: grid; gap: 30px; color: #1d2733;
          background: #faf7f1; border: 1px solid #e8e0d2; border-radius: 28px;
          padding: 28px; box-shadow: 0 24px 60px rgba(32,62,100,.08);
        }
        .mp-wrap .primary-button {
          background: var(--navy); color: #fff; border: 1px solid var(--navy);
          border-radius: 999px; padding: 9px 20px; font-size: 13px; font-weight: 700;
          justify-self: start;
        }
        .mp-wrap .primary-button:hover { background: #18304f; }
        .mp-wrap > * { min-width: 0; }
        .mp-toprow { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; flex-wrap: wrap; }
        .mp-seller-eyebrow { margin: 0; color: var(--gold); font-size: 12px; font-weight: 800; letter-spacing: .24em; text-transform: uppercase; }
        .mp-topcount { margin: 0; color: var(--muted); font-size: 13px; }
        .mp-eyebrow { margin: 0; color: var(--gold); font-size: 12px; font-weight: 800; letter-spacing: .24em; text-transform: uppercase; }

        .mp-hero { display: grid; grid-template-columns: minmax(300px,.95fr) minmax(340px,1.05fr); gap: 36px; align-items: stretch; }
        .mp-hero-art { position: relative; border-radius: 22px; overflow: hidden; min-height: 560px; background: linear-gradient(160deg,#dbe7f2 0%,#f3ead9 58%,#e7dcc4 100%); box-shadow: 0 24px 50px rgba(32,62,100,.14); }
        .mp-hero-art > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
        .mp-hero-art-empty { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; gap: 8px; padding: 32px; }
        .mp-hero-art-empty strong { font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 34px; color: var(--navy); }
        .mp-hero-art-empty span { color: var(--muted); font-size: 12px; letter-spacing: .08em; text-transform: uppercase; }
        .mp-kind-badge { position: absolute; top: 16px; left: 16px; z-index: 2; display: inline-flex; align-items: center; gap: 7px; background: rgba(255,255,255,.9); backdrop-filter: blur(10px); color: var(--navy); border-radius: 999px; padding: 7px 14px; font-size: 13px; font-weight: 600; }
        .mp-kind-badge i, .mp-online i, .mp-other-status i { width: 8px; height: 8px; border-radius: 50%; background: var(--gold-soft); flex: none; }
        .mp-cartel { position: absolute; left: 18px; bottom: 18px; z-index: 2; max-width: min(420px, calc(100% - 36px)); background: rgba(255,255,255,.88); backdrop-filter: blur(16px); border: 1px solid rgba(255,255,255,.7); border-radius: 18px; padding: 16px 20px; box-shadow: 0 18px 44px rgba(32,62,100,.18); }
        .mp-cartel h2 { margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: clamp(24px,3vw,34px); line-height: 1.1; color: #1d2733; overflow-wrap: anywhere; }
        .mp-cartel p { margin: 6px 0 0; color: var(--muted); font-size: 13.5px; }

        .mp-hero-panel { display: flex; flex-direction: column; min-width: 0; padding: 4px 2px 2px; }
        .mp-hero-title { margin: 8px 0 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: clamp(38px,4.6vw,58px); line-height: 1.05; color: #141a22; overflow-wrap: anywhere; }
        .mp-hero-sub { margin: 8px 0 0; color: var(--muted); font-size: 15px; }
        .mp-hero-price { margin: 22px 0 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: clamp(52px,6.4vw,84px); line-height: .98; letter-spacing: -.02em; color: var(--navy); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
        .mp-hero-equivalent { margin: 10px 0 0; color: var(--muted); font-size: 14.5px; font-variant-numeric: tabular-nums; min-height: 1.2em; }

        .mp-status-row { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-top: 20px; }
        .mp-segmented { display: inline-flex; gap: 4px; background: #efe8da; border-radius: 999px; padding: 4px; max-width: 100%; }
        .mp-segmented button { border: 0; background: transparent; color: var(--muted); cursor: pointer; border-radius: 999px; padding: 9px 18px; font: inherit; font-size: 13.5px; font-weight: 700; white-space: nowrap; transition: background .18s ease, color .18s ease; }
        .mp-segmented button:hover:not(:disabled) { color: var(--navy); }
        .mp-segmented .mp-seg-on { background: #fff; color: var(--navy); box-shadow: 0 4px 14px rgba(32,62,100,.14); cursor: default; }
        .mp-online { display: inline-flex; align-items: center; gap: 7px; background: #f3ead9; color: var(--navy); border-radius: 999px; padding: 7px 14px; font-size: 13px; font-weight: 600; }

        .mp-kind-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
        .mp-kind-chips button { border: 1px solid var(--line); background: #fff; color: var(--muted); cursor: pointer; border-radius: 999px; padding: 8px 18px; font: inherit; font-size: 13.5px; font-weight: 600; }
        .mp-kind-chips button:hover:not(:disabled) { color: var(--navy); border-color: var(--gold-soft); }
        .mp-kind-chips .mp-chip-on { background: var(--navy); border-color: var(--navy); color: #fff; cursor: default; }

        .mp-stats { display: flex; gap: clamp(28px,5vw,64px); margin: 26px 0 0; padding-bottom: 20px; border-bottom: 1px solid var(--line); }
        .mp-stats > div { display: grid; gap: 2px; }
        .mp-stats dd { margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 34px; line-height: 1; color: var(--navy); font-variant-numeric: tabular-nums; }
        .mp-stats dt { color: var(--muted); font-size: 13px; }

        .mp-conditions { list-style: none; margin: 20px 0 0; padding: 16px 20px; display: grid; gap: 9px; background: #f6f0e2; border-radius: 16px; font-size: 14px; color: #2a3442; }
        .mp-conditions li { position: relative; padding-left: 18px; line-height: 1.5; overflow-wrap: anywhere; }
        .mp-conditions li::before { content: ""; position: absolute; left: 0; top: .48em; width: 7px; height: 7px; border-radius: 50%; background: var(--gold-soft); }

        .mp-hero-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
        .mp-btn { display: inline-flex; align-items: center; padding: 9px 20px; border: 1px solid var(--line); border-radius: 999px; background: #fff; color: var(--navy); font: inherit; font-size: 13.5px; font-weight: 700; cursor: pointer; text-decoration: none; }
        .mp-btn:hover { border-color: var(--gold-soft); }
        .mp-btn:disabled { opacity: .5; cursor: not-allowed; }
        .mp-btn-primary { background: var(--navy); border-color: var(--navy); color: #fff; }
        .mp-btn-primary:hover { background: #18304f; }
        .mp-btn-quiet { background: transparent; border-color: transparent; color: var(--muted); }
        .mp-btn-danger { border-color: #d8a49a; color: #7a2e22; }

        .mp-hero-empty { display: grid; gap: 10px; padding: 34px; border: 1px dashed #d9c9a3; border-radius: 22px; background: #fff; }
        .mp-hero-empty h2 { margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: clamp(28px,3.6vw,42px); line-height: 1.12; color: var(--navy); max-width: 560px; }
        .mp-hero-empty p:last-child { margin: 0; color: var(--muted); line-height: 1.6; max-width: 560px; }

        .mp-others h2 { margin: 0 0 14px; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 24px; color: var(--navy); }
        .mp-others-row { display: flex; gap: 14px; overflow-x: auto; padding-bottom: 6px; scrollbar-width: thin; }
        .mp-other { display: flex; align-items: center; gap: 14px; flex: 0 0 auto; max-width: 320px; text-align: left; padding: 10px 16px 10px 10px; border: 1px solid var(--line); border-radius: 18px; background: #fff; cursor: pointer; font: inherit; }
        .mp-other:hover { border-color: var(--gold-soft); }
        .mp-other-on { border-color: var(--navy); box-shadow: 0 10px 26px rgba(32,62,100,.12); }
        .mp-other img, .mp-other-noimg { width: 58px; height: 72px; border-radius: 12px; object-fit: cover; background: linear-gradient(160deg,#dbe7f2,#f3ead9); flex: none; display: block; }
        .mp-other-copy { display: grid; gap: 3px; min-width: 0; }
        .mp-other-copy strong { font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 16.5px; color: #1d2733; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .mp-other-price { font-family: "Fraunces", Georgia, serif; font-size: 15px; color: var(--navy); font-variant-numeric: tabular-nums; }
        .mp-other-status { display: inline-flex; align-items: center; gap: 6px; justify-self: start; background: #f3ead9; color: var(--navy); border-radius: 999px; padding: 3px 10px; font-size: 11.5px; font-weight: 600; }

        .mp-section h2 { margin: 0 0 8px; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 26px; color: var(--navy); }
        .mp-count { font: 600 12px/1 var(--font-body, inherit); color: var(--gold); }
        .mp-hint { margin: 0 0 16px; color: var(--muted); line-height: 1.6; max-width: 760px; font-size: 13.5px; }
        .mp-hint a { color: var(--navy); text-decoration: underline; }
        .mp-notice { margin: 0; padding: 12px 16px; border: 1px solid #d9c9a3; border-radius: 14px; background: #f7f1e3; color: #5c4a1e; overflow-wrap: anywhere; }
        .mp-notice-error { border-color: #d8a49a; background: #f9ecea; color: #7a2e22; }
        .mp-form { display: grid; gap: 14px; padding: 22px; border: 1px solid var(--line); border-radius: 20px; background: #fff; }
        .mp-form label, .mp-fieldset label, .mp-terms-form label { display: grid; gap: 6px; font-size: 12px; font-weight: 600; color: var(--navy); }
        .mp-form label > span, .mp-fieldset label > span, .mp-terms-form label > span { color: var(--muted); font-weight: 500; }
        .mp-form input, .mp-form select, .mp-form textarea,
        .mp-fieldset input:not([type="checkbox"]), .mp-fieldset textarea,
        .mp-terms-form input, .mp-terms-form textarea,
        .mp-price-form input, .mp-wrap .mp-manual-form input {
          width: 100%; padding: 10px 12px; border: 1px solid var(--line); border-radius: 12px;
          background: #fff; color: #1d2733; font: inherit; font-weight: 400;
        }
        .mp-form input:focus, .mp-form select:focus, .mp-form textarea:focus,
        .mp-terms-form input:focus, .mp-terms-form textarea:focus { outline: 2px solid rgba(176,141,79,.45); outline-offset: 1px; }
        .mp-form textarea, .mp-fieldset textarea, .mp-terms-form textarea { resize: vertical; }
        .mp-fieldset { margin: 0; padding: 16px; border: 1px solid var(--line); border-radius: 16px; display: grid; gap: 14px; background: #fdfbf7; }
        .mp-fieldset legend { padding: 0 6px; font-size: 12px; font-weight: 700; color: var(--navy); }
        .mp-check { display: flex !important; flex-direction: row !important; align-items: center; gap: 8px !important; font-size: 12.5px; font-weight: 500 !important; color: #1d2733; cursor: pointer; }
        .mp-check input { width: auto !important; accent-color: var(--navy); }
        .mp-link-button { padding: 0; border: 0; background: transparent; color: var(--navy); font: inherit; font-size: inherit; font-weight: 700; text-decoration: underline; cursor: pointer; }
        .mp-terms-form { display: grid; gap: 10px; margin-top: 20px; padding: 16px; border: 1px solid var(--line); border-radius: 16px; background: #fff; }
        .mp-fees { margin: 12px 0 0; display: grid; gap: 6px; max-width: 460px; }
        .mp-fees > div { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; }
        .mp-fees dt { color: var(--muted); }
        .mp-fees dd { margin: 0; font-weight: 700; color: var(--navy); font-variant-numeric: tabular-nums; }
        .mp-totals { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin-bottom: 16px; }
        .mp-totals > div { display: grid; gap: 4px; padding: 16px; border: 1px solid var(--line); border-radius: 16px; background: #fff; }
        .mp-totals strong { font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 24px; color: var(--navy); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
        .mp-totals span { color: var(--muted); font-size: 12px; line-height: 1.5; }
        .mp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
        .mp-badge { display: inline-block; flex-shrink: 0; padding: 4px 11px; border-radius: 999px; font-size: 11px; font-weight: 700; background: #f3ead9; color: var(--navy); text-transform: capitalize; }
        .mp-badge-sold, .mp-badge-closed, .mp-badge-withdrawn, .mp-badge-declined, .mp-badge-cancelled { background: #ece7dd; color: #6b655a; }
        .mp-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
        .mp-small-button { display: inline-flex; align-items: center; padding: 7px 14px; border: 1px solid var(--line); border-radius: 999px; background: #fff; color: var(--navy); font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; text-decoration: none; }
        .mp-small-button:hover { border-color: var(--gold-soft); }
        .mp-small-button:disabled { opacity: .5; cursor: not-allowed; }
        .mp-small-button-quiet { background: transparent; border-color: transparent; color: var(--muted); }
        .mp-small-button-danger { border-color: #d8a49a; color: #7a2e22; }
        .mp-price-form { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
        .mp-price-form input { flex: 1 1 160px; width: auto; }
        .mp-empty { padding: 22px; border: 1px dashed #d9c9a3; border-radius: 18px; background: #fff; }
        .mp-empty strong { font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 18px; color: var(--navy); }
        .mp-empty p { margin: 6px 0 0; color: var(--muted); line-height: 1.6; font-size: 13.5px; }
        .mp-filter-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
        .mp-filter { padding: 7px 16px; border: 1px solid var(--line); border-radius: 999px; background: #fff; color: var(--muted); font: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer; }
        .mp-filter-active { background: var(--navy); color: #fff; border-color: var(--navy); }
        .mp-inquiries { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
        .mp-inquiry { padding: 18px 20px; border: 1px solid var(--line); border-radius: 18px; background: #fff; }
        .mp-inquiry-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
        .mp-inquiry-head strong { font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 18px; color: #1d2733; }
        .mp-inquiry-head a { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
        .mp-inquiry-listing { margin: 8px 0 0; color: var(--muted); font-size: 12.5px; line-height: 1.55; }
        .mp-inquiry-listing a { color: var(--navy); font-weight: 600; }
        .mp-inquiry-message { margin: 10px 0 0; line-height: 1.65; white-space: pre-wrap; font-size: 14px; color: #2a3442; overflow-wrap: anywhere; }
        .mp-wrap .mp-manual-form { margin-top: 14px; padding: 16px; border: 1px solid #e3d5b8; border-radius: 16px; background: #fbf6ea; }
        @media (max-width: 900px) {
          .mp-hero { grid-template-columns: 1fr; gap: 24px; }
          .mp-hero-art { min-height: 0; aspect-ratio: 4 / 4.4; }
        }
        @media (max-width: 640px) {
          .mp-wrap { padding: 18px 16px; border-radius: 22px; gap: 24px; }
          .mp-form { padding: 16px; }
          .mp-segmented { display: grid; grid-template-columns: repeat(4, 1fr); width: 100%; }
          .mp-segmented button { padding: 9px 4px; font-size: 12px; }
          .mp-hero-art { aspect-ratio: 4 / 4.6; }
          .mp-cartel { left: 12px; bottom: 12px; padding: 13px 16px; }
          .mp-stats { gap: 30px; }
          .mp-hero-actions .mp-btn { padding: 9px 16px; }
          .mp-inquiry { padding: 16px; }
        }
      `}</style>
    </div>
  );
}

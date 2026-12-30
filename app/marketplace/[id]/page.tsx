import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import ListingInquiryForm from "@/components/marketplace-inquiry-form";
import MarketplaceOfferBox from "@/components/marketplace-offer";
import CurrencySelector, { RatesNote } from "@/components/currency-selector";
import BrandLogo from "@/components/brand-logo";
import PublicNav from "@/components/public-nav";
import ListingPrice from "@/components/listing-price";
import MarketplaceFavorite from "@/components/marketplace-favorite";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  PAYMENT_FEE_RATES,
  commissionRateForPlan,
  getSellerPlanSlug,
  toClientOffer,
  toClientOrder,
  type ClientOffer,
  type ClientOrder,
} from "@/lib/marketplace-sales";
import "@/components/marketplace-public.css";

type RouteProps = { params: Promise<{ id: string }> };

function kindLabel(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

export async function generateMetadata({ params }: RouteProps): Promise<Metadata> {
  const { id } = await params;
  const listing = await db.listing.findUnique({ where: { id }, select: { title: true, artist: true, description: true } });
  if (!listing) return { title: "Listing not found: Lakisa" };
  return {
    title: `${listing.title}: Lakisa Marketplace`,
    description: listing.description || `${listing.title} by ${listing.artist}, for sale on Lakisa.`,
  };
}

// Public listing detail. The seller's name and the work's details are
// public; the inquiry form and the offer box are the working paths to
// a sale. Checkout is a labelled Flutterwave integration point: there
// is no payment provider connected, so an order by card is recorded
// as pending payment and no money moves on this page. A manual
// payment (Mobile Money or bank transfer, outside Lakisa) is the
// temporary way to complete a sale, confirmed by hand. Stripe is not
// used: it cannot operate from Uganda. V2 design (maquette
// Marketplace): full-frame image with a glass cartel, huge serif
// price with the real FCFA equivalent, artist net and commission
// shown openly, manual payment assumed in a cream box, no fake
// checkout.
export default async function ListingDetailPage({ params }: RouteProps) {
  const { id } = await params;
  const listing = await db.listing.findUnique({
    where: { id },
    include: { seller: { select: { id: true, name: true } } },
  });
  if (!listing || listing.status === "withdrawn") notFound();

  const user = await getCurrentUser();
  const isOwner = user?.id === listing.sellerId;
  const openToInquiries = listing.status === "active" || listing.status === "reserved";

  // The seller's plan sets the commission, shown openly to every
  // visitor. The buyer's own offer and pending order load when signed
  // in. Fees are recomputed server-side when the order is created;
  // the page only previews them.
  const planSlug = await getSellerPlanSlug(listing.sellerId);
  const commissionRate = commissionRateForPlan(planSlug);
  let myOffer: ClientOffer | null = null;
  let myOrder: ClientOrder | null = null;
  if (user && !isOwner) {
    const [offer, order] = await Promise.all([
      db.offer.findFirst({
        where: {
          listingId: listing.id,
          buyerId: user.id,
          status: { in: ["open", "countered", "accepted"] },
        },
        include: {
          listing: { select: { title: true, currency: true } },
          buyer: { select: { name: true } },
          seller: { select: { name: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      db.order.findFirst({
        where: { listingId: listing.id, buyerId: user.id, status: "pending_payment" },
        include: {
          listing: { select: { title: true } },
          buyer: { select: { name: true } },
          seller: { select: { name: true } },
        },
      }),
    ]);
    myOffer = offer ? toClientOffer(offer) : null;
    myOrder = order ? toClientOrder(order) : null;
  }
  const openToOffers = listing.status === "active" || myOrder !== null;
  const commissionPct = Math.round(commissionRate * 100);
  const artistNet =
    listing.price !== null ? listing.price - Math.round(listing.price * commissionRate) : null;
  const tag =
    listing.kind === "edition" && listing.editionSize
      ? `Edition ${listing.editionNumber ?? "N/A"}/${listing.editionSize}`
      : listing.kind === "original"
        ? "Original · 1 of 1"
        : kindLabel(listing.kind);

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
        <Link href="/marketplace" className="mp-back">
          ‹ Marketplace
        </Link>
        <div className="mp-detail-grid">
          <div className="mp-detail-media">
            <span className="mp-tag">{tag}</span>
            <MarketplaceFavorite listingId={listing.id} title={listing.title} />
            {listing.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={listing.imageUrl} alt={listing.title} />
            ) : (
              <div className="mp-detail-media-empty">
                <span>No image provided</span>
              </div>
            )}
            <div className="mp-cartel">
              <h1>{listing.title}</h1>
              <p>
                {listing.artist}
                {listing.year ? ` · ${listing.year}` : ""}
                {listing.medium ? ` · ${listing.medium}` : ""}
                {listing.status !== "active" ? ` · ${listing.status}` : ""}
              </p>
            </div>
          </div>

          <div>
            <div className="mp-price-row">
              <div className="mp-price-huge">
                <ListingPrice price={listing.price} currency={listing.currency} variant="detail" />
              </div>
              <div className="mp-price-side">
                <CurrencySelector id="mp-detail-currency" />
                <div>
                  <RatesNote />
                </div>
              </div>
            </div>
            {artistNet !== null && listing.price !== null && (
              <p className="mp-net">
                Artist receives <strong>{formatMoney(artistNet, listing.currency)}</strong> with
                manual payment. Lakisa commission {commissionPct}%, shown openly.
              </p>
            )}

            <dl className="mp-facts">
              <div>
                <dt>Medium</dt>
                <dd>{listing.medium ?? kindLabel(listing.kind)}</dd>
              </div>
              <div>
                <dt>Size</dt>
                <dd>{listing.dimensions ?? "Ask the artist"}</dd>
              </div>
              <div>
                <dt>Shipping</dt>
                <dd>
                  {listing.shippingIncluded ? "Included in the price" : "Agreed with artist"}
                  {listing.shippingDelay ? ` · ships within ${listing.shippingDelay}` : ""}
                </dd>
              </div>
              <div>
                <dt>Certificate</dt>
                <dd>Ask the artist</dd>
              </div>
            </dl>

            <dl className="mp-facts-more">
              <div>
                <dt>Seller</dt>
                <dd>{listing.seller.name}</dd>
              </div>
              {listing.editionSize && (
                <div>
                  <dt>Edition</dt>
                  <dd>
                    {listing.editionNumber ?? "N/A"} of {listing.editionSize}
                  </dd>
                </div>
              )}
              <div>
                <dt>Status</dt>
                <dd>{listing.status === "active" ? "For sale" : listing.status.charAt(0).toUpperCase() + listing.status.slice(1)}</dd>
              </div>
              {listing.minPrice !== null && listing.price !== null && (
                <div>
                  <dt>Price range</dt>
                  <dd>
                    From {formatMoney(listing.minPrice, listing.currency)} to {formatMoney(listing.price, listing.currency)}
                  </dd>
                </div>
              )}
              <div>
                <dt>Returns</dt>
                <dd>{listing.returnsAccepted ? "Accepted" : "Not accepted"}</dd>
              </div>
              <div>
                <dt>Payment</dt>
                <dd>{listing.oneTimePayment ? "In one payment" : "Payment in instalments possible"}</dd>
              </div>
              <div>
                <dt>Listed</dt>
                <dd>{new Date(listing.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}</dd>
              </div>
            </dl>

            {listing.description && <p className="mp-description">{listing.description}</p>}
            {listing.saleConditions && (
              <div className="mp-conditions">
                <h2>Sale conditions</h2>
                <p>{listing.saleConditions}</p>
              </div>
            )}
            {isOwner && (
              <p className="mp-owner-note">
                This is your listing.{" "}
                <Link href="/tools/marketplace">Manage it in the Marketplace tool</Link>.
              </p>
            )}

            <div className="mp-paybox">
              <h2>How payment works</h2>
              <p>
                No automatic checkout yet. You agree with the artist, pay by Mobile Money or
                transfer, and Lakisa confirms the sale by hand.
              </p>
              <p>
                Buying goes through Lakisa: you agree the price with the seller, then pay Lakisa.
                Lakisa keeps its commission, pays the payment fee, and sends the rest to the
                seller. Automatic payment is not open yet: no payment provider is connected to
                Lakisa, so an order by card stays pending payment and you are not charged.
              </p>
              <p>
                Until then, you can pay the seller directly, outside Lakisa, by Mobile Money
                (MTN/Airtel) or bank transfer, using the payment details in the sale conditions,
                and send the transaction reference on your order. The seller confirms receipt by
                hand, and the order moves to paid. A manual payment carries no payment fee, only
                the Lakisa commission.
              </p>
              <details>
                <summary>Checkout: Flutterwave integration point (not connected)</summary>
                <p style={{ marginTop: 10 }}>To turn this into a real automatic checkout, the platform needs:</p>
                <ul>
                  <li>A Flutterwave account for the platform, with its keys in the Vercel project environment.</li>
                  <li>
                    Payment confirmation wired into the pending order, so the work is marked sold
                    only when the payment clears.
                  </li>
                </ul>
                <p>
                  Until then, never send payment details through the inquiry form, and agree
                  payment with the seller by email first.
                </p>
              </details>
            </div>

            {!isOwner && openToInquiries && (
              <>
                <div className="mp-cta-row">
                  <a href="#contact-artist" className="mp-cta mp-cta-solid">
                    Contact the artist
                  </a>
                  {openToOffers &&
                    (user ? (
                      <a href="#make-offer" className="mp-cta mp-cta-outline">
                        Make an offer
                      </a>
                    ) : (
                      <Link href="/login" className="mp-cta mp-cta-outline">
                        Make an offer
                      </Link>
                    ))}
                </div>
                <p className="mp-nocharge">Nothing is charged on this page.</p>
              </>
            )}
          </div>
        </div>

        <div className="mp-actions-stack">
          {openToOffers && user && !isOwner ? (
            <>
              <div id="make-offer">
                <MarketplaceOfferBox
                  listingId={listing.id}
                  price={listing.price}
                  minPrice={listing.minPrice}
                  currency={listing.currency}
                  commissionRate={commissionRate}
                  cardFeeRate={PAYMENT_FEE_RATES.card}
                  mobileFeeRate={PAYMENT_FEE_RATES.mobile_money}
                  myOffer={myOffer}
                  myOrder={myOrder}
                />
              </div>
              <div id="contact-artist">
                <ListingInquiryForm listingId={listing.id} listingTitle={listing.title} />
              </div>
            </>
          ) : openToInquiries && !isOwner ? (
            <div id="contact-artist">
              <ListingInquiryForm listingId={listing.id} listingTitle={listing.title} />
            </div>
          ) : listing.status === "sold" ? (
            <div className="mp-note">
              <strong>This work has sold.</strong>
              <p>It stays listed as a record. Browse the marketplace for other works by this artist.</p>
            </div>
          ) : isOwner ? (
            <div className="mp-note">
              <strong>Your listing.</strong>
              <p>Visitors see the offer and buy box here; their offers arrive in your Marketplace tool.</p>
            </div>
          ) : (
            <div className="mp-note">
              <strong>Inquiries are closed for this listing.</strong>
              <p>It is no longer open for sale.</p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

/**
 * Open Graph / Twitter share images (1200 × 630 JPEG in public/images/og).
 * JPEG on purpose: WhatsApp and several link scrapers do not reliably render WebP previews.
 * Routes without their own image fall back to `home` (never the bare logo).
 * Absolute URLs come from `metadataBase` in app/layout.tsx.
 */
import type { Metadata, ResolvingMetadata } from 'next';

export type OgImage = { url: string; width: number; height: number; alt: string };

const og = (file: string, alt: string): OgImage => ({ url: `/images/og/${file}`, width: 1200, height: 630, alt });

export const OG_IMAGES = {
  home: og('og-home.jpg', 'Octopus B2B — source, store and sell from China'),
  sourcing: og('og-sourcing.jpg', 'Product sourcing'),
  brand: og('og-brand.jpg', 'Make My Brand'),
  pools: og('og-pools.jpg', 'MOQ pools'),
  warehouse: og('og-warehouse.jpg', 'Warehouse (3PL)'),
  dropship: og('og-dropship.jpg', 'Dropshipping'),
  turnkey: og('og-turnkey.jpg', 'Turnkey projects'),
} as const satisfies Record<string, OgImage>;

export type OgKey = keyof typeof OG_IMAGES;
export const OG_DEFAULT = OG_IMAGES.home;

/** Social strings (og:/twitter: title + description) for the routes with their own share image. <title> is separate. */
export const OG_TEXT: Record<OgKey, { title: string; description: string }> = {
  home: {
    title: 'Source, store and sell from China',
    description: 'Sourcing, branding, group buying, warehousing and dropshipping — one account, verified factories, and the landed cost before you pay.',
  },
  // /services/sourcing description says "before you pay anything".
  // This is only true while current_service_price('rfq') == 0.
  // The fee was US$5.00 until 28 Nov 2026. If an RFQ fee is ever set
  // above zero, this line must change.
  sourcing: {
    title: 'Product sourcing from verified China factories',
    description: 'Send one request and get quotes with unit price, MOQ, lead time and landed cost — before you pay anything.',
  },
  brand: {
    title: 'Make My Brand — your logo, your packaging',
    description: 'Logo printing, full-colour retail boxes, labels and inserts. Proofs and samples before production runs.',
  },
  pools: {
    title: 'MOQ pools — the bulk price without the bulk order',
    description: 'Share a factory minimum with other buyers. Pay a deposit held in escrow and the balance only when the pool fills.',
  },
  warehouse: {
    title: 'Warehouse and 3PL in China',
    description: 'Store goods in our China warehouse, then pick, pack and ship worldwide. Storage, handling and shipping quoted up front.',
  },
  dropship: {
    title: 'Dropshipping from China',
    description: 'Push products to your store and we fulfil each order from China. No stock to buy and no minimums.',
  },
  turnkey: {
    title: 'Turnkey projects set up from China',
    description: 'Gyms, laundromats, cafés and more — equipment sourced, inspected and shipped as one project.',
  },
};

/**
 * openGraph + twitter for one route. Metadata merges shallowly (a page's openGraph replaces the parent's), so the
 * parent's type / siteName / locale / card are carried forward and only title, description, url and image are set here.
 */
export async function shareMetadata(key: OgKey, url: string, parent: ResolvingMetadata): Promise<Pick<Metadata, 'openGraph' | 'twitter'>> {
  const { openGraph, twitter } = await parent;
  const { title, description } = OG_TEXT[key];
  const image = OG_IMAGES[key];
  return {
    openGraph: { ...(openGraph as Metadata['openGraph']), title, description, url, images: [image] },
    twitter: { ...(twitter as Metadata['twitter']), title, description, images: [image] },
  };
}

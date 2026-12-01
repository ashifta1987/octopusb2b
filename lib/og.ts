/**
 * Open Graph / Twitter share images (1200 × 630 JPEG in public/images/og).
 * JPEG on purpose: WhatsApp and several link scrapers do not reliably render WebP previews.
 * Routes without their own image fall back to `home` (never the bare logo).
 * Absolute URLs come from `metadataBase` in app/layout.tsx.
 */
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

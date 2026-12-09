import type { NextConfig } from "next";

// The standalone customer portal (repo ashifta1987/octopusb2b-customer).
// Set NEXT_PUBLIC_CUSTOMER_PORTAL_URL to https://app.hostoctopus.com once that
// domain has its DNS records; until then the vercel.app address is live and
// works, so the move needs no code change. Kept identical to the constant in
// components/store-shell.tsx on purpose.
const CUSTOMER_PORTAL =
  process.env.NEXT_PUBLIC_CUSTOMER_PORTAL_URL ?? 'https://octopusb2b-customer.vercel.app';

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // brand kit step 4: pictures from the media store (public site-media bucket) through next/image
  images: {
    remotePatterns: [{ protocol: 'https', hostname: '*.supabase.co', pathname: '/storage/v1/object/public/site-media/**' }],
    // Next 16 allows only [75] by default; 82 (service card photos) and 85 (home hero photo) are used on the marketing pages
    qualities: [75, 82, 85],
  },
  // authInterrupts: forbidden() → 403 page for another supplier's product in the distributor portal (item 3, 8 Nov 2026)
  experimental: { serverActions: { bodySizeLimit: '6mb' }, authInterrupts: true, optimizePackageImports: ['lucide-react', '@octopus/ui'] },
  partialPrefetching: true,
  // Turnkey T0 (26 Nov 2026): the ADDON-31 project, Atlas and lead pages are retired; their URLs go to the Turnkey overview.
  // Design handoff (Nov 2026): /turnkey is the overview (page 07) and the live catalogue is /turnkey/catalogue (page 08), so `catalogue` is excluded too.
  redirects() {
    return [
      { source: '/turnkey/atlas', destination: '/turnkey', permanent: true },
      { source: '/turnkey/confirmation/:id', destination: '/account/turnkey', permanent: true },
      { source: '/turnkey/:slug((?!(?:services|terms|catalogue)$)[a-z0-9-]+)/:rest*', destination: '/turnkey', permanent: true },
      { source: '/turnkey/:slug((?!(?:services|terms|catalogue)$)[a-z0-9-]+)', destination: '/turnkey', permanent: true },
      // Warehouse OS W7 (owner, 26 Nov 2026: "remove the old, follow the new"): the legacy 3PL / shipping screens are gone.
      // Query strings pass through (e.g. /office/shipping?order=<id> opens the shipment creator on B2B shipments).
      { source: '/office/shipping', destination: '/office/shipping/b2b-shipments', permanent: true },
      { source: '/request/3pl', destination: '/3pl', permanent: true },
      // Department homes (Dropshipping · Warehousing · Shipping): screens moved to the department that owns them. Old
      // bookmarks and links keep working; `:path*` also matches the bare path, and query strings pass through.
      // the bare old path in one hop (the :path* form below would add a trailing slash and a second redirect)
      { source: '/office/dropship/rates', destination: '/office/shipping/rates', permanent: true },
      // Duty module removed (migration 308): the customs page is gone; its old addresses go to Shipping rates in one hop.
      { source: '/office/dropship/compliance', destination: '/office/shipping/rates', permanent: true },
      { source: '/office/shipping/customs', destination: '/office/shipping/rates', permanent: true },
      { source: '/office/warehouse/carriers', destination: '/office/shipping/carriers', permanent: true },
      { source: '/office/warehouse/dispatch', destination: '/office/shipping/dispatch', permanent: true },
      { source: '/office/warehouse/b2b-shipments', destination: '/office/shipping/b2b-shipments', permanent: true },
      { source: '/office/dropship/fees', destination: '/office/warehouse/fees', permanent: true },
      { source: '/office/dropship/rates/:path*', destination: '/office/shipping/rates/:path*', permanent: true },
      { source: '/office/dropship/compliance/:path*', destination: '/office/shipping/rates', permanent: true },
      { source: '/office/shipping/customs/:path*', destination: '/office/shipping/rates', permanent: true },
      { source: '/office/warehouse/carriers/:path*', destination: '/office/shipping/carriers/:path*', permanent: true },
      { source: '/office/warehouse/dispatch/:path*', destination: '/office/shipping/dispatch/:path*', permanent: true },
      { source: '/office/warehouse/b2b-shipments/:path*', destination: '/office/shipping/b2b-shipments/:path*', permanent: true },
      { source: '/office/dropship/fees/:path*', destination: '/office/warehouse/fees/:path*', permanent: true },
      // Customer portal (9 Dec 2026): the shop is now the standalone customer
      // portal (project octopusb2b-customer), at CUSTOMER_PORTAL above. The six
      // /shop pages stay in the tree behind these redirects so there is
      // something to fall back to until the portal has carried real traffic.
      // Temporary (307), not permanent: a 308 is cached by the browser for good
      // and could not be undone for customers who had already followed it.
      { source: '/shop', destination: `${CUSTOMER_PORTAL}/`, permanent: false },
      { source: '/shop/products', destination: `${CUSTOMER_PORTAL}/catalogue`, permanent: false },
      { source: '/shop/products/:slug', destination: `${CUSTOMER_PORTAL}/product/:slug`, permanent: false },
      { source: '/shop/pools', destination: `${CUSTOMER_PORTAL}/pools`, permanent: false },
      { source: '/shop/quote-list', destination: `${CUSTOMER_PORTAL}/cart`, permanent: false },
      { source: '/shop/turnkey', destination: `${CUSTOMER_PORTAL}/turnkey`, permanent: false },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

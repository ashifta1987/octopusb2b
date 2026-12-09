/**
 * Where a customer goes to sign in and manage their account.
 *
 * The customer portal is a separate application (repo
 * ashifta1987/octopusb2b-customer). The /account area in this app still works
 * and is kept as a fallback, but no customer-facing link points at it.
 *
 * Set NEXT_PUBLIC_CUSTOMER_PORTAL_URL to https://app.hostoctopus.com once that
 * domain has its DNS records. Until then the vercel.app address is live, so
 * moving over is an environment variable, not a code change.
 *
 * NEXT_PUBLIC_ so client components can read it; it is a public URL, not a
 * secret. next.config.ts keeps its own copy of this value because a Next
 * config cannot rely on the "@/" path alias.
 *
 * Staff entry points (/office, /distributor, /staff/login) are unrelated and
 * must keep using in-app paths.
 */
export const CUSTOMER_PORTAL =
  process.env.NEXT_PUBLIC_CUSTOMER_PORTAL_URL ?? 'https://octopusb2b-customer.vercel.app';

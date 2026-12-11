import 'server-only';
import crypto from 'node:crypto';
import { problem } from './problem';

/**
 * Dropship Step 5 · guard for the internal endpoints the Shopify app calls.
 *
 * The Shopify app is a SEPARATE deployment (Remix) that owns Shopify OAuth, token exchange and
 * the store's offline access token. Since 8 Dec 2026 no Shopify token ever reaches Octopus B2B:
 * the app keeps the token (offline tokens expire hourly and only the app can refresh them) and
 * runs pushes itself. The app never writes the database directly either: it calls
 * /api/internal/dropship/shopify/* (status, disconnect, compliance, push claim/result) with this
 * shared secret, and Octopus B2B does the writing. The connection itself is NOT made through
 * these routes — it is recorded by the merchant's own signed-in session in
 * app/account/dropship/stores/finish/actions.ts (see docs/shopify-connection-flow.md).
 *
 * The same secret is used in the other direction (Octopus B2B → the app's
 * /api/internal/install/claim and /api/internal/push/run).
 *
 * Same shape as checkCron: constant-time compare, no detail in the refusal.
 */
export function checkInternalApp(req: Request): Response | null {
  const secret = process.env.OCTOPUS_INTERNAL_CONNECT_SECRET;
  // length floor: a short or accidentally-empty secret must not become a usable password
  if (!secret || secret.length < 32) {
    return problem(503, 'NOT_CONFIGURED', 'OCTOPUS_INTERNAL_CONNECT_SECRET is not set (needs at least 32 characters).');
  }
  const got = Buffer.from(req.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return problem(401, 'UNAUTHORIZED', 'Invalid internal app secret.');
  }
  return null;
}

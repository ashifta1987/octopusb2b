import 'server-only';
import crypto from 'node:crypto';
import { problem } from './problem';

/**
 * Dropship Step 5 · guard for the internal endpoints the Shopify app calls.
 *
 * The Shopify app is a SEPARATE deployment (Remix) that owns Shopify OAuth and token exchange.
 * It never holds CONNECTOR_TOKEN_KEY and never writes the database itself: it posts to
 * /api/internal/dropship/shopify/* with a shared secret, and Octopus B2B does the sealing and
 * the writing. One place knows how to encrypt a store token.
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

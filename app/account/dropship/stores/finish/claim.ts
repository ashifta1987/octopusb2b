import { z } from 'zod';

/**
 * Dropship Step 5 · pure helpers for the Shopify finish action (actions.ts). Kept out of the 'use server' file because a
 * server-action module may only export async functions. No I/O here.
 */

export const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/**
 * What the Shopify app's POST /api/internal/install/claim answers on success (docs/shopify-connection-flow.md).
 * Every field except shop_domain may be null: the app reports null when Shopify did not return it (provisionShop).
 * z.object() strips unknown keys, so anything else the app sends (an access token, an org id) is dropped here and can
 * never reach s5_connection_activate.
 */
export const ClaimSchema = z.object({
  shop_domain: z.string().regex(SHOP_RE),
  scopes: z.array(z.string().regex(/^[a-z_]{1,64}$/)).max(50).nullish(),
  shop_name: z.string().max(255).nullish(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
  external_store_id: z.string().regex(/^gid:\/\/shopify\/Shop\/\d+$/).nullish(),
  location_id: z.string().regex(/^gid:\/\/shopify\/Location\/\d+$/).nullish(),
  fulfillment_service_id: z.string().regex(/^gid:\/\/shopify\/FulfillmentService\/\d+(\?id=true)?$/).nullish(),
});
export type Claim = z.infer<typeof ClaimSchema>;

/** Refusal codes from the app that the finish page has a message for; anything else is shown as CLAIM_REFUSED. */
export const APP_ERROR_CODES = ['RECEIPT_EXPIRED', 'RECEIPT_INVALID', 'NOT_INSTALLED', 'NO_TOKEN', 'SHOP_UNREADABLE'] as const;
export function appErrorCode(code: unknown): string {
  return typeof code === 'string' && (APP_ERROR_CODES as readonly string[]).includes(code) ? code : 'CLAIM_REFUSED';
}

/**
 * Same rule as the database's ds_role_allows(role, 'setup') (migration 247): owner and manager may connect stores,
 * support may not. Unlike ds_assert_role, a missing role (not a member of this company) is refused: activation runs
 * with the service role, so there is no later organisation check to fall back on.
 */
export function roleAllowsSetup(role: unknown): boolean {
  return role === 'owner' || role === 'manager';
}

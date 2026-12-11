import { z } from 'zod';

/**
 * Shopify order intake contract v1 (Octopus Dropship Shopify app → octopusb2b).
 *
 * The app verifies the Shopify webhook HMAC, reads the fulfilment order with the Admin API and posts it here with
 * Bearer OCTOPUS_INTERNAL_CONNECT_SECRET. octopusb2b decides with the existing Dropship rules (ds_order_intake /
 * ds_order_channel_cancel, wrapped by ds_shopify_fulfillment_request / ds_shopify_cancellation_request, migration 358).
 *
 * Data minimisation: the buyer email is never accepted (unknown keys are stripped by zod), the order note and line titles
 * are validated for size but not forwarded, and nothing personal is ever logged — log lines carry ids and codes only.
 */
export const MAX_BODY_BYTES = 64 * 1024;

export const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const gid = (type: string) => new RegExp(`^gid://shopify/${type}/[0-9]{1,20}$`);
export const FULFILLMENT_ORDER_GID = gid('FulfillmentOrder');
const ORDER_GID = gid('Order');
const FO_LINE_GID = gid('FulfillmentOrderLineItem');
const VARIANT_GID = gid('ProductVariant');

const text = (max: number) => z.string().max(max).nullish();
const currency = z.string().regex(/^[A-Z]{3}$/);

const Address = z.object({
  first_name: text(255),
  last_name: text(255),
  company: text(255),
  address1: text(255),
  address2: text(255),
  city: text(255),
  province: text(255),
  zip: text(40),
  country_code: z.string().regex(/^[A-Z]{2}$/).nullish(),
  phone: text(64),
});

const Line = z.object({
  fulfillment_order_line_item_id: z.string().regex(FO_LINE_GID),
  // null = a custom item / deleted variant: answered as UNMAPPED_LINE, not a 400
  variant_gid: z.string().regex(VARIANT_GID).nullish(),
  sku: text(255),
  title: text(255),
  quantity: z.number().int().min(1).max(10_000),
  buyer_unit_price_minor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullish(),
  buyer_price_currency: currency.nullish(),
});

export const FulfillmentRequestBody = z.object({
  contract_version: z.literal(1),
  shop_domain: z.string().trim().toLowerCase().regex(SHOP_RE),
  webhook_id: text(128),
  request: z.object({
    fulfillment_order_id: z.string().regex(FULFILLMENT_ORDER_GID),
    status: text(40),
    request_status: text(40),
    external_order_id: z.string().regex(ORDER_GID).nullish(),
    external_order_name: text(64),
    buyer_currency: currency,
    note: text(5_000),
    buyer_name: text(255),
    buyer_phone: text(64),
    destination_country: z.string().regex(/^[A-Z]{2}$/).nullish(),
    shipping_address: Address.nullish(),
    lines: z.array(Line).min(1).max(250),
    truncated: z.boolean(),
  }),
});
export type FulfillmentRequestBody = z.infer<typeof FulfillmentRequestBody>;

export const CancellationRequestBody = z.object({
  contract_version: z.literal(1),
  shop_domain: z.string().trim().toLowerCase().regex(SHOP_RE),
  webhook_id: text(128),
  fulfillment_order_id: z.string().regex(FULFILLMENT_ORDER_GID),
  message: text(1_000),
});
export type CancellationRequestBody = z.infer<typeof CancellationRequestBody>;

/** Exactly what ds_shopify_fulfillment_request reads — the note, titles and SKUs stay behind. */
export function toRpcRequest(r: FulfillmentRequestBody['request']) {
  return {
    fulfillment_order_id: r.fulfillment_order_id,
    external_order_id: r.external_order_id ?? null,
    external_order_name: r.external_order_name ?? null,
    buyer_currency: r.buyer_currency,
    buyer_phone: r.buyer_phone ?? null,
    shipping_address: r.shipping_address ?? null,
    truncated: r.truncated,
    lines: r.lines.map((l) => ({
      fulfillment_order_line_item_id: l.fulfillment_order_line_item_id,
      variant_gid: l.variant_gid ?? null,
      quantity: l.quantity,
      buyer_unit_price_minor: l.buyer_unit_price_minor ?? null,
      buyer_price_currency: l.buyer_price_currency ?? null,
    })),
  };
}

/** Reads a JSON body of at most MAX_BODY_BYTES (64 KB); too large or not JSON → ok: false with a field-free detail. */
export async function readJsonBody(req: Request): Promise<{ ok: true; body: unknown } | { ok: false; detail: string }> {
  if (Number(req.headers.get('content-length') ?? '0') > MAX_BODY_BYTES) return { ok: false, detail: 'Body too large.' };
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return { ok: false, detail: 'Body could not be read.' };
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return { ok: false, detail: 'Body too large.' };
  try {
    return { ok: true, body: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, detail: 'Body must be JSON.' };
  }
}

/** Field paths only — never the offending values (they can be personal data). */
export function issuePaths(e: z.ZodError): string {
  return [...new Set(e.issues.map((i) => i.path.join('.') || '(body)'))].slice(0, 10).join(', ');
}

/** RPC errors: 'INVALID_INPUT: …' is the caller's fault (400); anything else is transient for the app (503 → Shopify retries). */
export function isInvalidInput(e: { message?: string } | null | undefined): boolean {
  return /^INVALID_INPUT\b/.test(e?.message ?? '');
}

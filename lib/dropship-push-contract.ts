/**
 * Shopify push · the payload contract between octopusb2b (producer) and the Octopus Dropship Shopify app (executor).
 *
 * octopusb2b owns the catalogue, pricing and the queue; `ds_push_enqueue` writes `dropship_push_jobs.payload` in this shape
 * (migration 342 added `payload_version` and `weight_g`). The Shopify app holds the store's token (it is the only party that
 * can refresh it — offline tokens expire hourly) and claims jobs through /api/internal/dropship/shopify/push/claim.
 * The app keeps a copy of these types in app/lib/push/contract.ts; both sides pin PUSH_PAYLOAD_VERSION in a test.
 *
 * WHITE-LABEL RULE (absolute): what crosses the boundary is built from the explicit field lists below — never by copying a
 * row — so a column or key added later cannot leak. `assertNoForbiddenKeys` is a second net over the finished response.
 * The job row's `pricing` (landed cost, profit, rule band, FX) and internal ids never cross.
 */

export const PUSH_PAYLOAD_VERSION = 1 as const;

export type PushStockLabel = 'in_stock' | 'low' | 'out' | 'extended';

export type PushPayloadVariant = {
  variant_id: string;
  model_no: string;
  sku: string;
  options: Record<string, string>;
  price_minor: number;
  compare_at_minor: number | null;
  stock_status: PushStockLabel;
  weight_g: number | null;
  variant_gid: string | null;
  inventory_item_gid: string | null;
};

export type PushPayload = {
  payload_version: number;
  listing_ref: string;
  product_gid: string | null;
  title: string;
  description_html: string;
  vendor: string | null;
  product_type: string | null;
  tags: string[];
  collection: string | null;
  handle: string | null;
  seo: { title: string | null; description: string | null } | null;
  status: 'DRAFT' | 'ACTIVE';
  images: string[];
  currency: string;
  currency_exponent: number | null;
  location_gid: string | null;
  sync: { stock: boolean; price: boolean };
  variants: PushPayloadVariant[];
};

export type UnlinkPayload = {
  product_gid: string | null;
  location_gid: string | null;
  stock_to_zero_first: boolean;
  inventory_item_gids: string[];
};

/** What the Shopify app receives for one claimed job. */
export type AdapterJob =
  | { job_id: string; kind: 'push'; attempts: number; max_attempts: number; payload: PushPayload }
  | { job_id: string; kind: 'unlink'; attempts: number; max_attempts: number; payload: UnlinkPayload };

/** Keys that must never appear anywhere in a response to the Shopify app (or anything the merchant's store can see). */
export const FORBIDDEN_KEY_RE = /^(source_type|source_ref|supplier.*|.*_supplier.*|cost.*|.*_cost.*|.*cost_cents|landed.*|.*_landed.*|profit.*|.*_profit.*|pricing|rule_band|fx|org_id|product_id|store_connection_id|listing_id|item_id|batch_id)$/i;

export class ForbiddenKeyError extends Error {
  constructor(readonly path: string) {
    super(`Forbidden key in adapter response: ${path}`);
    this.name = 'ForbiddenKeyError';
  }
}

/** Walks a value and throws if any object key matches FORBIDDEN_KEY_RE. */
export function assertNoForbiddenKeys(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoForbiddenKeys(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY_RE.test(k)) throw new ForbiddenKeyError(`${path}.${k}`);
      assertNoForbiddenKeys(v, `${path}.${k}`);
    }
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : v == null ? null : String(v));
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const int = (v: unknown): number => Math.trunc(num(v) ?? 0);
const bool = (v: unknown): boolean => v === true;
const LABELS: PushStockLabel[] = ['in_stock', 'low', 'out', 'extended'];

function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) if (typeof val === 'string') out[k] = val;
  }
  return out;
}

function pickVariant(v: Record<string, unknown>): PushPayloadVariant {
  return {
    variant_id: str(v.variant_id) ?? '',
    model_no: str(v.model_no) ?? '',
    sku: str(v.sku) ?? str(v.model_no) ?? '',
    options: stringMap(v.options),
    price_minor: int(v.price_minor),
    compare_at_minor: num(v.compare_at_minor),
    stock_status: LABELS.includes(v.stock_status as PushStockLabel) ? (v.stock_status as PushStockLabel) : 'out',
    weight_g: num(v.weight_g),
    variant_gid: str(v.variant_gid),
    inventory_item_gid: str(v.inventory_item_gid),
  };
}

/** The push payload, rebuilt from the explicit field list (unknown keys are dropped). */
export function pickPushPayload(p: Record<string, unknown>): PushPayload {
  const seo = p.seo && typeof p.seo === 'object' ? (p.seo as Record<string, unknown>) : null;
  const sync = p.sync && typeof p.sync === 'object' ? (p.sync as Record<string, unknown>) : {};
  const images = Array.isArray(p.images) ? p.images.filter((x): x is string => typeof x === 'string') : typeof p.images === 'string' ? [p.images] : [];
  return {
    payload_version: int(p.payload_version) || PUSH_PAYLOAD_VERSION,
    listing_ref: str(p.listing_ref) ?? '',
    product_gid: str(p.product_gid),
    title: str(p.title) ?? '',
    description_html: str(p.description_html) ?? '',
    vendor: str(p.vendor),
    product_type: str(p.product_type),
    tags: Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === 'string') : [],
    collection: str(p.collection),
    handle: str(p.handle),
    seo: seo ? { title: str(seo.title), description: str(seo.description) } : null,
    status: p.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT',
    images,
    currency: str(p.currency) ?? 'USD',
    currency_exponent: num(p.currency_exponent),
    location_gid: str(p.location_gid),
    sync: { stock: bool(sync.stock), price: bool(sync.price) },
    variants: Array.isArray(p.variants) ? p.variants.filter((v) => v && typeof v === 'object').map((v) => pickVariant(v as Record<string, unknown>)) : [],
  };
}

export function pickUnlinkPayload(p: Record<string, unknown>): UnlinkPayload {
  return {
    product_gid: str(p.product_gid),
    location_gid: str(p.location_gid),
    stock_to_zero_first: p.stock_to_zero_first !== false,
    inventory_item_gids: Array.isArray(p.inventory_item_gids) ? p.inventory_item_gids.filter((x): x is string => typeof x === 'string' && x !== '') : [],
  };
}

/**
 * The serialiser for one claimed job (a row returned by ds_push_claim_for_shop). Only job_id, kind, attempts, max_attempts and
 * the rebuilt payload leave; org_id, store_connection_id, product_id, the pricing snapshot and anything else stay here.
 */
export function toAdapterJob(row: Record<string, unknown>): AdapterJob {
  const payload = row.payload && typeof row.payload === 'object' ? (row.payload as Record<string, unknown>) : {};
  const base = { job_id: str(row.id) ?? '', attempts: int(row.attempts), max_attempts: int(row.max_attempts) };
  const job: AdapterJob = row.kind === 'unlink'
    ? { ...base, kind: 'unlink', payload: pickUnlinkPayload(payload) }
    : { ...base, kind: 'push', payload: pickPushPayload(payload) };
  assertNoForbiddenKeys(job);
  return job;
}

/** Owner-set units per stock label (setting dropship.stock_quantities). null = not set → the app parks push jobs. */
export type StockPolicy = { in_stock: number; low: number; extended: number };

export type AdapterClaimResponse = { jobs: AdapterJob[]; payload_version: number; stock_policy: StockPolicy | null };

function pickStockPolicy(p: StockPolicy | null | undefined): StockPolicy | null {
  if (!p) return null;
  const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null);
  const in_stock = n(p.in_stock), low = n(p.low), extended = n(p.extended);
  return in_stock === null || low === null || extended === null ? null : { in_stock, low, extended };
}

/** The whole claim response: serialised jobs plus the stock policy, checked once more as a unit. */
export function toAdapterClaimResponse(rows: Record<string, unknown>[], stockPolicy: StockPolicy | null = null): AdapterClaimResponse {
  const out: AdapterClaimResponse = { jobs: rows.map(toAdapterJob), payload_version: PUSH_PAYLOAD_VERSION, stock_policy: pickStockPolicy(stockPolicy) };
  assertNoForbiddenKeys(out);
  return out;
}

/**
 * What the app reports back for a finished job, rebuilt from explicit fields before ds_push_complete sees it.
 * Push: variant_id must be one of the job's own variants (`allowedVariantIds`, taken from the job row) — the app cannot
 * attach a link to a variant it was not sent. Returns null when the shape is unusable.
 */
export function pickJobResult(kind: 'push' | 'unlink', raw: unknown, allowedVariantIds: string[] = []): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (kind === 'unlink') {
    return { zeroed: int(r.zeroed), left_location: int(r.left_location), kept_at_zero: int(r.kept_at_zero) };
  }
  const productGid = str(r.product_gid);
  if (!productGid || !/^gid:\/\/shopify\/Product\/\d+$/.test(productGid)) return null;
  const allowed = new Set(allowedVariantIds);
  const variants = (Array.isArray(r.variants) ? r.variants : [])
    .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v))
    .filter((v) => allowed.has(String(v.variant_id)))
    .map((v) => {
      const out: Record<string, unknown> = {
        variant_id: String(v.variant_id),
        variant_gid: str(v.variant_gid),
        inventory_item_gid: str(v.inventory_item_gid),
        sku: str(v.sku),
        price_minor: num(v.price_minor) === null ? null : Math.trunc(num(v.price_minor)!),
        compare_at_minor: num(v.compare_at_minor) === null ? null : Math.trunc(num(v.compare_at_minor)!),
      };
      if (LABELS.includes(v.stock_status as PushStockLabel)) out.stock_status = v.stock_status;
      return out;
    });
  if (variants.length === 0 || variants.some((v) => !v.variant_gid)) return null;
  const status = str(r.store_status);
  return {
    product_gid: productGid,
    store_status: status && /^(ACTIVE|DRAFT|ARCHIVED|UNLISTED)$/i.test(status) ? status : null,
    variants,
    collection_matched: typeof r.collection_matched === 'boolean' ? r.collection_matched : null,
  };
}

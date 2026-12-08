import type { CardProduct, Factory, TagRef, Tier } from './data';

/**
 * Pure storefront card mapper (no server imports, so unit tests can feed it rows).
 *
 * Customers always see USD (owner rule, 8 Dec 2026). A listing may be STORED in CNY by China staff, but every price a
 * buyer sees comes from the database's derived USD columns — products.min_price_usd_cents and
 * price_tiers.unit_price_usd_cents (migration 347: convert_amount → round_minor at the rate in force, trigger-maintained).
 * No conversion or rounding happens here, and the stored currency / CNY amounts are not even selected.
 */
export type UsdRawTier = { min_qty: number; unit_price_usd_cents: number | string | null };

export type RawCard = Omit<CardProduct, 'tiers' | 'tags' | 'factory' | 'currency' | 'min_price_cents'> & {
  min_price_usd_cents: number | string | null;
  price_tiers: UsdRawTier[] | null;
  product_tags: { tags: TagRef | TagRef[] | null }[] | null;
};

/** A derived USD column value → integer minor units, or null (no price). */
export function usdMinor(v: number | string | null | undefined): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Tiers from price_tiers.unit_price_usd_cents, sorted by quantity; a tier without a USD value is left out. */
export function usdTiers(rows: UsdRawTier[] | null | undefined): Tier[] {
  return (rows ?? [])
    .flatMap((t) => {
      const v = usdMinor(t.unit_price_usd_cents);
      return v == null ? [] : [{ min_qty: Number(t.min_qty), unit_price_cents: v }];
    })
    .sort((a, b) => a.min_qty - b.min_qty);
}

/** Raw product row (CARD_COLS) → CardProduct, every price in USD. */
export function shapeCard(r: RawCard, factory: Factory | null): CardProduct {
  const { price_tiers, product_tags, min_price_usd_cents, ...rest } = r;
  return {
    ...rest,
    currency: 'USD',
    min_price_cents: usdMinor(min_price_usd_cents),
    tiers: usdTiers(price_tiers),
    tags: (product_tags ?? []).flatMap((t) => (Array.isArray(t.tags) ? t.tags : t.tags ? [t.tags] : [])),
    factory,
  };
}

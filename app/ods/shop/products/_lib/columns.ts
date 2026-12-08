/**
 * The exact columns the ODS product page selects via the public client (tests/unit/ods-shop-price.test.ts checks these).
 * Customer-safe only (Part 1 rule 7): no supplier_id / supplier name or code, no factory id, no model number,
 * no cost, no margin, no internal status columns. Prices: only the derived USD columns (migration 347) — never the stored
 * listing currency or a CNY amount (customers always see USD). product_factory is read separately for `verified` only; confidential
 * factory code / spec raw fields are read strictly server-side with the admin client and sanitized before leaving data.ts.
 */
export const PRODUCT_COLS =
  'id, slug, title, unit, moq, min_price_usd_cents, image_url, category_id, lead_time_days, description, incoterm, hs_code, qty_per_carton, ' +
  'net_weight, gross_weight, product_size_mm, colour_box_mm, carton_size_mm, octopus_dropship, ready_to_ship, seo_title, seo_description, pool_minimum_pledge, ' +
  'price_tiers(min_qty, unit_price_usd_cents), product_tags(tags(name, slug, kind)), product_specs(name, value, sort), product_media(url, alt, sort, kind), ' +
  'product_certificates(certificates(id, name, issuer, status, expires_at))';

export const PRODUCT_FACTORY_COLS = 'verified';

/** Column names that must never appear in a customer-facing select. */
export const FORBIDDEN_COLUMN = /(supplier|factory_id|factory_code|model_no|model_number|sourcing_model|cost|margin|hs_code_status|internal)/i;

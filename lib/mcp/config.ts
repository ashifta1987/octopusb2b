/**
 * Octopus B2B — MCP read-only config
 *
 * Built against the real octopusb2b schema (checked 30 Nov 2026).
 *
 * The `columns` list per table is the privacy boundary: anything not named
 * here is never fetched. Deliberately excluded from products:
 *   supplier_id, markup_pct, sell_price_mode, import_notes,
 *   rejection_reason, moderation_hold_reason
 * and the whole product_costs table (supplier_cost_cents).
 * Excluded from suppliers: contact_name, contact_email, contact_phone, notes.
 *
 * Prices (owner rule, 8 Dec 2026): the MCP caller only ever gets USD. A listing may be STORED in CNY
 * (products.currency / price_tiers.currency), so the stored min_price_cents / unit_price_cents and the
 * currency column are NOT fetched; the derived USD columns are (min_price_usd_cents,
 * unit_price_usd_cents — converted and rounded in the database, migration 347).
 */

export const TABLES = {
    products: {
        table: "products",
        // Full detail, used by get_product only.
        columns:
            "id, sku, slug, title, description, category_id, status, unit, moq, " +
            "lead_time_days, incoterm, origin_country, hs_code, ready_to_ship, featured, " +
            "min_price_usd_cents, factory_model, net_weight, product_size_mm, " +
            "qty_per_carton, carton_size_mm, gross_weight, image_url",
        // Search results: no description — they run to 1,500+ characters each.
        listColumns:
            "id, sku, slug, title, category_id, unit, moq, lead_time_days, incoterm, " +
            "origin_country, hs_code, ready_to_ship, featured, min_price_usd_cents, image_url",
        searchColumns: ["title", "sku", "description", "factory_model"],
    },

    priceTiers: {
        table: "price_tiers",
        columns: "min_qty, unit_price_usd_cents",
        productKey: "product_id",
    },

    categories: {
        table: "categories",
        columns: "id, parent_id, name, slug, level, hs_code, sort, active",
    },

    suppliers: {
        table: "suppliers",
        columns:
            "id, code, legal_name, country, province, city, supplier_type, verified, " +
            "main_categories, identity_status",
        searchColumns: ["legal_name", "city", "main_categories"],
    },

    turnkeyProjects: {
        table: "turnkey_projects",
        columns:
            "project_id, title, category, short_reason, starting_budget_usd, budget_unit, " +
            "lead_time_days, best_markets, hub_label, status, is_starter_pick, floor_area_m2, " +
            "overview_md, highlights",
        searchColumns: ["title", "category", "short_reason"],
    },
} as const;

/** Hard cap on rows any single tool may return. */
export const MAX_ROWS = 25;

/** Prices are stored as integer cents. Never return raw cents to Claude. */
export const centsToUsd = (c: number | string | null | undefined) =>
    c == null || c === "" ? null : Number((Number(c) / 100).toFixed(2));

type McpRow = Record<string, unknown>;

/**
 * Product row → MCP output: `min_price_usd` from the derived USD column. Any stored-price / currency field that
 * might be on the row is dropped, so a CNY amount can never reach the caller.
 */
export function mcpProduct(p: McpRow): McpRow {
    const { min_price_usd_cents, min_price_cents: _stored, currency: _cur, ...rest } = p;
    void _stored; void _cur;
    return { ...rest, min_price_usd: centsToUsd(min_price_usd_cents as number | string | null) };
}

/** Price tier row → MCP price break, in USD (price_tiers.unit_price_usd_cents). */
export function mcpPriceBreak(t: McpRow): { min_qty: number; unit_price_usd: number | null; currency: "USD" } {
    return {
        min_qty: Number(t.min_qty),
        unit_price_usd: centsToUsd(t.unit_price_usd_cents as number | string | null),
        currency: "USD",
    };
}
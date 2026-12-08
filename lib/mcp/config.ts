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
 */

export const TABLES = {
    products: {
        table: "products",
        // Full detail, used by get_product only.
        columns:
            "id, sku, slug, title, description, category_id, status, unit, moq, " +
            "lead_time_days, incoterm, origin_country, hs_code, ready_to_ship, featured, " +
            "min_price_cents, currency, factory_model, net_weight, product_size_mm, " +
            "qty_per_carton, carton_size_mm, gross_weight, image_url",
        // Search results: no description — they run to 1,500+ characters each.
        listColumns:
            "id, sku, slug, title, category_id, unit, moq, lead_time_days, incoterm, " +
            "origin_country, hs_code, ready_to_ship, featured, min_price_cents, currency, image_url",
        searchColumns: ["title", "sku", "description", "factory_model"],
    },

    priceTiers: {
        table: "price_tiers",
        columns: "min_qty, unit_price_cents, currency",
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
export const centsToUsd = (c: number | null | undefined) =>
    c == null ? null : Number((c / 100).toFixed(2));
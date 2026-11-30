import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { supabase, ok, fail } from "@/lib/mcp/supabase";
import { TABLES, MAX_ROWS, centsToUsd } from "@/lib/mcp/config";

type Row = Record<string, unknown>;

/**
 * Octopus B2B — remote MCP server (READ ONLY)
 *
 * Endpoint: https://hostoctopus.com/mcp
 * Auth:     shared secret in the x-api-key header
 * Built for mcp-handler v2 / @modelcontextprotocol/server v2 / zod 4.
 *
 * No insert, update, delete or RPC call anywhere in this file.
 */

const handler = createMcpHandler((server) => {
    server.registerTool(
        "search_products",
        {
            title: "Search products",
            description:
                "Search the Octopus B2B sourcing catalogue. Returns SKU, title, MOQ, lead time in days, " +
                "starting price in USD, incoterm and origin country. Use this whenever the user asks what " +
                "products are available, what something costs, or what the minimum order is.",
            inputSchema: z.object({
                query: z
                    .string()
                    .describe("Keyword matched against title, SKU, description and factory model"),
                category_slug: z.string().optional().describe("Category slug to narrow the search"),
                ready_to_ship: z
                    .boolean()
                    .optional()
                    .describe("Only products held in stock and ready to ship"),
                limit: z.number().int().min(1).max(MAX_ROWS).default(10),
            }),
        },
        async ({ query, category_slug, ready_to_ship, limit }) => {
            const cfg = TABLES.products;

            let categoryId: string | undefined;
            if (category_slug) {
                const { data: cat } = await supabase
                    .from(TABLES.categories.table)
                    .select("id")
                    .eq("slug", category_slug)
                    .maybeSingle();
                if (!cat) return fail(`No category with slug "${category_slug}".`);
                categoryId = (cat as { id: string }).id;
            }

            let q = supabase
                .from(cfg.table)
                .select(cfg.listColumns)
                .or(cfg.searchColumns.map((c) => `${c}.ilike.%${query}%`).join(","))
                .eq("status", "live")
                .is("archived_at", null)
                .limit(limit);

            if (categoryId) q = q.eq("category_id", categoryId);
            if (ready_to_ship) q = q.eq("ready_to_ship", true);

            const { data, error } = await q;
            if (error) return fail(error.message);
            if (!data?.length) return ok({ results: [], note: "No products matched that search." });

            const results = (data as unknown as Row[]).map((p) => {
                const { min_price_cents, ...rest } = p;
                return { ...rest, min_price_usd: centsToUsd(min_price_cents as number | null) };
            });

            return ok({ count: results.length, results });
        }
    );

    server.registerTool(
        "get_product",
        {
            title: "Get product",
            description:
                "Get full details of one product by SKU or slug, including its quantity price breaks " +
                "(price per unit at each minimum quantity, in USD) and carton/packing dimensions. " +
                "Use after search_products when the user asks about a specific item.",
            inputSchema: z.object({
                identifier: z.string().describe("The product SKU or URL slug"),
            }),
        },
        async ({ identifier }) => {
            const cfg = TABLES.products;

            const { data: product, error } = await supabase
                .from(cfg.table)
                .select(cfg.columns)
                .or(`sku.eq.${identifier},slug.eq.${identifier}`)
                .eq("status", "live")
                .maybeSingle();

            if (error) return fail(error.message);
            if (!product) return fail(`No product found with SKU or slug "${identifier}".`);

            const tCfg = TABLES.priceTiers;
            const { data: tiers } = await supabase
                .from(tCfg.table)
                .select(tCfg.columns)
                .eq(tCfg.productKey, (product as unknown as Row).id as string)
                .order("min_qty", { ascending: true });

            const { min_price_cents, ...rest } = product as unknown as Row;

            return ok({
                product: { ...rest, min_price_usd: centsToUsd(min_price_cents as number | null) },
                price_breaks: (tiers ?? []).map((t: Row) => ({
                    min_qty: t.min_qty as number,
                    unit_price_usd: centsToUsd(t.unit_price_cents as number | null),
                    currency: t.currency as string,
                })),
            });
        }
    );

    server.registerTool(
        "list_categories",
        {
            title: "List categories",
            description:
                "List the Octopus B2B product categories, with their slugs and HS codes. Use this to find " +
                "the right category_slug before calling search_products, or when the user asks what kinds " +
                "of products Octopus sources.",
            inputSchema: z.object({
                parent_slug: z.string().optional().describe("List only children of this category"),
            }),
        },
        async ({ parent_slug }) => {
            const cfg = TABLES.categories;
            let q = supabase.from(cfg.table).select(cfg.columns).eq("active", true).order("sort");

            if (parent_slug) {
                const { data: parent } = await supabase
                    .from(cfg.table)
                    .select("id")
                    .eq("slug", parent_slug)
                    .maybeSingle();
                if (!parent) return fail(`No category with slug "${parent_slug}".`);
                q = q.eq("parent_id", (parent as { id: string }).id);
            }

            const { data, error } = await q;
            if (error) return fail(error.message);
            return ok({ count: data?.length ?? 0, categories: data ?? [] });
        }
    );

    server.registerTool(
        "list_suppliers",
        {
            title: "List suppliers",
            description:
                "Search Octopus B2B factories and suppliers by keyword, country or category. Returns the " +
                "supplier code, legal name, location, type and whether the factory is verified. " +
                "Contact details are intentionally not available through this tool.",
            inputSchema: z.object({
                query: z
                    .string()
                    .optional()
                    .describe("Keyword matched against legal name, city or main categories"),
                country: z.string().optional().describe("Country, e.g. CN"),
                verified_only: z.boolean().default(true),
                limit: z.number().int().min(1).max(MAX_ROWS).default(10),
            }),
        },
        async ({ query, country, verified_only, limit }) => {
            const cfg = TABLES.suppliers;
            let q = supabase.from(cfg.table).select(cfg.columns).is("archived_at", null).limit(limit);

            if (query) q = q.or(cfg.searchColumns.map((c) => `${c}.ilike.%${query}%`).join(","));
            if (country) q = q.eq("country", country);
            if (verified_only) q = q.eq("verified", true);

            const { data, error } = await q;
            if (error) return fail(error.message);
            return ok({ count: data?.length ?? 0, suppliers: data ?? [] });
        }
    );

    server.registerTool(
        "search_turnkey_projects",
        {
            title: "Search turnkey projects",
            description:
                "Search the Octopus turnkey project catalogue — complete business setups such as gyms, " +
                "laundries, vending operations and robotic cafés. Returns the starting budget in USD, " +
                "lead time, best markets and floor area needed. Use when the user asks about turnkey " +
                "projects, setting up a business, or what a complete setup costs.",
            inputSchema: z.object({
                query: z.string().optional().describe("Keyword matched against title, category or summary"),
                category: z.string().optional().describe("Exact turnkey category"),
                max_budget_usd: z
                    .number()
                    .optional()
                    .describe("Only projects starting at or below this budget"),
                starter_picks_only: z
                    .boolean()
                    .default(false)
                    .describe("Only the recommended starter projects"),
                limit: z.number().int().min(1).max(MAX_ROWS).default(10),
            }),
        },
        async ({ query, category, max_budget_usd, starter_picks_only, limit }) => {
            const cfg = TABLES.turnkeyProjects;
            let q = supabase
                .from(cfg.table)
                .select(cfg.columns)
                .eq("status", "published")
                .order("sort_rank")
                .limit(limit);

            if (query) q = q.or(cfg.searchColumns.map((c) => `${c}.ilike.%${query}%`).join(","));
            if (category) q = q.eq("category", category);
            if (max_budget_usd) q = q.lte("starting_budget_usd", max_budget_usd);
            if (starter_picks_only) q = q.eq("is_starter_pick", true);

            const { data, error } = await q;
            if (error) return fail(error.message);
            return ok({ count: data?.length ?? 0, projects: data ?? [] });
        }
    );
});

/** Shared-secret gate. Claude sends this header from the connector settings. */
function authorize(req: Request): Response | null {
    const expected = process.env.OCTOPUS_MCP_KEY;
    if (!expected) return new Response("Server misconfigured", { status: 500 });
    if (req.headers.get("x-api-key") !== expected)
        return new Response("Unauthorized", { status: 401 });
    return null;
}

async function guarded(req: Request) {
    const denied = authorize(req);
    if (denied) return denied;
    return handler(req);
}

export { guarded as GET, guarded as POST };
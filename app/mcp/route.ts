import crypto from "node:crypto";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { supabase, ok, fail } from "@/lib/mcp/supabase";
import { TABLES, MAX_ROWS, centsToUsd } from "@/lib/mcp/config";
import { resolveSession } from "@/lib/mcp/session";
import { getWorkQueue } from "@/lib/core/work-queue";

type Row = Record<string, unknown>;

function sanitizeMcpSearch(raw: string): string {
    return raw.replace(/[,()*%"'\\:]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

function sanitizeMcpIdentifier(raw: string): string {
    return raw.replace(/[,()*%"'\\]/g, "").trim().slice(0, 160);
}

async function auditBackOfficeTool(userId: string, tool: string, details: Record<string, unknown>) {
    try {
        await supabase.from("audit_log").insert({
            actor_id: userId,
            actor_kind: "staff",
            action: "mcp.tool_call",
            entity: "mcp",
            entity_id: tool,
            details,
        });
    } catch {
        // never fail tool response on audit log write failure
    }
}

async function logMcpCall(req: Request, status: number, durationMs: number, summary: string) {
    try {
        const url = new URL(req.url);
        await supabase.from("integration_logs").insert({
            integration_code: "mcp",
            direction: "in",
            status,
            endpoint: url.pathname,
            duration_ms: Math.max(0, Math.round(durationMs)),
            trace_id: req.headers.get("x-trace-id"),
            summary: summary.slice(0, 500),
        });
    } catch {
        // audit logging must never mask HTTP response
    }
}

/**
 * Octopus B2B — remote MCP server (READ ONLY)
 *
 * Endpoint: https://www.hostoctopus.com/mcp
 * Auth:     shared secret in the x-api-key header
 *
 * Catalogue tools are public-facing data. get_work_queue and
 * get_integrations_health read BACK-OFFICE data and run as the owner via
 * resolveSession() — the shared key therefore unlocks owner-level business
 * data, not just the catalogue. Treat OCTOPUS_MCP_KEY as an owner password.
 *
 * Still no insert, update, delete or RPC call anywhere in this file.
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

            const safeQuery = sanitizeMcpSearch(query);
            if (!safeQuery) return ok({ results: [], note: "No products matched that search." });

            let q = supabase
                .from(cfg.table)
                .select(cfg.listColumns)
                .or(cfg.searchColumns.map((c) => `${c}.ilike.%${safeQuery}%`).join(","))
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
            const safeId = sanitizeMcpIdentifier(identifier);
            if (!safeId) return fail(`No product found with SKU or slug "${identifier}".`);

            const { data: product, error } = await supabase
                .from(cfg.table)
                .select(cfg.columns)
                .or(`sku.eq.${safeId},slug.eq.${safeId}`)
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

            if (query) {
                const safeQuery = sanitizeMcpSearch(query);
                if (!safeQuery) return ok({ count: 0, suppliers: [] });
                q = q.or(cfg.searchColumns.map((c) => `${c}.ilike.%${safeQuery}%`).join(","));
            }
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
                .eq("status", "live")
                .order("sort_rank")
                .limit(limit);

            if (query) {
                const safeQuery = sanitizeMcpSearch(query);
                if (!safeQuery) return ok({ count: 0, projects: [] });
                q = q.or(cfg.searchColumns.map((c) => `${c}.ilike.%${safeQuery}%`).join(","));
            }
            if (category) q = q.eq("category", category);
            if (max_budget_usd) q = q.lte("starting_budget_usd", max_budget_usd);
            if (starter_picks_only) q = q.eq("is_starter_pick", true);

            const { data, error } = await q;
            if (error) return fail(error.message);
            return ok({ count: data?.length ?? 0, projects: data ?? [] });
        }
    );
    server.registerTool(
        "get_work_queue",
        {
            title: "Get the back office work queue",
            description:
                "Everything customers are currently waiting on across Sourcing, Dropshipping, 3PL warehouse " +
                "and Make My Brand — the same list and the same four headline counts shown on the Work queue " +
                "page of the Octopus B2B back office. Use this whenever the user asks what is pending, what " +
                "needs approval, what is late, or what they should work on. Returns, per item: the customer, " +
                "the service, the reference (e.g. RFQ-1009), the item and quantity, a plain-language next " +
                "action, the due date and how long it has been waiting. Counts and ages are as of now.",
            inputSchema: z.object({
                service: z
                    .enum(["sourcing", "dropship", "warehouse", "brand", "wallet"])
                    .optional()
                    .describe("Only items for one service line"),
                owner_only: z
                    .boolean()
                    .optional()
                    .describe("Only items that need the owner's approval"),
                late_only: z.boolean().optional().describe("Only items that are due today or overdue"),
                limit: z.number().int().min(1).max(MAX_ROWS).default(25),
            }),
        },
        async ({ service, owner_only, late_only, limit }) => {
            const session = await resolveSession();
            await auditBackOfficeTool(session.userId, "get_work_queue", { service: service ?? null, owner_only: !!owner_only, late_only: !!late_only, limit });
            const { items, stats } = await getWorkQueue(session, undefined, supabase);

            let rows = items;
            if (service) rows = rows.filter((i) => i.service === service);
            if (owner_only) rows = rows.filter((i) => i.owner);
            if (late_only) rows = rows.filter((i) => i.late);

            // Headline counts are always for the whole queue, never the filtered view —
            // they must match the Today strip on the Work queue page, so use the same stats it renders.
            // ("Waiting for customer" there is quoted RFQs awaiting the buyer, not items labelled "Waiting".)
            const summary = {
                open_items: stats.open,
                need_owner_approval: stats.needOwner,
                waiting_for_customer: stats.waitingCustomer,
                due_today_or_late: stats.dueOrLate,
            };

            return ok({
                summary,
                showing: Math.min(rows.length, limit),
                of: rows.length,
                items: rows.slice(0, limit).map((i) => ({
                    reference: i.ref,
                    customer: i.customer,
                    service: i.service,
                    item: i.item,
                    what_is_needed: i.needed,
                    due: i.due,
                    due_label: i.dueLabel,
                    age: i.age,
                    late: i.late,
                    needs_owner_approval: i.owner,
                })),
            });
        }
    );

    server.registerTool(
        "get_integrations_health",
        {
            title: "Integrations health",
            description:
                "Configuration state of the Octopus B2B integrations (Octopus Dropship, YunExpress, 4PX and " +
                "any others), plus the count of bank transfers waiting to be confirmed. Use when the user asks " +
                "whether an integration is connected, why shipping rates are unavailable, or what is not set up yet.",
            inputSchema: z.object({}),
        },
        async () => {
            const session = await resolveSession();
            await auditBackOfficeTool(session.userId, "get_integrations_health", {});
            const { data, error } = await supabase
                .from("integrations")
                .select("code, name, status, updated_at")
                .order("code");
            if (error) return fail(error.message);

            const { count } = await supabase
                .from("wallet_topups")
                .select("id", { count: "exact", head: true })
                .eq("status", "pending")
                .eq("method", "bank_transfer");

            return ok({
                integrations: data ?? [],
                bank_transfers_to_confirm: count ?? 0,
            });
        }
    );
});

function timingSafeKeyMatch(provided: string | null, expected: string): boolean {
    if (!provided) return false;
    const a = crypto.createHash("sha256").update(provided).digest();
    const b = crypto.createHash("sha256").update(expected).digest();
    return crypto.timingSafeEqual(a, b);
}

/** Shared-secret gate. Claude sends this header from the connector settings. */
function authorize(req: Request): Response | null {
    const expected = process.env.OCTOPUS_MCP_KEY;
    if (!expected) return new Response("Server misconfigured", { status: 500 });
    if (!timingSafeKeyMatch(req.headers.get("x-api-key"), expected))
        return new Response("Unauthorized", { status: 401 });
    return null;
}

async function guarded(req: Request) {
    const t0 = Date.now();
    const denied = authorize(req);
    if (denied) {
        await logMcpCall(req, denied.status, Date.now() - t0, `${req.method} ${denied.status === 500 ? "misconfigured" : "unauthorized"}`);
        return denied;
    }
    const res = await handler(req);
    await logMcpCall(req, res.status, Date.now() - t0, `${req.method} mcp`);
    return res;
}

export { guarded as GET, guarded as POST };
import { createClient } from "@supabase/supabase-js";

/**
 * Supabase client for the MCP endpoint ONLY.
 *
 * Deliberately uses its own env vars rather than the app's NEXT_PUBLIC_*
 * ones, so the connector always reads the database you intended, whatever
 * the surrounding app happens to be pointed at (local dev, preview, etc).
 *
 * Currently pointed at the LIVE octopusb2b project.
 *
 * This uses the service role key, so it BYPASSES row level security. That is
 * why every tool in route.ts selects an explicit column list — the database
 * will not protect you here, the allowlists in config.ts do.
 *
 * Never import this file into a client component.
 */

const url = process.env.MCP_SUPABASE_URL;
const key = process.env.MCP_SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
    throw new Error(
        "MCP_SUPABASE_URL and MCP_SUPABASE_SERVICE_ROLE_KEY must be set for the MCP endpoint."
    );
}

export const supabase = createClient(url, key, { auth: { persistSession: false } });

/** Shape every tool returns to Claude. */
export function ok(data: unknown) {
    return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

export function fail(message: string) {
    return {
        content: [{ type: "text" as const, text: `Error: ${message}` }],
        isError: true,
    };
}
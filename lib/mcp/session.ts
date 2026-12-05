import "server-only";
import { supabase } from "@/lib/mcp/supabase";
import type { Session } from "@/lib/auth";

/**
 * Builds a Session for the MCP endpoint.
 *
 * The app's getSession() reads the caller's identity from the Supabase JWT
 * (supabase.auth.getClaims()). The MCP endpoint has no JWT — it authenticates
 * with a shared secret — so this rebuilds the same Session from the database
 * for a known user id, using the same tables getSession() uses:
 * profiles, user_roles, role_permissions, org_members.
 *
 * PHASE 1: the user id is fixed to MCP_OWNER_USER_ID (Ashif). Every connector
 * call therefore runs as the owner.
 *
 * PHASE 2 (OAuth): replace resolveSession() so the user id comes from the
 * verified bearer token. Nothing else in the MCP tools changes — they already
 * take whatever Session this returns, and getWorkQueue() applies that
 * session's roles, permissions and division scope exactly as the portal does.
 */

export async function sessionForUser(userId: string): Promise<Session> {
    const [{ data: profile }, { data: roles }, { data: member }] = await Promise.all([
        supabase
            .from("profiles")
            .select("full_name, phone, country, totp_required")
            .eq("id", userId)
            .maybeSingle(),
        supabase.from("user_roles").select("role_code").eq("user_id", userId),
        supabase
            .from("org_members")
            .select("organizations(id, name, country, city, kyc_status)")
            .eq("user_id", userId)
            .limit(1)
            .maybeSingle(),
    ]);

    const roleCodes = (roles ?? []).map((r) => r.role_code as string);

    const { data: perms } = roleCodes.length
        ? await supabase.from("role_permissions").select("area, action").in("role_code", roleCodes)
        : { data: [] as { area: string; action: string }[] };

    const org = (member as unknown as { organizations?: Session["org"] } | null)?.organizations ?? null;

    return {
        userId,
        email: null,
        profile: (profile as unknown as Session["profile"]) ?? null,
        roles: roleCodes,
        permissions: new Set((perms ?? []).map((p) => `${p.area}:${p.action}`)),
        org,
        isStaff: roleCodes.length > 0,
        isAdmin: roleCodes.includes("admin"),
        aal: null,
        mcpAuth: true,
    };
}

/**
 * Phase 1: always the owner — no request needed, the id comes from the environment.
 *
 * Phase 2 (OAuth): the bearer token lives on the request, which mcp-handler does
 * not pass to tool handlers. Capture it in the `guarded()` wrapper in route.ts
 * (AsyncLocalStorage, or mcp-handler v2 per-request context) and read it here.
 */
export async function resolveSession(): Promise<Session> {
    const ownerId = process.env.MCP_OWNER_USER_ID;
    if (!ownerId) throw new Error("MCP_OWNER_USER_ID must be set for the work queue tools.");

    const session = await sessionForUser(ownerId);

    // Fail closed. getWorkQueue is handed the service-role client, which bypasses
    // RLS, so the only thing scoping the results is getWorkQueue's own filtering.
    // That is acceptable while the session is the owner, who may see everything.
    // It is NOT acceptable for a staff session: a filtering bug would leak across
    // orgs and divisions with nothing behind it. When OAuth lands, pass a per-user
    // client so RLS applies, then relax this guard — not before.
    if (!session.isAdmin) {
        throw new Error(
            "The MCP connector only runs as the owner while it uses the service-role client. " +
            "Before serving a non-admin session, pass getWorkQueue a per-user client so RLS applies."
        );
    }

    return session;
}

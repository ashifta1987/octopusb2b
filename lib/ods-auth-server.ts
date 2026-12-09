import 'server-only';
import type { User } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/server';
import { emailIsStaff, isStaffUser } from '@/lib/staff/server';
import { identityFrom } from '@/lib/ods-auth';

/** Staff (role or staff e-mail domain) never get a customer profile or company (SPEC §17.3) — same rule as /onboarding refuseStaff. */
export async function refuseStaff(userId: string, email: string | null | undefined): Promise<boolean> {
  try {
    return (await isStaffUser(userId)) || (!!email && (await emailIsStaff(email)));
  } catch {
    return false; // the STAFF_CANNOT_BE_CUSTOMER trigger still blocks it in the database
  }
}

/**
 * Give a signed-in customer an account, so that signing in is all it takes.
 *
 * Every customer table is scoped to an organisation in its RLS policy
 * (`org_id in (select my_org_ids())`), so somebody with no membership sees
 * empty screens whatever the pages do. Rather than weaken those policies,
 * everyone gets an organisation of their own, named after them, and the
 * registered company name, country and role are collected later — before the
 * first order, where they are actually needed for the invoice and customs.
 *
 * complete_onboarding() is the same RPC /welcome/setup uses: profile, company,
 * owner membership and wallet in one transaction. Only the name is sent;
 * country, phone and business type are left null for the person to fill in.
 *
 * Never call this for staff. Creating an organisation fires a trigger that
 * seeds company_services, and division_write_guard() rejects that write for a
 * staff user outside the division — customers pass it untouched, because the
 * guard returns early when the caller is not staff. The callers here already
 * refuse staff before reaching this point; the check is repeated anyway.
 *
 * Returns true when the person has an account afterwards. Never throws: a
 * failure must not block a sign-in.
 */
export async function ensureOwnCompany(
  sb: { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ error: { message?: string } | null }> },
  user: Pick<User, 'id' | 'email' | 'user_metadata' | 'app_metadata'>,
): Promise<boolean> {
  if (await refuseStaff(user.id, user.email)) return false;
  try {
    const { error } = await sb.rpc('complete_onboarding', {
      p_full_name: identityFrom(user).name,
      // organizations.name — their own name until they give it a company name
      p_company: identityFrom(user).name,
      p_country: null,
      p_phone: null,
      p_business_type: null,
      p_city: null,
    });
    if (error) {
      console.warn('[auth] could not open an account:', error.message);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * A person who JOINED a company through a team invite has an org_members row but may have no profiles row yet
 * (complete_onboarding() makes both, but must not run for them: it would rename the inviting company). Creates ONLY the
 * missing profile for this signed-in user (name / e-mail / photo from Google), never overwrites an existing one.
 * Service role, because profiles has no insert policy (complete_onboarding is SECURITY DEFINER for the same reason).
 */
export async function ensureOwnProfile(user: Pick<User, 'id' | 'email' | 'user_metadata' | 'app_metadata'>): Promise<boolean> {
  const id = identityFrom(user);
  try {
    const { error } = await createAdminClient()
      .from('profiles')
      .upsert({ id: user.id, full_name: id.name, email: user.email ?? null, avatar_url: id.avatarUrl }, { onConflict: 'id', ignoreDuplicates: true });
    return !error;
  } catch {
    return false;
  }
}

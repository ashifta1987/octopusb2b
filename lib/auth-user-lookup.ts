import 'server-only';
import type { User } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/server';
import { normalizeEmail } from '@/lib/customer-auth-gaps';

export type AdminAuthClient = ReturnType<typeof createAdminClient>;

const LIST_USERS_PER_PAGE = 1000;

/**
 * Looks up a user in `auth.users` by normalized email (`trim().toLowerCase()`).
 * Checks `public.profiles` first for a fast O(1) hit, then falls back to `auth.admin.listUsers`
 * (paging monotonically until exhausted — works even for Google-first / unconfirmed users with no profile row).
 */
export async function findAuthUserByEmail(
  rawEmail: string,
  admin: AdminAuthClient = createAdminClient(),
): Promise<User | null> {
  const target = normalizeEmail(rawEmail);
  if (!target || !target.includes('@')) return null;

  try {
    const { data: prof } = await admin.from('profiles').select('id').ilike('email', target).limit(1).maybeSingle();
    if (prof?.id) {
      const { data: byId, error: byIdErr } = await admin.auth.admin.getUserById(prof.id as string);
      if (!byIdErr && byId?.user && normalizeEmail(byId.user.email ?? '') === target) {
        return byId.user;
      }
    }
  } catch {
    // Fall through to full paginated auth.users scan
  }

  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: LIST_USERS_PER_PAGE });
    if (error || !data?.users?.length) break;
    const match = data.users.find((u) => normalizeEmail(u.email ?? '') === target);
    if (match) return match;
    if (data.users.length < LIST_USERS_PER_PAGE) break;
  }
  return null;
}

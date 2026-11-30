import 'server-only';
import { createClient } from '@/lib/supabase/server';

type SbClient = Awaited<ReturnType<typeof createClient>>;

/** Pure check on payment_provider_settings rows for card support. */
export function hasEnabledCardProvider(rows: readonly { enabled?: boolean | null; methods?: unknown }[] | null | undefined): boolean {
  if (!rows?.length) return false;
  return rows.some((row) => row.enabled !== false && Array.isArray(row.methods) && row.methods.includes('card'));
}

/**
 * True iff at least one enabled payment_provider_settings row supports 'card'.
 * Matches join_pool() in migration 274; fails closed (false) if unauthenticated or unreadable.
 */
export async function isPoolCardEnabled(client?: SbClient): Promise<boolean> {
  try {
    const sb = client ?? (await createClient());
    const { data, error } = await sb.from('payment_provider_settings').select('enabled, methods').eq('enabled', true);
    if (error || !data) return false;
    return hasEnabledCardProvider(data);
  } catch {
    return false;
  }
}

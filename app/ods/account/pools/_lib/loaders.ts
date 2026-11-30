import 'server-only';
import { requireAccount } from '../../_lib/loaders';
import { createClient } from '@/lib/supabase/server';
import { UUID_RE } from '../../orders/_lib/commerce-format';
import { toPledgeVM, type PledgeVM, type RawPledgeRow } from './pool-logic';

const PLEDGE_SELECT = [
  'id, pool_id, org_id, qty, status, deposit_minor, balance_minor, currency, pay_source',
  'joined_at, paid_at, confirmed_at, withdrawn_at, defaulted_at, variant, max_unit_price_minor, rollover_next, address_id, order_id',
  'pools!pool_pledges_pool_id_fkey(code, status, deadline_at, target_qty, filled_qty, pool_price_minor, final_price_minor, balance_due_at, product_id, products!pools_product_id_fkey(title, slug, unit))',
  'addresses!pool_pledges_address_id_fkey(label, line1, city, postal_code, country)',
  'orders!pool_pledges_order_id_fkey(code, total_cents, paid_cents, status)',
].join(', ');

/**
 * Reads the signed-in company's group-buy pledges directly from `pool_pledges` under RLS (`pledges_own`)
 * plus an explicit `org_id` filter so missing/new columns (`variant`, `max_unit_price_minor`, `rollover_next`,
 * and `addresses`) are loaded without rebuilding `pool_pledge_mine_view`.
 */
export async function loadMyPledges(orgId?: string): Promise<{ rows: PledgeVM[]; error: string | null }> {
  const resolvedOrg = orgId ?? (await requireAccount('/account/pools')).org?.id;
  if (!resolvedOrg) return { rows: [], error: 'Complete your company profile first.' };
  const sb = await createClient();
  const { data, error } = await sb
    .from('pool_pledges')
    .select(PLEDGE_SELECT)
    .eq('org_id', resolvedOrg)
    .order('joined_at', { ascending: false })
    .limit(500);
  if (error) return { rows: [], error: error.message };
  return { rows: ((data ?? []) as unknown as RawPledgeRow[]).map(toPledgeVM), error: null };
}

/**
 * Detail loader for `/account/pools/[id]`. Enforces ownership server-side via RLS (`pledges_own`) AND an explicit
 * `org_id` check; returns `null` (caller triggers 404 `notFound()`) for missing IDs or another company's pledge.
 */
export async function loadMyPledgeDetail(id: string, orgId?: string): Promise<PledgeVM | null> {
  if (!UUID_RE.test(id)) return null;
  const resolvedOrg = orgId ?? (await requireAccount(`/account/pools/${encodeURIComponent(id)}`)).org?.id;
  if (!resolvedOrg) return null;
  const sb = await createClient();
  const { data, error } = await sb
    .from('pool_pledges')
    .select(PLEDGE_SELECT)
    .eq('id', id)
    .eq('org_id', resolvedOrg)
    .maybeSingle();
  if (error || !data) return null;
  if ((data as { org_id?: string }).org_id !== resolvedOrg) return null;
  return toPledgeVM(data as unknown as RawPledgeRow);
}

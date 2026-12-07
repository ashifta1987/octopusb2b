'use server';

import { revalidatePath } from 'next/cache';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import { dollarsToCents, poolError } from '@/lib/core/private-pools';

/**
 * 298 · Private stock pools, staff actions (/office/dropship/private-pools). Every step is an RPC with its own checks
 * (pp_staff_guard: Dropshipping staff who can edit); these only validate the shape and turn errors into plain words.
 */
export type PoolActionResult = { ok: boolean; message?: string; error?: string; data?: unknown };

const LIST = '/office/dropship/private-pools';
const isUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);
const refresh = (id: string) => {
  revalidatePath(LIST);
  revalidatePath(`${LIST}/${id}`);
  revalidatePath('/office/my-work');
};

export async function quotePrivatePoolAction(fd: FormData): Promise<PoolActionResult> {
  await requireDropshipV2Staff(true, LIST);
  const id = String(fd.get('pool_id') ?? '').trim();
  const unit = dollarsToCents(String(fd.get('unit_cost') ?? ''));
  const qtyRaw = String(fd.get('qty') ?? '').trim();
  const daysRaw = String(fd.get('free_days') ?? '').trim();
  const terms = String(fd.get('storage_terms') ?? '').trim();
  const abandonment = String(fd.get('abandonment') ?? '').trim();
  const note = String(fd.get('note') ?? '').trim();
  if (!isUuid(id)) return { ok: false, error: 'Missing request.' };
  if (unit == null) return { ok: false, error: 'Enter the unit cost at this volume in US$, e.g. 4.20.' };
  if (!/^\d+$/.test(qtyRaw) || Number(qtyRaw) < 1) return { ok: false, error: 'Enter the quantity (1 or more).' };
  if (!/^\d+$/.test(daysRaw)) return { ok: false, error: 'Enter the free storage period in days (0 or more).' };
  if (abandonment.length < 10) return { ok: false, error: 'Write the abandonment clause (what happens to stock that is left unsold).' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('pp_quote', {
    p_pool: id,
    p_unit_cost_cents: unit,
    p_qty: Number(qtyRaw),
    p_free_days: Number(daysRaw),
    p_storage_terms: terms || null,
    p_abandonment: abandonment,
    p_note: note || null,
  });
  if (error) return { ok: false, error: poolError(error.message) };
  refresh(id);
  const d = data as { status?: string; approval?: { status?: string } };
  return {
    ok: true,
    data: d,
    message: d.status === 'quoted'
      ? 'Quote sent. The merchant has been told it is ready.'
      : 'Quote saved. It is above the approval limit, so it waits for the owner or manager before the merchant sees it.',
  };
}

export async function attachPoolVariantAction(poolId: string, variantId: string): Promise<PoolActionResult> {
  await requireDropshipV2Staff(true, LIST);
  if (!isUuid(poolId)) return { ok: false, error: 'Missing request.' };
  if (!isUuid(variantId)) return { ok: false, error: 'Choose the private product variant.' };
  const sb = await createClient();
  const { error } = await sb.rpc('pp_attach_variant', { p_pool: poolId, p_variant: variantId });
  if (error) return { ok: false, error: poolError(error.message) };
  refresh(poolId);
  return { ok: true, message: 'Private product linked. Only this merchant’s units will be sold on it.' };
}

const NEXT_STATUS = new Set(['in_production', 'closing', 'closed']);
export async function setPoolStatusAction(poolId: string, status: string): Promise<PoolActionResult> {
  await requireDropshipV2Staff(true, LIST);
  if (!isUuid(poolId)) return { ok: false, error: 'Missing request.' };
  if (!NEXT_STATUS.has(status)) return { ok: false, error: 'Choose a status.' };
  const sb = await createClient();
  const { error } = await sb.rpc('pp_set_status', { p_pool: poolId, p_status: status });
  if (error) return { ok: false, error: poolError(error.message) };
  refresh(poolId);
  return { ok: true, message: status === 'in_production' ? 'Marked In production.' : status === 'closing' ? 'Marked Closing.' : 'Closed.' };
}

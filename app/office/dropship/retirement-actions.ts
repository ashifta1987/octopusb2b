'use server';
// Product retirement: pause / resume, guarded archive (per product report), unarchive (→ draft + checklist), guarded
// delete. The database decides every rule (migration 295); these are thin wrappers. Nothing here touches stock.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireDropshipStaff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';

export type RetirementStatus = {
  id: string; model_no: string | null; title: string; status: 'draft' | 'active' | 'paused' | 'archived'; archive_reason: string | null;
  reserved: number; on_hand: number; open_orders: number; unplaced: number;
  bins: { warehouse: string; bin: string; qty: number }[];
  inbound: { id: string; code: string; status: string }[];
  blocked_lots: string[];
  delete_blockers: string[];
  runbook: { step: string; done: boolean }[];
};
export type ArchiveResult = { id: string; model_no: string | null; result: 'archived' | 'skipped' | 'already_archived'; reason?: string };

const ids = z.array(z.string().uuid()).min(1).max(200);
const clean = (m: string) => m.replace(/^[A-Z_]+:\s*/, '');
const refresh = (id?: string) => {
  revalidatePath('/office/dropship');
  if (id) revalidatePath(`/office/dropship/${id}`);
  revalidatePath('/account/dropship/catalogue');
};

export async function retirementStatusAction(productIds: string[]): Promise<{ ok: true; rows: RetirementStatus[] } | { ok: false; error: string }> {
  await requireDropshipStaff(false);
  const p = ids.safeParse(productIds);
  if (!p.success) return { ok: false, error: 'Choose at least one product.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('ds_retirement_status', { p_ids: p.data });
  if (error) return { ok: false, error: clean(error.message) };
  return { ok: true, rows: (data ?? []) as RetirementStatus[] };
}

export async function archiveProductsAction(productIds: string[], reason: string, cancelNotices: { id: string }[] = []): Promise<{ ok: true; results: ArchiveResult[]; notices: string[] } | { ok: false; error: string }> {
  await requireDropshipStaff(true);
  const p = ids.safeParse(productIds);
  if (!p.success) return { ok: false, error: 'Choose at least one product.' };
  const sb = await createClient();
  const notices: string[] = [];
  // offered in the same flow: cancel the open inbound notices for these products (each with the reason)
  for (const n of cancelNotices) {
    const { error } = await sb.rpc('wh_cancel_asn', { p_id: n.id, p_reason: `Product archived: ${reason.trim() || 'no longer stocked'}` });
    notices.push(error ? `Notice not cancelled: ${clean(error.message)}` : 'Inbound notice cancelled.');
  }
  const { data, error } = await sb.rpc('ds_archive_products', { p_ids: p.data, p_reason: reason.trim() || null });
  if (error) return { ok: false, error: clean(error.message) };
  refresh();
  return { ok: true, results: (data ?? []) as ArchiveResult[], notices };
}

export async function setProductPausedAction(productId: string, paused: boolean): Promise<{ ok: true; status: string } | { ok: false; error: string }> {
  await requireDropshipStaff(true);
  if (!z.string().uuid().safeParse(productId).success) return { ok: false, error: 'Unknown product.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('ds_set_product_paused', { p_id: productId, p_paused: paused });
  if (error) return { ok: false, error: clean(error.message) };
  refresh(productId);
  return { ok: true, status: (data as { status: string }).status };
}

export async function unarchiveProductAction(productId: string): Promise<{ ok: true; blockers: string[] } | { ok: false; error: string }> {
  await requireDropshipStaff(true);
  if (!z.string().uuid().safeParse(productId).success) return { ok: false, error: 'Unknown product.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('ds_unarchive_product', { p_id: productId });
  if (error) return { ok: false, error: clean(error.message) };
  refresh(productId);
  return { ok: true, blockers: ((data as { checklist?: { blockers?: string[] } }).checklist?.blockers ?? []) };
}

export async function deleteProductAction(productId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireDropshipStaff(true);
  if (!z.string().uuid().safeParse(productId).success) return { ok: false, error: 'Unknown product.' };
  const sb = await createClient();
  const { error } = await sb.from('dropship_products').delete().eq('id', productId);
  if (error) return { ok: false, error: clean(error.message) };
  refresh();
  return { ok: true };
}

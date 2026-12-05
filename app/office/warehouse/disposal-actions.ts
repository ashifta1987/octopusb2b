'use server';
// Stock disposal (Warehouse OS): return to supplier (RMA + outbound shipment record) or write off (reason + a second
// approver). Each is an adjust_out movement in the ledger (migration 295). Never changes catalogue state.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { createClient } from '@/lib/supabase/server';
import { cleanDbError } from '@/lib/warehouse-inbound';

const PATH = '/office/warehouse/disposals';
export type DisposalResult = { ok: boolean; message?: string; error?: string };

export async function binsForItemAction(itemId: string, warehouse: string): Promise<{ id: string; code: string; qty: number }[]> {
  await requireWarehouseStaff(PATH);
  if (!z.string().uuid().safeParse(itemId).success) return [];
  const sb = await createClient();
  const { data } = await sb.from('wh_bin_stock').select('bin_id, qty, wh_bins(code)').eq('item_id', itemId).eq('warehouse_code', warehouse);
  const m = new Map<string, { id: string; code: string; qty: number }>();
  for (const r of (data ?? []) as unknown as { bin_id: string; qty: number; wh_bins: { code: string } | null }[]) {
    const cur = m.get(r.bin_id) ?? { id: r.bin_id, code: r.wh_bins?.code ?? '?', qty: 0 };
    cur.qty += Number(r.qty);
    m.set(r.bin_id, cur);
  }
  return [...m.values()].sort((a, b) => a.code.localeCompare(b.code));
}

export async function raiseDisposalAction(f: {
  kind: 'returned_to_supplier' | 'written_off'; warehouse: string; itemId: string; qty: number; reasonCode: string | null;
  supplierRef: string; note: string; binId: string | null; carrier: string; tracking: string;
}): Promise<DisposalResult> {
  await requireWarehouseStaff(PATH);
  if (!z.string().uuid().safeParse(f.itemId).success) return { ok: false, error: 'Choose the product.' };
  if (!Number.isInteger(f.qty) || f.qty <= 0) return { ok: false, error: 'Enter how many units (above 0).' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_raise_disposal', {
    p_kind: f.kind, p_warehouse: f.warehouse, p_item: f.itemId, p_qty: f.qty, p_reason_code: f.reasonCode,
    p_supplier_ref: f.supplierRef.trim() || null, p_note: f.note.trim() || null, p_bin: f.binId, p_carrier: f.carrier.trim() || null,
    p_tracking: f.tracking.trim() || null,
  });
  if (error) return { ok: false, error: cleanDbError(error.message) };
  revalidatePath(PATH);
  const d = data as { code: string; status: string };
  return {
    ok: true,
    message: d.status === 'done'
      ? `${d.code}: ${f.qty} unit(s) returned to the supplier — on hand reduced through the ledger. The product's catalogue state is unchanged.`
      : `${d.code}: write-off raised. A different supervisor must approve it; nothing changes on hand until then.`,
  };
}

export async function decideDisposalAction(id: string, approve: boolean): Promise<DisposalResult> {
  await requireWarehouseStaff(PATH);
  if (!z.string().uuid().safeParse(id).success) return { ok: false, error: 'Unknown write-off.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_decide_disposal', { p_id: id, p_approve: approve });
  if (error) return { ok: false, error: cleanDbError(error.message) };
  revalidatePath(PATH);
  const d = data as { code: string; status: string };
  return { ok: true, message: d.status === 'done' ? `${d.code} approved — written off through the ledger.` : `${d.code} rejected — nothing changed.` };
}

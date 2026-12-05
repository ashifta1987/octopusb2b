'use server';

import { revalidatePath } from 'next/cache';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { createClient } from '@/lib/supabase/server';
import { cleanDbError } from '@/lib/warehouse-inbound';

/** Warehouse OS · W2a staff actions (dock, receiving, counts, serials). The wh_* functions check roles and steps. */
export type InResult = { ok: boolean; message?: string; error?: string; data?: unknown };
const fail = (m: string): InResult => ({ ok: false, error: cleanDbError(m) });
const done = (paths: string[], message: string, data?: unknown): InResult => {
  for (const p of paths) revalidatePath(p);
  return { ok: true, message, data };
};
const DOCK = '/office/warehouse/dock';
const COUNTS = '/office/warehouse/counts';
const INBOUND = '/office/warehouse/inbound';

export async function bookSlotAction(f: {
  warehouse: string; dock: string; date: string; start: string; end: string; asnId: string | null; note: string;
}): Promise<InResult> {
  await requireWarehouseStaff(DOCK);
  if (!f.warehouse || !f.dock.trim() || !f.date || !f.start || !f.end) return { ok: false, error: 'Fill in the warehouse, dock, date and times.' };
  const sb = await createClient();
  const { error } = await sb.rpc('wh_book_slot', {
    p_warehouse: f.warehouse, p_dock: f.dock.trim(), p_date: f.date, p_start: f.start, p_end: f.end, p_asn: f.asnId || null, p_note: f.note.trim() || null,
  });
  if (error) return fail(error.message);
  return done([DOCK, INBOUND], 'Slot booked.');
}

export async function slotStepAction(slotId: string, to: 'arrived' | 'unloading' | 'done'): Promise<InResult> {
  await requireWarehouseStaff(DOCK);
  const sb = await createClient();
  const { error } = to === 'arrived' ? await sb.rpc('wh_check_in', { p_slot: slotId }) : await sb.rpc('wh_slot_advance', { p_slot: slotId, p_to: to });
  if (error) return fail(error.message);
  return done([DOCK, INBOUND], to === 'arrived' ? 'Checked in.' : to === 'unloading' ? 'Unloading started.' : 'Slot finished.');
}

export async function slotLinkAsnAction(slotId: string, asnId: string): Promise<InResult> {
  await requireWarehouseStaff(DOCK);
  if (!asnId) return { ok: false, error: 'Choose a stock notice.' };
  const sb = await createClient();
  const { error } = await sb.rpc('wh_slot_set_asn', { p_slot: slotId, p_asn: asnId });
  if (error) return fail(error.message);
  return done([DOCK, INBOUND], 'Stock notice linked.');
}

export async function cancelSlotAction(slotId: string, reason: string): Promise<InResult> {
  await requireWarehouseStaff(DOCK);
  if (!reason.trim()) return { ok: false, error: 'Enter why the slot is cancelled.' };
  const sb = await createClient();
  const { error } = await sb.rpc('wh_cancel_slot', { p_slot: slotId, p_reason: reason.trim() });
  if (error) return fail(error.message);
  return done([DOCK, INBOUND], 'Slot cancelled.');
}

export async function countLineAction(asnCode: string, lineId: string, good: number, damaged: number, note: string): Promise<InResult> {
  await requireWarehouseStaff(`/office/warehouse/receive/${asnCode}`);
  if (!Number.isInteger(good) || !Number.isInteger(damaged) || good < 0 || damaged < 0) return { ok: false, error: 'Enter whole numbers, 0 or more.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_count_line', { p_line: lineId, p_good: good, p_damaged: damaged, p_note: note.trim() || null });
  if (error) return fail(error.message);
  const d = data as { result: 'accepted' | 'recount' | 'blocked'; lot: string | null };
  const message = d.result === 'accepted' ? `Accepted. Lot ${d.lot} is on hand.`
    : d.result === 'recount' ? 'The count differs from the notice. A different person must recount this line.'
    : `Still different after the recount. Lot ${d.lot} is blocked until a supervisor approves.`;
  return done([`/office/warehouse/receive/${asnCode}`, `/office/warehouse/inbound/${asnCode}/count`, COUNTS, INBOUND, DOCK], message, d);
}

export async function approveLotAction(lotId: string, qty: number, reason: string): Promise<InResult> {
  await requireWarehouseStaff(COUNTS);
  if (!Number.isInteger(qty) || qty < 0) return { ok: false, error: 'Enter the approved quantity (0 or more).' };
  if (!reason.trim()) return { ok: false, error: 'Enter why this quantity is approved.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_approve_lot', { p_lot: lotId, p_qty: qty, p_reason: reason.trim() });
  if (error) return fail(error.message);
  const d = data as { lot: string; qty: number };
  return done([COUNTS, INBOUND, DOCK], `Lot ${d.lot} released with ${d.qty} unit(s).`);
}

export async function addSerialsAction(lotId: string, raw: string): Promise<InResult> {
  await requireWarehouseStaff(COUNTS);
  const serials = raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!serials.length) return { ok: false, error: 'Scan or type at least one serial.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_add_serials', { p_lot: lotId, p_serials: serials });
  if (error) return fail(error.message);
  return done([COUNTS], `${Number(data)} serial(s) recorded.`);
}

export async function cancelAsnStaffAction(asnId: string, reason: string): Promise<InResult> {
  await requireWarehouseStaff(INBOUND);
  if (!reason.trim()) return { ok: false, error: 'Enter why the notice is cancelled.' };
  const sb = await createClient();
  const { error } = await sb.rpc('wh_cancel_asn', { p_id: asnId, p_reason: reason.trim() });
  if (error) return fail(error.message);
  return done([INBOUND, DOCK], 'Stock notice cancelled.');
}

/** Stock flow · Receive stock form: product search (Octopus stock = Fast ship dropship variants; a client = its SKUs). */
export type StockItemHit = {
  item_id: string; sku_id: string | null; model_no: string; title: string | null; options: Record<string, string> | null;
  product_status?: string; barcode?: string | null;
};
export async function searchStockItemsAction(
  orgId: string | null, q: string, ownerId: string | null = null,
): Promise<{ ok: boolean; hits: StockItemHit[]; error?: string }> {
  await requireWarehouseStaff(`${INBOUND}/new`);
  if (q.trim().length < 2) return { ok: true, hits: [] };
  const sb = await createClient();
  // 298: a merchant's private stock is searched by its stock owner (only that merchant's private products)
  const { data, error } = ownerId
    ? await sb.rpc('wh_stock_item_search_owner', { p_owner: ownerId, p_q: q.trim() })
    : await sb.rpc('wh_stock_item_search', { p_org: orgId, p_q: q.trim() });
  if (error) return { ok: false, hits: [], error: cleanDbError(error.message) };
  return { ok: true, hits: (data ?? []) as StockItemHit[] };
}

/**
 * Stock flow · staff stock notice. Creates the notice as "coming in" (submitted) and writes NO stock: quantity is
 * created only when the delivery is counted in.
 */
export async function createStockNoticeAction(f: {
  warehouse: string; orgId: string | null; ownerId?: string | null; supplierRef: string; expectedDate: string;
  lines: { itemId: string; skuId: string | null; qty: number; cartons: number }[];
}): Promise<InResult> {
  await requireWarehouseStaff(`${INBOUND}/new`);
  if (!f.warehouse) return { ok: false, error: 'Choose the warehouse.' };
  if (!f.expectedDate) return { ok: false, error: 'Choose the expected arrival date.' };
  if (!f.lines.length) return { ok: false, error: 'Add at least one product.' };
  if (f.lines.some((l) => !Number.isInteger(l.qty) || l.qty <= 0)) return { ok: false, error: 'Every line needs a quantity above 0.' };
  if (f.lines.some((l) => !Number.isInteger(l.cartons) || l.cartons < 0)) return { ok: false, error: 'Cartons must be a whole number (0 or more).' };
  if (f.lines.reduce((s, l) => s + l.cartons, 0) === 0) return { ok: false, error: 'Enter how many cartons are coming on at least one line.' };
  if (f.orgId && f.ownerId) return { ok: false, error: 'Choose one stock owner.' };
  const sb = await createClient();
  const { data, error } = f.ownerId
    // 298: a merchant's private stock — the notice records the merchant as the stock owner; lines are their private items
    ? await sb.rpc('wh_staff_create_owner_asn', {
      p_warehouse: f.warehouse,
      p_owner: f.ownerId,
      p_supplier_ref: f.supplierRef.trim() || null,
      p_expected_date: f.expectedDate,
      p_lines: f.lines.map((l) => ({ item_id: l.itemId, qty: l.qty, cartons: l.cartons })),
    })
    : await sb.rpc('wh_staff_create_asn', {
      p_warehouse: f.warehouse,
      p_org: f.orgId,
      p_supplier_ref: f.supplierRef.trim() || null,
      p_expected_date: f.expectedDate,
      p_lines: f.lines.map((l) => (f.orgId ? { sku_id: l.skuId, qty: l.qty, cartons: l.cartons } : { item_id: l.itemId, qty: l.qty, cartons: l.cartons })),
    });
  if (error) return fail(error.message);
  const d = data as { id: string; code: string };
  return done([INBOUND, DOCK], `Stock notice ${d.code} created. Nothing is on hand until it is counted in.`, d);
}

'use server';
// Three cost centres (migration 305): record what has no automatic source — Octopus's own stock purchases (public pool) and
// centre costs (warehouse labour, materials, space; carrier bills). Finance staff only; the database re-checks finance:create.
import { revalidatePath } from 'next/cache';
import { requireStaff } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

type Result = { ok: true; message: string } | { ok: false; message: string };
const clean = (m: string) => m.replace(/^[A-Z_]+:\s*/, '');
const PATHS = ['/admin/finance/cost-centres', '/office/accounts/cost-centres'];

export async function recordStockPurchaseAction(input: {
  itemId: string; qty: number; unitCostCents: number; note?: string; warehouse: string;
}): Promise<Result> {
  await requireStaff('finance', 'create', '/admin/finance/cost-centres');
  if (!input.itemId) return { ok: false, message: 'Choose the item.' };
  if (!input.warehouse) return { ok: false, message: 'Choose the warehouse the goods arrived at.' };
  if (!Number.isInteger(input.qty) || input.qty <= 0) return { ok: false, message: 'Enter the quantity bought (a whole number).' };
  if (!Number.isInteger(input.unitCostCents) || input.unitCostCents < 0) return { ok: false, message: 'Enter the unit cost in cents.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('ds_record_stock_purchase', {
    p_item: input.itemId, p_qty: input.qty, p_unit_cost_cents: input.unitCostCents, p_note: input.note?.trim() || null,
    p_warehouse: input.warehouse,
  });
  if (error) return { ok: false, message: clean(error.message) };
  PATHS.forEach((p) => revalidatePath(p));
  // 3PL stock levels move too, so the warehouse screens must not serve a cached count.
  ['/office/warehouse', '/office/warehouse/inventory', '/office/warehouse/putaway', '/admin/warehouse'].forEach((p) => revalidatePath(p));
  const d = data as {
    total_cents: number; avg_unit_cost_cents: number; on_hand_qty: number | null;
    warehouse_id: string; lot_code: string | null;
  };
  const onHand = d.on_hand_qty == null ? '' : ` ${d.on_hand_qty} on hand at ${d.warehouse_id}.`;
  // The lot is what the putaway board offers, so name it: it is the next thing a person has to act on.
  const lot = d.lot_code ? ` ${d.lot_code} is waiting to be put away.` : '';
  return {
    ok: true,
    message: `Recorded US$${(d.total_cents / 100).toFixed(2)}.${onHand} Average cost now US$${(d.avg_unit_cost_cents / 100).toFixed(2)} a unit.${lot}`,
  };
}

export async function recordCostAction(input: { account: string; amountCents: number; memo: string; paidFrom: 'bank' | 'payable' }): Promise<Result> {
  await requireStaff('finance', 'create', '/admin/finance/cost-centres');
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return { ok: false, message: 'Enter the amount in cents.' };
  if (!input.memo.trim()) return { ok: false, message: 'Say what the cost is.' };
  const sb = await createClient();
  const { error } = await sb.rpc('cc_record_cost', {
    p_account: input.account, p_amount_cents: input.amountCents, p_memo: input.memo.trim(), p_paid_from: input.paidFrom,
  });
  if (error) return { ok: false, message: clean(error.message) };
  PATHS.forEach((p) => revalidatePath(p));
  return { ok: true, message: `Recorded US$${(input.amountCents / 100).toFixed(2)}.` };
}

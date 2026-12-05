'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { mapDbError } from '@/lib/format';
import type { ActionResult } from '@/components/account/data';
import { dueNow } from '@/components/account/order-utils';

const Id = z.string().uuid();

export async function payFromWallet(orderId: string): Promise<ActionResult> {
  if (!Id.safeParse(orderId).success) return { ok: false, error: 'Invalid order.' };
  const sb = await createClient();
  const { data: o } = await sb
    .from('orders')
    .select('id, code, status, total_cents, deposit_cents, paid_cents, incoterm, payment_option, balance_due_at')
    .eq('id', orderId)
    .maybeSingle();
  if (!o) return { ok: false, error: 'Order not found.' };
  const due = dueNow({
    status: o.status,
    total_cents: Number(o.total_cents),
    deposit_cents: Number(o.deposit_cents),
    paid_cents: Number(o.paid_cents),
    incoterm: (o.incoterm as string | null) ?? null,
    payment_option: (o.payment_option as string | null) ?? null,
    balance_due_at: (o.balance_due_at as string | null) ?? null,
  });
  if (!due) return { ok: false, error: 'Nothing is due on this order right now.' };
  const { data: holdRows } = await sb
    .from('escrow_holds')
    .select('amount_cents, released_cents, refunded_cents, status')
    .eq('order_id', orderId)
    .in('status', ['held', 'partially_released', 'disputed']);
  const activeHeld = (holdRows ?? []).reduce(
    (sum, h) => sum + Math.max(0, Number(h.amount_cents) - Number(h.released_cents) - Number(h.refunded_cents)),
    0,
  );
  const amountDue = Math.max(0, due.amount - activeHeld);
  if (amountDue <= 0) return { ok: false, error: 'This payment is already covered by Payment protection.' };
  const { error } = await sb.rpc('record_payment', {
    p_order: orderId,
    p_amount: amountDue,
    p_method: 'wallet',
    p_reference: `WALLET-${o.code}-${due.purpose}`,
    p_provider_event: null,
  });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidatePath(`/account/orders/${orderId}`);
  revalidatePath(`/account/orders/${o.code}`);
  revalidatePath('/account/orders');
  revalidatePath('/account/wallet');
  revalidatePath('/account/ledger');
  return { ok: true };
}

export async function cancelOrder(orderId: string, reason?: string): Promise<ActionResult> {
  if (!Id.safeParse(orderId).success) return { ok: false, error: 'Invalid order.' };
  const sb = await createClient();
  const { error } = await sb.rpc('transition_order', {
    p_order: orderId,
    p_to: 'cancelled',
    p_reason: reason?.slice(0, 300) || 'Cancelled by customer',
  });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidatePath(`/account/orders/${orderId}`);
  revalidatePath('/account/orders');
  return { ok: true };
}

export async function raiseOrderDefect(orderId: string, summary: string): Promise<ActionResult> {
  if (!Id.safeParse(orderId).success) return { ok: false, error: 'Invalid order.' };
  const clean = (summary ?? '').trim();
  if (clean.length < 3) return { ok: false, error: 'Describe the defect (at least 3 characters).' };
  const sb = await createClient();
  const { error } = await sb.rpc('raise_order_inspection_defect', {
    p_order: orderId,
    p_summary: clean.slice(0, 2000),
  });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidatePath(`/account/orders/${orderId}`);
  revalidatePath('/account/orders');
  revalidatePath(`/office/orders/${orderId}`);
  return { ok: true };
}

export async function acceptOrderForPayment(orderId: string): Promise<ActionResult> {
  if (!Id.safeParse(orderId).success) return { ok: false, error: 'Invalid order.' };
  const sb = await createClient();
  const { error } = await sb.rpc('accept_order_for_payment', { p_order: orderId });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidatePath(`/account/orders/${orderId}`);
  revalidatePath('/account/orders');
  revalidatePath(`/office/orders/${orderId}`);
  return { ok: true };
}

export async function confirmOrderConformity(orderId: string): Promise<ActionResult> {
  if (!Id.safeParse(orderId).success) return { ok: false, error: 'Invalid order.' };
  const sb = await createClient();
  const { error } = await sb.rpc('confirm_order_conformity', { p_order: orderId });
  if (error) return { ok: false, error: mapDbError(error) };
  revalidatePath(`/account/orders/${orderId}`);
  revalidatePath('/account/orders');
  revalidatePath(`/office/orders/${orderId}`);
  return { ok: true };
}

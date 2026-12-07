'use server';
// Item-master shipping and customs data: check (preview) and save, Sourcing staff only. The database refuses impossible data
// with the arithmetic (im_shipping_check / im_save_shipping, migration 300); these actions only pass the raw text through.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireStaff } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

export type ItemInput = Partial<Record<'net_weight' | 'product_size' | 'retail_box' | 'carton_size' | 'qty_per_carton' | 'gross_weight' | 'origin_country' | 'hs_code' | 'moq', string>>;
export type CheckResult = {
  ok: boolean; errors: string[]; warnings: string[];
  affected_products?: { id: string; model_no: string | null; title: string; status: string }[];
  values?: Record<string, unknown>;
};
export type SaveResult =
  | { ok: true; unchanged?: boolean; changes: { field: string; old: string | null; new: string | null }[]; affected: number; routes_recomputed?: number }
  | { ok: false; errors: string[]; warnings: string[]; needs_confirmation?: boolean };

const Uuid = z.string().uuid();
const Input = z.record(z.string(), z.string().max(200));
const clean = (m: string) => m.replace(/^[A-Z_]+:\s*/, '');

export async function checkItemShippingAction(itemId: string, input: ItemInput): Promise<CheckResult> {
  await requireStaff('products', 'edit', '/office/products');
  if (!Uuid.safeParse(itemId).success) return { ok: false, errors: ['Unknown item.'], warnings: [] };
  const p = Input.safeParse(input);
  if (!p.success) return { ok: false, errors: ['Each value must be 200 characters or less.'], warnings: [] };
  const sb = await createClient();
  const { data, error } = await sb.rpc('im_shipping_check', { p_item: itemId, p_input: p.data });
  if (error) return { ok: false, errors: [clean(error.message)], warnings: [] };
  return data as CheckResult;
}

export async function saveItemShippingAction(itemId: string, productId: string | null, input: ItemInput, reason: string, acceptWarnings: boolean): Promise<SaveResult> {
  await requireStaff('products', 'edit', '/office/products');
  if (!Uuid.safeParse(itemId).success) return { ok: false, errors: ['Unknown item.'], warnings: [] };
  const p = Input.safeParse(input);
  if (!p.success) return { ok: false, errors: ['Each value must be 200 characters or less.'], warnings: [] };
  const sb = await createClient();
  const { data, error } = await sb.rpc('im_save_shipping', { p_item: itemId, p_input: p.data, p_reason: reason, p_accept_warnings: acceptWarnings });
  if (error) return { ok: false, errors: [clean(error.message)], warnings: [] };
  const r = data as SaveResult;
  if (r.ok && productId) {
    revalidatePath(`/office/products/${productId}/shipping`);
    revalidatePath('/office/products');
    revalidatePath('/office/dropship', 'layout');
  }
  return r;
}

/** 302: check the HS code against the tariff AT SOURCE — every product using this item (same code) then passes without a second tick. */
export async function attestItemHsAction(itemId: string, productId: string | null, code: string): Promise<{ ok: boolean; error?: string }> {
  await requireStaff('products', 'edit', '/office/products');
  if (!Uuid.safeParse(itemId).success) return { ok: false, error: 'Unknown item.' };
  if (code.replace(/\D/g, '').length < 6) return { ok: false, error: 'Only a declarable code (6+ digits) can be checked against the tariff.' };
  const sb = await createClient();
  const { error } = await sb.rpc('verify_item_hs_code', { p_item_id: itemId, p_hs_code: null, p_note: 'Checked against the tariff on the item master' });
  if (error) return { ok: false, error: clean(error.message) };
  if (productId) revalidatePath(`/office/products/${productId}/shipping`);
  revalidatePath('/office/dropship', 'layout');
  return { ok: true };
}

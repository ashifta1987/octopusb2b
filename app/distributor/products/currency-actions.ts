'use server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { can } from '@/lib/auth';
import { toCents } from '@/lib/format';
import { isStepUpError, stepUpRedirect } from '@/lib/staff/step-up';
import { actionSession, fail, ok, type Result } from '@/components/backoffice/server-utils';

/**
 * The only way to change a saved listing's currency (owner spec §3, migration 349): listing_change_currency() converts or replaces
 * the stored prices in the same transaction and writes an audit row. A bare currency update is refused by the database
 * (CURRENCY_LOCKED), because it would reinterpret the stored numbers ($5.77 silently becoming ¥5.77).
 *   reconvert: CNY → USD only, every stored amount through convert_amount at the fixed rate.
 *   replace  : new tier prices entered in the target currency (e.g. the factory's RMB quote); nothing is converted.
 */
export type CurrencyChangeResult = Result<{ currency: string; min_price_usd_cents: number | null }> & { redirect?: string };

export async function changeListingCurrency(
  productId: string,
  to: 'USD' | 'CNY',
  mode: 'reconvert' | 'replace',
  tiers: { min_qty: number; price: number }[] = [],
  note = '',
): Promise<CurrencyChangeResult> {
  const g = await actionSession('products', 'edit');
  if ('error' in g) return fail(g.error);
  if (!(g.s.isAdmin || can(g.s, 'products', 'approve'))) return fail('Only an Admin or a product approver can change a listing’s currency.');
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return fail('Listing not found.');
  const p_tiers = mode === 'replace'
    ? tiers.filter((t) => Number.isFinite(t.min_qty) && Number.isFinite(t.price)).map((t) => ({ min_qty: Math.trunc(t.min_qty), unit_price_cents: toCents(t.price) }))
    : null;
  const sb = await createClient();
  const { data, error } = await sb.rpc('listing_change_currency', { p_product: productId, p_to: to, p_mode: mode, p_tiers, p_note: note.slice(0, 200) || null });
  if (error) {
    if (isStepUpError(error)) return { ok: false, error: 'Confirm your 2FA code again to change a listing’s currency.', redirect: stepUpRedirect(`/distributor/products/${productId}/edit`) };
    const msg = String(error.message ?? '');
    return fail(/^[A-Z_]+:/.test(msg) ? msg.slice(msg.indexOf(':') + 1).trim() : error);
  }
  revalidatePath(`/distributor/products/${productId}/edit`);
  revalidateTag('products', 'max');
  const after = (data ?? {}) as { currency?: string; min_price_usd_cents?: number | null };
  return ok({ currency: String(after.currency ?? to), min_price_usd_cents: after.min_price_usd_cents ?? null }, `Currency changed to ${to}`);
}

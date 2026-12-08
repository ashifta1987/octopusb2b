'use server';
import { revalidateTag } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { can, getSession } from '@/lib/auth';
import { isStepUpError, stepUpRedirect } from '@/lib/staff/step-up';
import { parseRmbRestore } from '@/lib/rmb-restore';
import { portalProducts } from '@/components/backoffice/hidden-columns';
import { asCurrency, money } from '@/lib/format';

/**
 * RMB price restore (owner spec §7). Preview reads only; commit re-parses the file here and, per SKU, calls
 * listing_change_currency(product, 'CNY', 'replace', tiers) — the audited path that stores the RMB prices verbatim and lets the
 * database derive the USD price at the fixed rate. Nothing is back-calculated and nothing is converted in app code.
 */
export type RestoreRow = {
  sku: string;
  product_id: string | null;
  title: string | null;
  current: string | null; // e.g. "USD 18.65"
  tiers: { min_qty: number; price_fen: number }[];
  usd_from_cents: number | null; // what buyers would see for the lowest tier, from the database
  status: 'ready' | 'error' | 'done' | 'failed';
  message: string | null;
};
export type RestoreResult = { ok: boolean; error?: string; redirect?: string; rows: RestoreRow[]; fileErrors: string[]; rate: number | null };

const PATH = '/admin/import/rmb-restore';
const errText = (m: string) => (/^[A-Z_]+:/.test(m) ? m.slice(m.indexOf(':') + 1).trim() : m);

async function gate() {
  const s = await getSession();
  if (!s?.isStaff || !can(s, 'products', 'edit') || !(s.isAdmin || can(s, 'products', 'approve'))) return null;
  return s;
}

async function build(text: string): Promise<RestoreResult & { sb: Awaited<ReturnType<typeof createClient>> | null }> {
  const parsed = parseRmbRestore(String(text ?? '').slice(0, 2_000_000));
  const sb = await createClient();
  const { data: rateId } = await sb.rpc('current_fx_rate_id');
  const { data: fx } = rateId ? await sb.from('fx_rates').select('rate').eq('id', rateId as string).maybeSingle() : { data: null };
  const skus = parsed.groups.map((g) => g.sku);
  const { data: prods } = skus.length
    // sku is hidden from plain session reads (migration 195): portal_products() returns it for rows this staff member may manage
    ? await portalProducts(sb).select('id, sku, title, currency, min_price_cents').in('sku', skus)
    : { data: [] as { id: string; sku: string; title: string; currency: string; min_price_cents: number | null }[] };
  const bySku = new Map((prods ?? []).map((p) => [String(p.sku).toUpperCase(), p]));
  const rows: RestoreRow[] = [];
  for (const g of parsed.groups) {
    const p = bySku.get(g.sku);
    let usd: number | null = null;
    if (p && !g.errors.length && fx && g.tiers.length) {
      const { data } = await sb.rpc('fx_usd_cache_value', { p_amount: Math.min(...g.tiers.map((t) => t.price_fen)), p_currency: 'CNY' });
      usd = data == null ? null : Number(data);
    }
    const errors = [...g.errors, ...(p ? [] : ['No listing has this SKU.']), ...(fx ? [] : ['No CNY rate is set (Admin › Currency).'])];
    rows.push({
      sku: g.sku, product_id: p?.id ?? null, title: p?.title ?? null,
      current: p ? (p.min_price_cents != null ? money(Number(p.min_price_cents), asCurrency(p.currency)) : `${p.currency} —`) : null,
      tiers: g.tiers, usd_from_cents: usd, status: errors.length ? 'error' : 'ready', message: errors.join(' ') || null,
    });
  }
  return { ok: true, rows, fileErrors: parsed.fileErrors, rate: fx ? Number(fx.rate) : null, sb };
}

export async function previewRmbRestore(text: string): Promise<RestoreResult> {
  if (!(await gate())) return { ok: false, error: 'Only an Admin or a product approver can restore RMB prices.', rows: [], fileErrors: [], rate: null };
  const { sb: _sb, ...r } = await build(text);
  return r;
}

export async function commitRmbRestore(text: string, note: string): Promise<RestoreResult> {
  if (!(await gate())) return { ok: false, error: 'Only an Admin or a product approver can restore RMB prices.', rows: [], fileErrors: [], rate: null };
  const { sb, ...r } = await build(text);
  for (const row of r.rows) {
    if (row.status !== 'ready' || !row.product_id || !sb) continue;
    const { data, error } = await sb.rpc('listing_change_currency', {
      p_product: row.product_id, p_to: 'CNY', p_mode: 'replace',
      p_tiers: row.tiers.map((t) => ({ min_qty: t.min_qty, unit_price_cents: t.price_fen })),
      p_note: `RMB price restore import${note ? ` — ${note.slice(0, 160)}` : ''}`,
    });
    if (error) {
      if (isStepUpError(error)) return { ...r, ok: false, error: 'Confirm your 2FA code again, then run the restore.', redirect: stepUpRedirect(PATH) };
      row.status = 'failed';
      row.message = errText(String(error.message ?? 'Failed'));
      continue;
    }
    row.status = 'done';
    const after = data as { min_price_usd_cents?: number | null } | null;
    row.usd_from_cents = after?.min_price_usd_cents ?? row.usd_from_cents;
    row.message = 'Restored to CNY';
  }
  revalidateTag('products', 'max');
  return r;
}

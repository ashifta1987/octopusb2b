// Three cost centres (migration 305): Dropshipping (the goods), Warehousing (holding and handling), Shipping (moving it).
// Server-side reads for the finance report. Buy rates (carrier cost, stock cost) are read only through cc_report, which
// refuses anyone without finance:view; nothing here is ever sent to a merchant page.
import type { SupabaseClient } from '@supabase/supabase-js';

export type CentreKey = 'dropshipping' | 'warehousing' | 'shipping';
export const CENTRE_LABEL: Record<CentreKey, string> = {
  dropshipping: 'Dropshipping — the goods',
  warehousing: 'Warehousing — holding and handling',
  shipping: 'Shipping — moving it',
};

export type CentreRow = {
  centre: CentreKey;
  revenue_cents: number;
  cost_cents: number;
  margin_cents: number;
  margin_pct: number | null;
  accounts: { code: string; name: string; kind: 'revenue' | 'expense'; amount_cents: number }[];
};
export type CostCentreReport = {
  centres: CentreRow[];
  other: { code: string; kind: string; amount_cents: number }[];
  goods_cost_gaps: number;
  goods_cost_estimated: number;
};
export type StockItem = { item_id: string; label: string; avg_unit_cost_cents: number | null; qty_basis: number | null };
/** Warehouses a purchase can be received into. Closed sites are left out: stock cannot arrive at one. */
export type StockWarehouse = { code: string; label: string; is_default: boolean };

export const COST_ACCOUNTS: { code: string; label: string }[] = [
  { code: 'exp:warehouse:pickpack', label: 'Warehousing · pick and pack (labour)' },
  { code: 'exp:warehouse:packaging', label: 'Warehousing · packaging materials' },
  { code: 'exp:warehouse:storage', label: 'Warehousing · space and storage' },
  { code: 'exp:warehouse:returns', label: 'Warehousing · return handling' },
  { code: 'exp:warehouse:handling', label: 'Warehousing · labels and special requirements' },
  { code: 'exp:shipping:carrier', label: 'Shipping · carrier charge not tied to an order' },
  { code: 'ap:shipping:carriers', label: 'Shipping · carrier bill paid (settles what we owe)' },
];

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** from/to from the query string; default: the current month to date */
export function reportRange(sp: Record<string, string | string[] | undefined>, now = new Date()) {
  const pick = (k: string) => {
    const v = sp[k];
    const s = Array.isArray(v) ? v[0] : v;
    return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  };
  const from = pick('from') ?? isoDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
  const to = pick('to') ?? isoDay(now);
  return { from, to };
}

export async function loadCostCentres(sb: SupabaseClient, from: string, to: string): Promise<CostCentreReport> {
  const { data, error } = await sb.rpc('cc_report', { p_from: from, p_to: to });
  if (error) throw new Error(`Could not load the cost centre report: ${error.message}`);
  const r = (data ?? {}) as Partial<CostCentreReport>;
  const num = (v: unknown) => Number(v ?? 0);
  return {
    centres: (r.centres ?? []).map((c) => ({
      ...c,
      revenue_cents: num(c.revenue_cents), cost_cents: num(c.cost_cents), margin_cents: num(c.margin_cents),
      margin_pct: c.margin_pct == null ? null : Number(c.margin_pct),
      accounts: (c.accounts ?? []).map((a) => ({ ...a, amount_cents: num(a.amount_cents) })),
    })),
    other: (r.other ?? []).map((o) => ({ ...o, amount_cents: num(o.amount_cents) })),
    goods_cost_gaps: num(r.goods_cost_gaps),
    goods_cost_estimated: num(r.goods_cost_estimated),
  };
}

/** Open warehouses, the default first, for "where did the goods arrive?" on a stock purchase. */
export async function loadWarehouses(sb: SupabaseClient): Promise<StockWarehouse[]> {
  const { data } = await sb.from('warehouses').select('code, name, is_default').eq('status', 'active').order('code');
  return ((data ?? []) as { code: string; name: string | null; is_default: boolean | null }[])
    .map((w) => ({ code: w.code, label: w.name ? `${w.name} (${w.code})` : w.code, is_default: !!w.is_default }))
    .sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.code.localeCompare(b.code));
}

/** own-warehouse (public pool) items Octopus can buy stock of, with the moving-average cost so far */
export async function loadStockItems(sb: SupabaseClient): Promise<StockItem[]> {
  const [{ data: vars }, { data: costs }] = await Promise.all([
    sb.from('dropship_variants').select('item_id, model_no, pool_kind, dropship_products!inner(title, fulfilment_type)')
      .eq('pool_kind', 'public').eq('dropship_products.fulfilment_type', 'fast_ship').order('model_no').limit(500),
    sb.from('ds_stock_cost').select('item_id, avg_unit_cost_cents, qty_basis'),
  ]);
  const cost = new Map((costs ?? []).map((c) => [c.item_id as string, c]));
  const seen = new Set<string>();
  const out: StockItem[] = [];
  for (const v of (vars ?? []) as { item_id: string; model_no: string; dropship_products: { title: string } | { title: string }[] }[]) {
    if (!v.item_id || seen.has(v.item_id)) continue;
    seen.add(v.item_id);
    const p = Array.isArray(v.dropship_products) ? v.dropship_products[0] : v.dropship_products;
    const c = cost.get(v.item_id);
    out.push({ item_id: v.item_id, label: `${v.model_no} · ${p?.title ?? ''}`, avg_unit_cost_cents: c ? Math.round(Number(c.avg_unit_cost_cents)) : null, qty_basis: c ? Number(c.qty_basis) : null });
  }
  return out;
}

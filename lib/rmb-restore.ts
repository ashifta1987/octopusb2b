/**
 * RMB price restore (owner spec §7, safeguard 8 Dec 2026). A staff CSV for the 83 listings the 8 Dec job converted.
 * Pure parsing and validation (no I/O), shared by the preview and the commit; the commit re-parses the file server-side.
 *
 * What the sheet holds is DECLARED by its header, never guessed from the numbers. Exactly one of:
 *   price_cny — the published LISTING PRICE per unit in yuan (what the 8 Dec job overwrote). Restored verbatim into the
 *               listing price (fen); the USD price buyers see is derived by the database at the fixed rate.
 *   cost_cny  — the FACTORY COST per unit in yuan. It must never reach the price fields: it belongs to the cost side, and the
 *               sell price is derived from it at the product's markup. A file with both columns, or neither, is refused.
 * Other columns: sku, min_qty (one row per tier; several rows with the same SKU make that listing's tiers).
 */
import { parseCsv } from '@/lib/dropship-ds14-shared';

export type RmbMode = 'price' | 'cost';
export type RmbTier = { min_qty: number; price_fen: number };
export type RmbRestoreGroup = { sku: string; tiers: RmbTier[]; errors: string[] };
export type RmbRestoreParse = { mode: RmbMode | null; groups: RmbRestoreGroup[]; fileErrors: string[] };

const MAX_ROWS = 2000;

/** "48", "48.5", "48.50", "¥48.00", "1,248.00" → fen; anything else → NaN. Parsing only — no conversion, no rounding of money. */
export function yuanToFen(raw: string): number {
  const t = raw.replace(/[¥\s,]/g, '').replace(/^CNY/i, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  const [i, d = ''] = t.split('.');
  return Number(i) * 100 + Number((d + '00').slice(0, 2));
}

/** The sentence the preview shows, so nobody can miss which field is written. */
export function modeSentence(mode: RmbMode, skus: number): string {
  return mode === 'price'
    ? `${skus} SKU${skus === 1 ? '' : 's'}: restoring LISTING PRICE in CNY (min price and price tiers, stored exactly as quoted).`
    : `${skus} SKU${skus === 1 ? '' : 's'}: writing FACTORY COST, sell price derived at each product's markup_pct. Listing prices are not written from this file.`;
}

export function parseRmbRestore(text: string): RmbRestoreParse {
  const rows = parseCsv(text);
  if (!rows.length) return { mode: null, groups: [], fileErrors: ['The file is empty.'] };
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''));
  const iSku = head.indexOf('sku');
  const iQty = head.indexOf('min_qty');
  const iPrice = head.indexOf('price_cny');
  const iCost = head.indexOf('cost_cny');
  if (iPrice >= 0 && iCost >= 0) {
    return { mode: null, groups: [], fileErrors: ['The file has both price_cny and cost_cny. A sheet must declare one: price_cny (published listing price) or cost_cny (factory cost) — not both.'] };
  }
  if (iPrice < 0 && iCost < 0) {
    return { mode: null, groups: [], fileErrors: ['The file has neither price_cny nor cost_cny. Name the money column price_cny (published listing price) or cost_cny (factory cost) so it is clear what is being loaded.'] };
  }
  if (iSku < 0 || iQty < 0) return { mode: null, groups: [], fileErrors: ['The header row must also have the columns sku and min_qty.'] };
  const mode: RmbMode = iPrice >= 0 ? 'price' : 'cost';
  const iMoney = mode === 'price' ? iPrice : iCost;
  const col = mode === 'price' ? 'price_cny' : 'cost_cny';
  const fileErrors: string[] = [];
  if (rows.length - 1 > MAX_ROWS) fileErrors.push(`Only the first ${MAX_ROWS} rows are read.`);
  const bySku = new Map<string, RmbRestoreGroup>();
  rows.slice(1, MAX_ROWS + 1).forEach((r, n) => {
    const line = n + 2;
    const sku = (r[iSku] ?? '').trim().toUpperCase();
    if (!sku) { fileErrors.push(`Row ${line}: no SKU.`); return; }
    const g = bySku.get(sku) ?? { sku, tiers: [], errors: [] };
    bySku.set(sku, g);
    const qty = Number((r[iQty] ?? '').trim());
    const fen = yuanToFen(r[iMoney] ?? '');
    if (!Number.isInteger(qty) || qty < 1) g.errors.push(`Row ${line}: quantity must be a whole number of at least 1.`);
    else if (!Number.isFinite(fen) || fen < 1) g.errors.push(`Row ${line}: ${col} must be a yuan amount above 0 (up to 2 decimals).`);
    else if (g.tiers.some((t) => t.min_qty === qty)) g.errors.push(`Row ${line}: quantity ${qty} appears twice for ${sku}.`);
    else g.tiers.push({ min_qty: qty, price_fen: fen });
  });
  const groups = [...bySku.values()].map((g) => ({ ...g, tiers: [...g.tiers].sort((a, b) => a.min_qty - b.min_qty) }));
  for (const g of groups) if (g.tiers.length > 20) g.errors.push('More than 20 tiers.');
  return { mode, groups, fileErrors };
}

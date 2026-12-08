/**
 * RMB price restore (owner spec §7): a staff CSV that puts listings back into CNY storage with the factory's RMB prices.
 * Pure parsing and validation (no I/O), shared by the preview and the commit, so the commit re-parses the file server-side
 * and never trusts a preview the browser sent back.
 *
 * Columns (header row required, any order, case-insensitive): sku, min_qty, price_cny
 *   one row per price tier; several rows with the same SKU make that listing's tiers.
 *   price_cny = the RMB price per unit exactly as the factory quoted it (yuan, up to 2 decimals). It is stored verbatim as the
 *   listing price in fen; the USD price buyers see is derived by the database at the fixed rate.
 */
import { parseCsv } from '@/lib/dropship-ds14-shared';

export type RmbTier = { min_qty: number; price_fen: number };
export type RmbRestoreGroup = { sku: string; tiers: RmbTier[]; errors: string[] };
export type RmbRestoreParse = { groups: RmbRestoreGroup[]; fileErrors: string[] };

const MAX_ROWS = 2000;

/** "48", "48.5", "48.50", "¥48.00", "1,248.00" → fen; anything else → NaN. Parsing only — no conversion, no rounding of money. */
export function yuanToFen(raw: string): number {
  const t = raw.replace(/[¥\s,]/g, '').replace(/^CNY/i, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  const [i, d = ''] = t.split('.');
  return Number(i) * 100 + Number((d + '00').slice(0, 2));
}

export function parseRmbRestore(text: string): RmbRestoreParse {
  const rows = parseCsv(text);
  const fileErrors: string[] = [];
  if (!rows.length) return { groups: [], fileErrors: ['The file is empty.'] };
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const col = (name: string, ...alts: string[]) => [name, ...alts].map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1;
  const iSku = col('sku', 'model', 'model_no');
  const iQty = col('min_qty', 'qty', 'moq', 'from_qty');
  const iPrice = col('price_cny', 'price_rmb', 'rmb', 'cny', 'unit_price_cny');
  if (iSku < 0 || iQty < 0 || iPrice < 0) {
    return { groups: [], fileErrors: ['The header row must have the columns sku, min_qty and price_cny.'] };
  }
  if (rows.length - 1 > MAX_ROWS) fileErrors.push(`Only the first ${MAX_ROWS} rows are read.`);
  const bySku = new Map<string, RmbRestoreGroup>();
  rows.slice(1, MAX_ROWS + 1).forEach((r, n) => {
    const line = n + 2;
    const sku = (r[iSku] ?? '').trim().toUpperCase();
    if (!sku) { fileErrors.push(`Row ${line}: no SKU.`); return; }
    const g = bySku.get(sku) ?? { sku, tiers: [], errors: [] };
    bySku.set(sku, g);
    const qty = Number((r[iQty] ?? '').trim());
    const fen = yuanToFen(r[iPrice] ?? '');
    if (!Number.isInteger(qty) || qty < 1) g.errors.push(`Row ${line}: quantity must be a whole number of at least 1.`);
    else if (!Number.isFinite(fen) || fen < 1) g.errors.push(`Row ${line}: price_cny must be a yuan amount above 0 (up to 2 decimals).`);
    else if (g.tiers.some((t) => t.min_qty === qty)) g.errors.push(`Row ${line}: quantity ${qty} appears twice for ${sku}.`);
    else g.tiers.push({ min_qty: qty, price_fen: fen });
  });
  const groups = [...bySku.values()].map((g) => ({ ...g, tiers: [...g.tiers].sort((a, b) => a.min_qty - b.min_qty) }));
  for (const g of groups) if (g.tiers.length > 20) g.errors.push('More than 20 tiers.');
  return { groups, fileErrors };
}

/**
 * White-label scrub for merchant-facing copy taken from a Sourcing item (title, description).
 * Merchants must never see who makes the product: supplier / factory names (from the suppliers table — matched in the
 * database by dropship_whitelabel_hits), supplier SKUs (the CN-GD-BWJ-* pattern and the item's own `sku`) and the
 * factory model (`factory_model`, in any script — e.g. "F8制冷手持风扇").
 * Every removal is reported (term + reason) so staff see what changed and why; nothing is altered silently.
 * Client-safe (no server imports).
 */
export type Identifier = { term: string; reason: string; mode: 'token' | 'substring' };
export type Removal = { term: string; reason: string };

/** A supplier SKU such as CN-GD-BWJ-F8 or CN-GD-BWJ-AROMA-001: country-region-supplier-model. */
export const SUPPLIER_SKU_PATTERN = /(?<![A-Za-z0-9])[A-Z]{2}-[A-Z]{2}-[A-Z0-9]{2,}(?:-[A-Z0-9]+)+(?![A-Za-z0-9])/gi;

const CJK_RUN = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]+/g;
const CODE_TOKEN = /[A-Za-z0-9][A-Za-z0-9-]*[0-9][A-Za-z0-9-]*|[0-9][A-Za-z0-9-]*/g;

function uniq(ids: Identifier[]): Identifier[] {
  const seen = new Set<string>();
  return ids.filter((i) => {
    const k = `${i.mode}:${i.term.toLowerCase()}`;
    if (i.term.trim().length < 2 || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Identifiers of one Sourcing item: its SKU (whole and its model part), its factory model (whole value, each code token
 * containing a digit — "F8", "P07", "XXJ010" — and each run of CJK text), and the supplier's model code.
 * Plain words inside a factory model ("Humidifier" in "P07 Humidifier") are NOT removed on their own.
 */
export function sourcingIdentifiers(src: { sku?: string | null; factoryModel?: string | null; supplierModel?: string | null }): Identifier[] {
  const ids: Identifier[] = [];
  const sku = (src.sku ?? '').trim();
  if (sku) {
    ids.push({ term: sku, reason: 'supplier SKU', mode: 'token' });
    const tail = sku.split('-').slice(3).join('-');  // CN-GD-BWJ-<model>
    if (tail && /[0-9]/.test(tail)) ids.push({ term: tail, reason: 'factory model code (from the supplier SKU)', mode: 'token' });
  }
  for (const [raw, label] of [[src.factoryModel, 'factory model'], [src.supplierModel, 'supplier model']] as const) {
    const v = (raw ?? '').trim();
    if (!v) continue;
    ids.push({ term: v, reason: label, mode: 'substring' });
    for (const t of v.match(CODE_TOKEN) ?? []) ids.push({ term: t, reason: `${label} code`, mode: 'token' });
    for (const t of v.match(CJK_RUN) ?? []) ids.push({ term: t, reason: `${label} (Chinese text)`, mode: 'substring' });
  }
  return uniq(ids);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function matcher(i: Identifier): RegExp {
  return i.mode === 'token' ? new RegExp(`(?<![A-Za-z0-9])${esc(i.term)}(?![A-Za-z0-9])`, 'gi') : new RegExp(esc(i.term), 'gi');
}

/** Tidy what removal leaves behind: doubled spaces, empty brackets, stray separators. */
function tidy(s: string): string {
  return s
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Remove identifiers (longest first) and the supplier SKU pattern; report each removal once. */
export function scrubText(text: string, identifiers: Identifier[]): { text: string; removed: Removal[] } {
  let out = text ?? '';
  const removed: Removal[] = [];
  const add = (term: string, reason: string) => {
    if (!removed.some((r) => r.term.toLowerCase() === term.toLowerCase())) removed.push({ term, reason });
  };
  for (const m of out.match(SUPPLIER_SKU_PATTERN) ?? []) add(m, 'supplier SKU');
  out = out.replace(SUPPLIER_SKU_PATTERN, ' ');
  for (const i of [...identifiers].sort((a, b) => b.term.length - a.term.length)) {
    const re = matcher(i);
    const hit = out.match(re);
    if (hit) {
      add(hit[0], i.reason);
      out = out.replace(re, ' ');
    }
  }
  return { text: removed.length ? tidy(out) : (text ?? ''), removed };
}

/** The guard on save: what in this text would identify the supplier (nothing is changed). */
export function whiteLabelViolations(text: string, identifiers: Identifier[]): Removal[] {
  return scrubText(text, identifiers).removed;
}

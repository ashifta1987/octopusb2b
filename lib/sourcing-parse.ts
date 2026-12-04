/**
 * Strict readers for the free-text physical fields of a Sourcing item (products.net_weight, colour_box_mm,
 * product_size_mm, carton_size_mm, qty_per_carton, gross_weight). The unit is inside the string, e.g. "285G",
 * "70*80*175mm", "75pcs/CTN", "23.5kg".
 *
 * Rules (a wrong unit becomes a wrong freight quote or customs declaration; a blank field is recoverable):
 *  - the WHOLE value must match the expected shape, with an explicit unit; anything else → unreadable (blank + the raw
 *    value shown as "couldn't read from Sourcing: <raw>"). Never a guess, never a default.
 *  - no silent rounding: a result that is not an exact whole gram, or a size that needs more than 2 decimals in cm,
 *    is unreadable rather than rounded.
 *  - the same shapes as the database readers (parse_unambiguous_weight_g / parse_unambiguous_box_cm: g, kg, 克, 千克;
 *    mm, cm, 毫米, 厘米; separators * x X ×), but stricter about rounding.
 * Client-safe (no server imports).
 */
export type Parsed<T> =
  | { state: 'ok'; value: T; raw: string }
  | { state: 'empty' }                    // nothing in Sourcing
  | { state: 'unreadable'; raw: string }; // there is a value, but not in a shape we can trust

const NUM = '([0-9]+(?:\\.[0-9]+)?)';
const MAX_GRAMS = 500_000;  // same ceiling as the database reader
const MAX_CM = 1000;

const blank = (raw: string | null | undefined) => (raw ?? '').replace(/\s+/g, ' ').trim();

/** Exact decimal multiply (avoids 0.2855 * 1000 = 285.49999…): returns null if the result is not an integer. */
function exactTimes(numStr: string, factor: 1 | 1000): number | null {
  const [int, frac = ''] = numStr.split('.');
  const shift = factor === 1000 ? 3 : 0;
  if (frac.length > shift) {
    // more decimals than the unit allows for whole grams: only fine when the extra digits are zeros
    if (!/^0*$/.test(frac.slice(shift))) return null;
  }
  const digits = int + frac.slice(0, shift).padEnd(shift, '0');
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : null;
}

/** "285G" → 285 · "176克" → 176 · "23.5kg" → 23500 · "18.1KG" → 18100. Grams. */
export function parseWeightG(raw: string | null | undefined): Parsed<number> {
  const v = blank(raw);
  if (!v) return { state: 'empty' };
  const m = v.match(new RegExp(`^${NUM}\\s*(kg|g|千克|克)$`, 'i'));
  if (!m) return { state: 'unreadable', raw: v };
  const unit = m[2].toLowerCase();
  const grams = exactTimes(m[1], unit === 'kg' || unit === '千克' ? 1000 : 1);
  if (grams == null || grams <= 0 || grams > MAX_GRAMS) return { state: 'unreadable', raw: v };
  return { state: 'ok', value: grams, raw: v };
}

export type BoxCm = { l: number; w: number; h: number };

/** Hundredths of a cm, exactly, from a number in the given unit; null when it needs more than 2 decimals. */
function toCentiCm(numStr: string, unit: 'mm' | 'cm'): number | null {
  const [int, frac = ''] = numStr.split('.');
  const keep = unit === 'mm' ? 1 : 2;           // mm → cm moves the point 1 left, so 1 decimal of mm = 2 of cm
  if (frac.length > keep && !/^0*$/.test(frac.slice(keep))) return null;
  // tenths of a mm and hundredths of a cm are the same unit
  return Number(int + frac.slice(0, keep).padEnd(keep, '0'));
}

/** "70*80*175mm" → 7 × 8 × 17.5 · "565×339×380mm" → 56.5 × 33.9 × 38 · "93*40*200毫米" · "12*8*20cm". Centimetres. */
export function parseBoxCm(raw: string | null | undefined): Parsed<BoxCm> {
  const v = blank(raw);
  if (!v) return { state: 'empty' };
  const m = v.match(new RegExp(`^${NUM}\\s*[*xX×]\\s*${NUM}\\s*[*xX×]\\s*${NUM}\\s*(mm|cm|毫米|厘米)$`, 'i'));
  if (!m) return { state: 'unreadable', raw: v };
  const unit = /^(mm|毫米)$/i.test(m[4]) ? 'mm' : 'cm';
  const dims = [m[1], m[2], m[3]].map((d) => toCentiCm(d, unit));
  if (dims.some((d) => d == null || d <= 0 || d > MAX_CM * 100)) return { state: 'unreadable', raw: v };
  const [l, w, h] = dims.map((d) => (d as number) / 100);
  return { state: 'ok', value: { l, w, h }, raw: v };
}

/** "75pcs/CTN" → 75 · "57pcs/ctn" · "80 pcs / carton" · "63个/箱" → 63. Units per carton. */
export function parseQtyPerCarton(raw: string | null | undefined): Parsed<number> {
  const v = blank(raw);
  if (!v) return { state: 'empty' };
  const m = v.match(/^([0-9]+)\s*(pcs|pc|units?|个)\s*(?:\/|per)\s*(ctns?|cartons?|箱)$/i);
  if (!m) return { state: 'unreadable', raw: v };
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 100_000) return { state: 'unreadable', raw: v };
  return { state: 'ok', value: n, raw: v };
}

/** What the form shows next to a field it could not fill. */
export function unreadableMessage(p: Parsed<unknown>): string | null {
  return p.state === 'unreadable' ? `couldn't read from Sourcing: ${p.raw}` : null;
}

/**
 * The shipping box: the retail (colour) box the unit ships in. Only when Sourcing has no colour box at all does the
 * bare product size stand in — and the caller labels it as such. An UNREADABLE colour box never falls back silently.
 */
export function shippingBox(colourBoxRaw: string | null | undefined, productSizeRaw: string | null | undefined):
  { parsed: Parsed<BoxCm>; source: 'colour_box' | 'product_size' } {
  const colour = parseBoxCm(colourBoxRaw);
  if (colour.state !== 'empty') return { parsed: colour, source: 'colour_box' };
  return { parsed: parseBoxCm(productSizeRaw), source: 'product_size' };
}

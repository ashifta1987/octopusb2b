/**
 * White-label guards & buyer-safe parsers for the Shop & Public Product Page. Pure + client-safe.
 * Buyers never see supplier legal names, addresses, supplier_id, confidential factory_model, cost, or margin.
 * On Sourcing product pages ONLY, the Octopus factory number (`suppliers.code`, e.g. OCT-1132) is surfaced
 * explicitly as a quote reference; catalogue cards and lists never receive it.
 */
const BLOCKED_SPEC = /(supplier|factory|vendor|manufacturer|maker|oem\s*code|model\s*(no|nr|number|#)|item\s*(no|nr|number|#|code)|\bsku\b|article\s*(no|number)|cost|margin|purchase\s*price|ex[- ]?works\s*price)/i;

const CJK_UNIT_MAP: [RegExp, string][] = [
  [/(\d+)\s*[个件只支张条颗片瓶罐袋卷把双支]\/箱/g, '$1 pcs/ctn'],
  [/(\d+)\s*[套组]\/箱/g, '$1 sets/ctn'],
  [/\/箱/g, '/ctn'],
  [/[个件只支张条颗片瓶罐袋卷把]/g, ' pcs'],
  [/[套组]/g, ' sets'],
];

/** Normalise stray CJK packing counters (e.g. `210个/箱` -> `210 pcs/ctn`) and collapse excess whitespace. */
export function sanitiseSpecText(value: string | null | undefined): string {
  let out = String(value ?? '').trim();
  if (!out) return '';
  for (const [pattern, replacement] of CJK_UNIT_MAP) out = out.replace(pattern, replacement);
  return out.replace(/\s+/g, ' ').trim();
}

export function safeSpecs<T extends { name: string; value: string }>(rows: readonly T[]): T[] {
  return rows
    .filter((r) => r.name.trim() && r.value.trim() && !BLOCKED_SPEC.test(r.name))
    .map((r) => ({ ...r, name: r.name.trim(), value: sanitiseSpecText(r.value) }));
}

/** Extract up to 6 concise buyer highlights from selling_points_raw, else description sentences. */
export function parseSellingPoints(
  sellingPointsRaw: string | null | undefined,
  description: string | null | undefined,
  specs: readonly { name: string; value: string }[] = [],
): string[] {
  const fromRaw = (sellingPointsRaw ?? '')
    .split(/\r?\n+/)
    .map((l) => l.replace(/^\s*(?:\d+[.)]\s+|\d+\s+[-–—:]\s+|[•\-–—*✓✔]\s*)/, '').trim())
    .map((l) => sanitiseSpecText(l))
    .filter((l) => l.length >= 3 && !BLOCKED_SPEC.test(l));
  if (fromRaw.length) return fromRaw.slice(0, 6);

  const fromDesc = (description ?? '')
    .split(/\r?\n+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/^\s*(?:\d+[.)]\s+|\d+\s+[-–—:]\s+|[•\-–—*]\s*)/, '').trim())
    .filter((s) => s.length >= 12 && !BLOCKED_SPEC.test(s));
  if (fromDesc.length) return fromDesc.slice(0, 6);

  return specs
    .filter((s) => !/^(packing|accessories|certificates?)$/i.test(s.name))
    .slice(0, 6)
    .map((s) => `${s.name}: ${s.value}`);
}

/** Parse Key: Value lines from specification_raw, dropping any internal/white-label keys. */
export function parseSpecificationRaw(specRaw: string | null | undefined): { name: string; value: string }[] {
  if (!specRaw) return [];
  const out: { name: string; value: string }[] = [];
  for (const line of specRaw.split(/\r?\n+/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const name = line.slice(0, idx).replace(/^\s*[•\-–—*]\s*/, '').trim();
    const value = sanitiseSpecText(line.slice(idx + 1));
    if (!name || !value || BLOCKED_SPEC.test(name)) continue;
    out.push({ name, value });
  }
  return safeSpecs(out);
}

/** Deduplicate curated product_specs + parsed specification_raw cleanly (curated wins on same name). */
export function mergeSafeSpecs(
  curated: readonly { name: string; value: string }[],
  specRaw: string | null | undefined,
): { name: string; value: string }[] {
  const cleanCurated = safeSpecs(curated);
  const seen = new Set(cleanCurated.map((s) => s.name.toLowerCase()));
  const merged = [...cleanCurated];
  for (const row of parseSpecificationRaw(specRaw)) {
    const k = row.name.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(row);
    }
  }
  return merged;
}

/** Extract "In the box" summary from specification_raw / curated specs. Never invents items. */
export function extractInTheBox(
  specRaw: string | null | undefined,
  specs: readonly { name: string; value: string }[],
): string | null {
  const boxKey = /^(accessories|in\s*the\s*box|packing\s*list|package\s*includes|box\s*contents|contents|what'?s\s*in\s*the\s*box)$/i;
  const hitSpec = specs.find((s) => boxKey.test(s.name.trim()));
  if (hitSpec?.value) return sanitiseSpecText(hitSpec.value);
  for (const row of parseSpecificationRaw(specRaw)) {
    if (boxKey.test(row.name.trim())) return row.value;
  }
  return null;
}

export type CertEntry = { name: string; status: 'verified' | 'expiring' | 'listed'; issuer?: string | null };

/** Build safe certifications summary from DB certificates + certification tags + spec lines. */
export function extractCertifications(opts: {
  certRows: readonly { name: string; issuer?: string | null; status: string }[];
  certTags: readonly { name: string; slug: string }[];
  specs: readonly { name: string; value: string }[];
  specRaw?: string | null;
}): CertEntry[] {
  const byName = new Map<string, CertEntry>();
  const add = (name: string, status: CertEntry['status'], issuer?: string | null) => {
    const clean = sanitiseSpecText(name);
    if (!clean || /^(not set|none|n\/a|-)$/i.test(clean)) return;
    const key = clean.toLowerCase();
    if (!byName.has(key)) byName.set(key, { name: clean, status, issuer });
  };
  for (const c of opts.certRows) {
    add(c.name, c.status === 'expiring' ? 'expiring' : 'verified', c.issuer);
  }
  for (const t of opts.certTags) {
    add(t.name, 'verified');
  }
  const certKey = /^(certificates?|certifications?|compliance)$/i;
  const rawRows = [...opts.specs, ...parseSpecificationRaw(opts.specRaw)];
  for (const row of rawRows) {
    if (!certKey.test(row.name.trim())) continue;
    for (const part of row.value.split(/[,;/]+/)) {
      const token = part.replace(/\betc\.?$/i, '').trim();
      if (token && token.length <= 48 && !/^\d+$/.test(token)) add(token, 'listed');
    }
  }
  return [...byName.values()].slice(0, 12);
}

/** Customer-facing origin line. Always the country only, never a street address or factory name. */
export const SHIPS_FROM = 'China';

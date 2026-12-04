/**
 * AI-suggested HS codes — the pure parts (prompt, output schema, candidate merging, per-destination view, owner flag).
 * A SUGGESTION, never a classification: the result is "here is what to check", the "I checked this HS code against the
 * tariff" tick is never set by any of this, and a suggested code reaches the product only when a named user accepts it.
 * Client-safe (no I/O).
 */
export const HS_SUGGEST_PROMPT_VERSION = 'hs-suggest-2026-12-05.1';

export type Confidence = 'high' | 'medium' | 'low';
export type CandidateSource = 'sourcing' | 'history' | 'model';
export type Duty = { country: string; code: string; extension: boolean; duty_bp: number | null; note: string | null };
export type HsCandidate = {
  code: string;                 // 6 digits (the shared international root)
  heading: string | null;       // 4-digit heading text, from the HS nomenclature table
  subheading: string | null;    // 6-digit subheading text, from the HS nomenclature table
  reason: string;               // one sentence tied to a stated product attribute
  confidence: Confidence;
  question: string | null;      // what a human must check to choose between this candidate and the next
  source: CandidateSource;
  source_label: string;         // "from Sourcing" | "used before on 3 products" | "AI suggestion"
  duties: Duty[];               // per active route country
};

export const HS_SYSTEM_PROMPT = `You help customs staff choose an HS (Harmonized System 2022) code for a product. You SUGGEST; a person decides.
Return up to 3 DIFFERENT plausible 6-digit HS subheadings, best first. Rules:
- Each code is exactly 6 digits of HS 2022. Never invent national 8/10-digit extensions.
- Each reason is ONE sentence tied to a stated product attribute (material, power, function, physical form in the photo).
- confidence: high | medium | low — honest; a fork between two subheadings is never "high" for both.
- question: the concrete fact a human must check to choose between this candidate and the next one
  (e.g. "Is the motor output over 125 W?", "Is it designed to be held in the hand or to stand on a table?").
- If you cannot find 3 genuinely plausible subheadings, return fewer and say why in cannot_suggest_reason.
  Never pad with near-duplicates.
- Use the photo: classification often turns on physical form.`;

export const HS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates', 'cannot_suggest_reason'],
  properties: {
    candidates: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'reason', 'confidence', 'question'],
        properties: {
          code: { type: 'string', pattern: '^[0-9]{6}$', description: '6-digit HS 2022 subheading, digits only' },
          reason: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          question: { type: 'string' },
        },
      },
    },
    cannot_suggest_reason: { type: ['string', 'null'] },
  },
} as const;

export type ModelCandidate = { code: string; reason: string; confidence: Confidence; question: string };
export type Nomenclature = (code: string) => string | null;  // description of a 4- or 6-digit code, or null

export const digits = (s: string | null | undefined) => (s ?? '').replace(/[^0-9]/g, '');

/** The product facts sent to the model (text part). Keeps only what the brief lists; no supplier identifiers. */
export function productFacts(p: {
  title: string; description: string; specs: Record<string, string>; category: string | null;
  weightG: number | null; material?: string | null; power?: string | null; battery?: string | null;
}): string {
  const lines = [
    `Title: ${p.title}`,
    p.category ? `Category: ${p.category}` : null,
    p.material ? `Material: ${p.material}` : null,
    p.power ? `Power rating: ${p.power}` : null,
    p.battery ? `Battery capacity: ${p.battery}` : null,
    p.weightG ? `Net weight: ${p.weightG} g` : null,
    Object.keys(p.specs).length ? `Specifications: ${Object.entries(p.specs).map(([k, v]) => `${k}: ${v}`).join('; ')}` : null,
    p.description ? `Description: ${p.description.slice(0, 2000)}` : null,
  ];
  return lines.filter(Boolean).join('\n');
}

/** Pull material / power / battery out of free text and specs ("ABS", "10W", "4000mAh"). Best effort; may be null. */
export function extractAttributes(text: string): { material: string | null; power: string | null; battery: string | null } {
  const material = text.match(/\b(ABS|PP|PC|PET|PVC|TPU|silicone|stainless steel|aluminium|aluminum|glass|ceramic|wood|bamboo|cotton|polyester|nylon)\b/i)?.[0] ?? null;
  const power = text.match(/\b\d+(?:\.\d+)?\s?W\b/)?.[0] ?? null;
  const battery = text.match(/\b\d{3,6}\s?mAh\b/i)?.[0] ?? null;
  return { material, power, battery };
}

/**
 * Merge the three sources in priority order (Sourcing ≥ 6 digits → used-before on attested items → model), keep each
 * 6-digit root once, keep only codes that exist in the HS 2022 table, at most 3, never padded.
 */
export function mergeCandidates(
  sources: {
    sourcing?: { code: string } | null;
    history?: { code: string; products: number }[];
    model?: ModelCandidate[];
  },
  nomenclature: Nomenclature,
): { candidates: Omit<HsCandidate, 'duties'>[]; dropped: string[] } {
  const out: Omit<HsCandidate, 'duties'>[] = [];
  const dropped: string[] = [];
  const add = (code6: string, c: Omit<HsCandidate, 'duties' | 'code' | 'heading' | 'subheading'>) => {
    if (out.length >= 3 || out.some((o) => o.code === code6)) return;
    const sub = nomenclature(code6);
    if (!sub) { dropped.push(`${code6} is not an HS 2022 subheading`); return; }
    out.push({ code: code6, heading: nomenclature(code6.slice(0, 4)), subheading: sub, ...c });
  };
  const s = digits(sources.sourcing?.code);
  if (s.length >= 6) {
    const m = sources.model?.find((x) => digits(x.code).slice(0, 6) === s.slice(0, 6));
    add(s.slice(0, 6), {
      reason: m?.reason ?? 'The linked Sourcing item already carries this subheading.',
      confidence: m?.confidence ?? 'medium', question: m?.question ?? null, source: 'sourcing', source_label: 'from Sourcing',
    });
  }
  for (const h of sources.history ?? []) {
    const code = digits(h.code).slice(0, 6);
    if (code.length < 6) continue;
    const m = sources.model?.find((x) => digits(x.code).slice(0, 6) === code);
    add(code, {
      reason: m?.reason ?? `Attested before on ${h.products} similar product${h.products === 1 ? '' : 's'} in this category.`,
      confidence: m?.confidence ?? 'medium', question: m?.question ?? null, source: 'history',
      source_label: `used before on ${h.products} product${h.products === 1 ? '' : 's'}`,
    });
  }
  for (const m of sources.model ?? []) {
    const raw = digits(m.code);
    if (raw.length < 6) { dropped.push(`${m.code} is shorter than 6 digits`); continue; }
    // national digits from a model are invented: keep only the shared 6-digit root, and say so
    if (raw.length > 6) dropped.push(`national digits of ${m.code} (only the 6-digit root ${raw.slice(0, 6)} is used)`);
    add(raw.slice(0, 6), { reason: m.reason, confidence: m.confidence, question: m.question || null, source: 'model', source_label: 'AI suggestion' });
  }
  return { candidates: out, dropped };
}

/**
 * Per destination: the 6-digit root is shared; a national extension is shown only where the duty table has an entry of
 * 8+ digits starting with the root, with its duty. Otherwise "6-digit root only — confirm the national subheading".
 */
export function dutiesFor(code6: string, countries: string[], entries: { country: string; hs_prefix: string | null; duty_bp: number | null }[]): Duty[] {
  return countries.map((country) => {
    const mine = entries.filter((e) => e.country === country);
    const ext = mine.filter((e) => e.hs_prefix && digits(e.hs_prefix).length >= 8 && digits(e.hs_prefix).startsWith(code6));
    if (ext.length === 1) return { country, code: digits(ext[0].hs_prefix), extension: true, duty_bp: ext[0].duty_bp, note: null };
    // most specific prefix that the 6-digit root falls under (incl. a country-wide default)
    const covering = mine
      .filter((e) => !e.hs_prefix || (digits(e.hs_prefix).length <= 6 && code6.startsWith(digits(e.hs_prefix))))
      .sort((a, b) => digits(b.hs_prefix).length - digits(a.hs_prefix).length)[0];
    return {
      country, code: code6, extension: false, duty_bp: covering?.duty_bp ?? null,
      note: ext.length > 1
        ? `6-digit root only — ${ext.length} national subheadings exist for ${country}; confirm which applies`
        : `6-digit root only — confirm the national subheading for ${country}`,
    };
  });
}

/** Owner-review rule (mirrors ds_hs_accept_suggestion): a pick with LOWER confidence than the best AND LOWER duty. */
export function needsOwnerReview(cands: Pick<HsCandidate, 'confidence' | 'duties'>[], index: number): boolean {
  const rank = (c: Confidence) => (c === 'high' ? 3 : c === 'medium' ? 2 : 1);
  const top = cands.reduce((b, c, i) => (rank(c.confidence) > rank(cands[b].confidence) ? i : b), 0);
  const minDuty = (c: Pick<HsCandidate, 'duties'>) => {
    const d = c.duties.map((x) => x.duty_bp).filter((x): x is number => x != null);
    return d.length ? Math.min(...d) : null;
  };
  const picked = cands[index];
  const pd = minDuty(picked);
  const td = minDuty(cands[top]);
  return rank(picked.confidence) < rank(cands[top].confidence) && pd != null && td != null && pd < td;
}

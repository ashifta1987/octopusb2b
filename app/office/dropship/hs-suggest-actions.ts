'use server';
// AI-suggested HS codes on the dropship product form. Runs only when a person presses "Suggest codes" (never on load).
// Sources in priority order: the linked Sourcing item's code (if ≥ 6 digits) → codes attested before on similar products
// → the model (text + the product photo), called only when the cheaper sources give fewer than 3 candidates.
// Every run is stored (hs_suggestion_runs) with all candidates, model + version and prompt version. Accepting a
// candidate records who/when/rank/confidence and may raise an owner-review flag; it never ticks "I checked this HS code
// against the tariff" and never writes the product — the form only fills the HS field, which a person then saves.
import { z } from 'zod';
import { requireDropshipStaff } from '@/lib/dropship-staff';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { logIntegration } from '@/lib/adapters/traced';
import { OpenAiAdapter, OpenAiError, type ContentPart } from '@/lib/integrations/openai';
import { openaiCredentials, openaiPrefix } from '@/lib/integrations/openai/credentials';
import {
  HS_SCHEMA, HS_SUGGEST_PROMPT_VERSION, HS_SYSTEM_PROMPT, digits, dutiesFor, extractAttributes, mergeCandidates, productFacts,
  type HsCandidate, type ModelCandidate,
} from '@/lib/hs/suggest';

const Input = z.object({
  productId: z.string().uuid().nullable(),
  supplierProductId: z.string().uuid().nullable(),
  title: z.string().trim().min(3).max(200),
  description: z.string().max(5000),
  specs: z.record(z.string(), z.string()),
  category: z.string().max(120).nullable(),
  images: z.array(z.string().url()).max(10),
  routeCountries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(40),
  weightG: z.number().int().positive().nullable(),
});
export type SuggestInput = z.infer<typeof Input>;
export type SuggestResult = { runId: string; candidates: HsCandidate[]; notes: string[]; model: string | null; promptVersion: string };

export async function suggestHsCodesAction(raw: SuggestInput): Promise<{ ok: true; data: SuggestResult } | { ok: false; error: string }> {
  const staff = await requireDropshipStaff(true);
  const parsed = Input.safeParse(raw);
  if (!parsed.success) return { ok: false, error: 'Add a title (and ideally a description and a photo) before asking for codes.' };
  const p = parsed.data;
  const admin = createAdminClient();
  const sb = await createClient();
  const notes: string[] = [];

  // 1. the linked Sourcing item's code (shared item_master), only if it is declarable (≥ 6 digits)
  let sourcing: { code: string } | null = null;
  let sourcingImage: string | null = null;
  let itemId: string | null = null;
  if (p.supplierProductId) {
    const { data: sp } = await admin.from('supplier_products').select('product_id').eq('id', p.supplierProductId).maybeSingle();
    const { data: pr } = sp?.product_id ? await admin.from('products').select('item_id, image_url').eq('id', sp.product_id).maybeSingle() : { data: null };
    sourcingImage = pr?.image_url ?? null;
    itemId = pr?.item_id ? String(pr.item_id) : null;
    const { data: im } = itemId ? await admin.from('item_master').select('hs_code').eq('id', itemId).maybeSingle() : { data: null };
    const code = digits(im?.hs_code);
    if (code.length >= 6) sourcing = { code };
    else if (code.length) notes.push(`Sourcing has only the ${code.length}-digit heading ${code} — not declarable, so it is not offered as a candidate.`);
  }

  // 2. codes attested before on similar products (free)
  const { data: hist } = await sb.rpc('ds_hs_neighbours', { p_title: p.title, p_category: p.category, p_exclude_item: itemId });
  const history = ((hist ?? []) as { code: string; products: number }[]).map((h) => ({ code: h.code, products: Number(h.products) }));

  const lookup = async (codes: string[]) => {
    const wanted = [...new Set(codes.flatMap((c) => [c.slice(0, 4), c.slice(0, 6)]).filter((c) => /^\d{4}(\d{2})?$/.test(c)))];
    const { data } = wanted.length ? await admin.from('hs_nomenclature').select('code, description').in('code', wanted) : { data: [] };
    const m = new Map((data ?? []).map((r) => [r.code as string, r.description as string]));
    return (c: string) => m.get(c) ?? null;
  };

  // 3. the model, only when the cheaper sources give fewer than 3
  let model: ModelCandidate[] = [];
  let modelName: string | null = null;
  let modelVersion: string | null = null;
  const pre = mergeCandidates({ sourcing, history }, await lookup([sourcing?.code ?? '', ...history.map((h) => h.code)].filter(Boolean)));
  if (pre.candidates.length < 3) {
    const { data: integ } = await admin.from('integrations').select('mode, config').eq('code', 'ai').maybeSingle();
    const creds = openaiCredentials(openaiPrefix(integ?.config));
    if (integ?.mode !== 'live') {
      notes.push(`The AI connection is in ${integ?.mode ?? 'an unknown'} mode, so only Sourcing and earlier attested codes are shown.`);
    } else if (!creds) {
      notes.push('The AI connection has no API key on the server, so only Sourcing and earlier attested codes are shown.');
    } else {
      modelName = process.env.HS_AI_MODEL || 'gpt-4.1';
      const attrs = extractAttributes([p.title, p.description, ...Object.entries(p.specs).map(([k, v]) => `${k} ${v}`)].join(' '));
      const user: ContentPart[] = [{ type: 'text', text: productFacts({ ...p, weightG: p.weightG, ...attrs }) }];
      const image = p.images[0] ?? sourcingImage;
      if (image) user.push({ type: 'image_url', image_url: { url: image, detail: 'low' } });
      else notes.push('No product photo was available, so the model judged from text only — physical form may be ambiguous.');
      try {
        const adapter = new OpenAiAdapter({
          apiKey: creds.apiKey, model: modelName,
          onCall: (c) => logIntegration({ code: 'ai', direction: 'out', endpoint: c.endpoint, status: c.status, summary: `${c.summary} (HS suggestion)`, durationMs: c.durationMs }),
        });
        const r = await adapter.jsonCompletion<{ candidates: ModelCandidate[]; cannot_suggest_reason: string | null }>({
          system: HS_SYSTEM_PROMPT, user, schemaName: 'hs_candidates', schema: HS_SCHEMA as unknown as Record<string, unknown>,
        });
        model = r.data.candidates ?? [];
        modelVersion = r.modelVersion;
        if (r.data.cannot_suggest_reason) notes.push(`The model returned fewer candidates: ${r.data.cannot_suggest_reason}`);
      } catch (e) {
        notes.push(e instanceof OpenAiError ? e.message : 'The AI service could not be reached.');
      }
    }
  }

  const nom = await lookup([sourcing?.code ?? '', ...history.map((h) => h.code), ...model.map((m) => digits(m.code))].filter(Boolean));
  const merged = mergeCandidates({ sourcing, history, model }, nom);
  for (const d of merged.dropped) notes.push(`Left out: ${d}.`);
  if (merged.candidates.length < 3) notes.push(`Only ${merged.candidates.length} plausible candidate${merged.candidates.length === 1 ? '' : 's'} — not padded to 3.`);

  // duty per active route country (active duty table)
  const { data: ver } = await admin.from('duty_rate_versions').select('id').eq('status', 'active').limit(1).maybeSingle();
  const { data: entries } = ver?.id && p.routeCountries.length
    ? await admin.from('duty_rate_entries').select('country, hs_prefix, duty_bp').eq('version_id', ver.id).in('country', p.routeCountries)
    : { data: [] };
  const candidates: HsCandidate[] = merged.candidates.map((c) => ({
    ...c,
    duties: dutiesFor(c.code, p.routeCountries, ((entries ?? []) as { country: string; hs_prefix: string | null; duty_bp: number | null }[]).map((e) => ({ ...e, country: String(e.country).trim() }))),
  }));

  const { data: run, error } = await admin.from('hs_suggestion_runs').insert({
    product_id: p.productId, item_id: itemId, candidates, prompt_version: HS_SUGGEST_PROMPT_VERSION,
    model: modelName, model_version: modelVersion, created_by: staff.session.userId,
    sources: [sourcing ? 'sourcing' : null, history.length ? 'history' : null, model.length ? 'model' : null].filter(Boolean),
    input_summary: { title: p.title, category: p.category, image: Boolean(p.images[0] ?? sourcingImage), routes: p.routeCountries, notes },
  }).select('id').single();
  if (error) return { ok: false, error: `Could not record the suggestion: ${error.message}` };
  return { ok: true, data: { runId: run.id as string, candidates, notes, model: modelVersion ?? modelName, promptVersion: HS_SUGGEST_PROMPT_VERSION } };
}

/** "Use this code" — a named user accepts one candidate. Fills the HS field only; the attestation tick is untouched. */
export async function acceptHsSuggestionAction(runId: string, index: number): Promise<{ ok: true; code: string; ownerFlag: boolean; reason: string | null } | { ok: false; error: string }> {
  await requireDropshipStaff(true);
  if (!z.string().uuid().safeParse(runId).success || !Number.isInteger(index)) return { ok: false, error: 'Unknown suggestion.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('ds_hs_accept_suggestion', { p_run: runId, p_index: index });
  if (error) return { ok: false, error: error.message.replace(/^[A-Z_]+:\s*/, '') };
  const d = data as { code: string; owner_flag: boolean; reason: string | null };
  return { ok: true, code: digits(d.code), ownerFlag: d.owner_flag, reason: d.reason };
}

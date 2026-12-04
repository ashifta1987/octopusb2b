import 'server-only';
import { getCarrierAdapter } from '@/lib/carriers';
import { CARRIER_NAME, type CarrierCode, type QuoteOption, type QuoteRequest } from '@/lib/carriers/types';

/**
 * Logistics quotes (1 Dec backend review: POST /api/logistics/quotes). For every capable LIVE carrier account: ask the carrier's
 * live API (adapter.quote) in parallel with a short timeout; if a carrier has no live quote, errors or times out, fall back to our
 * rate cards (quote_carrier_rates) and mark those options source 'rate_card'. Carrier-neutral: no carrier name appears here in a
 * condition — capability is "does the adapter have quote()".
 *
 * Never blocks on a slow carrier (LIVE_TIMEOUT_MS), caches live answers per account + lane + 100 g band + size + goods type for
 * CACHE_TTL_MS, and every outbound carrier call is logged to integration_logs through the adapter's onCall hook.
 * Sandbox accounts are never asked: a sandbox price must never reach a customer-facing response.
 */
export const LIVE_TIMEOUT_MS = 4_000;
export const CACHE_TTL_MS = 5 * 60_000;

export type QuoteAccount = { id: string; carrier: CarrierCode; name: string; mode: 'sandbox' | 'live'; credential_env: string | null };
export type QuoteService = { account_id: string; code: string; name: string; max_weight_g: number | null; accepts_battery: boolean; accepts_liquid: boolean; accepts_magnet: boolean | null };
export type RateCardRow = { carrier_service_code: string; service_label: string; price_cents: number | string; days_min: number | null; days_max: number | null };

/**
 * The carrier's own amount stays in priceMinor / currency, NEVER changed. `comparable` is the same price converted to the
 * reporting currency, with the FX rate id that priced it (null id = no conversion needed). `comparable` is null when no FX
 * rate is available: a missing comparison is recoverable, a guessed one is not.
 */
export type Comparable = { amountMinor: number; currency: string; fxRateId: string | null };
export type QuoteResultOption = QuoteOption & { carrier: string; accountId: string; comparable: Comparable | null };
/** units of `to` per 1 unit of `from`, and the id of the stored rate it came from */
export type FxRate = { rate: number; fxRateId: string | null };
export type QuoteResult = { options: QuoteResultOption[]; notes: string[]; reportingCurrency: string };

export type QuoteDeps = {
  accounts: () => Promise<QuoteAccount[]>;
  services: (accountIds: string[]) => Promise<QuoteService[]>;
  rateCards: (carrier: CarrierCode, req: QuoteRequest) => Promise<RateCardRow[]>;
  /** the reporting currency comparable amounts are converted into */
  reportingCurrency?: () => Promise<string>;
  /** a stored FX rate from → to, or null when none is available (never a guess) */
  fx?: (from: string, to: string) => Promise<FxRate | null>;
  log: (row: { integration_code: string; direction: 'out'; status: number; endpoint: string; duration_ms: number; summary: string }) => Promise<void>;
  /** injectable for tests */
  adapterFor?: typeof getCarrierAdapter;
  now?: () => number;
};

const cache = new Map<string, { at: number; options: QuoteOption[] }>();
export function clearQuoteCache() {
  cache.clear();
}

export function cacheKey(accountId: string, r: QuoteRequest): string {
  const band = Math.ceil(r.weightG / 100);
  const dims = [r.lengthCm, r.widthCm, r.heightCm].map((d) => (d ? Math.ceil(d) : 0)).join('x');
  const goods = `${r.battery ? 'b' : ''}${r.liquid ? 'l' : ''}${r.magnet ? 'm' : ''}`;
  return [accountId, r.country.toUpperCase(), (r.postcode ?? '').trim().toUpperCase(), band, dims, goods].join('|');
}

/** Can this configured service carry these goods at this weight? (no configured services = no restriction) */
function serviceFits(s: QuoteService, r: QuoteRequest): boolean {
  if (s.max_weight_g != null && r.weightG > s.max_weight_g) return false;
  if (r.battery && !s.accepts_battery) return false;
  if (r.liquid && !s.accepts_liquid) return false;
  if (r.magnet && s.accepts_magnet === false) return false;
  return true;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export async function getLogisticsQuotes(req: QuoteRequest, deps: QuoteDeps): Promise<QuoteResult> {
  const now = deps.now ?? Date.now;
  const adapterFor = deps.adapterFor ?? getCarrierAdapter;
  const accounts = (await deps.accounts()).filter((a) => a.mode === 'live');
  const notes: string[] = [];
  if (accounts.length === 0) notes.push('No live carrier account is set up yet.');
  const services = accounts.length ? await deps.services(accounts.map((a) => a.id)) : [];

  const perAccount = await Promise.all(accounts.map(async (a): Promise<QuoteResultOption[]> => {
    const display = CARRIER_NAME[a.carrier] ?? a.carrier;
    const mine = services.filter((s) => s.account_id === a.id);
    // Configured services decide which carrier products we offer and what they are called; none configured = all offered.
    const offer = (o: QuoteOption) => {
      if (mine.length === 0) return o;
      const s = mine.find((x) => x.code === o.serviceCode);
      return s && serviceFits(s, req) ? { ...o, serviceName: s.name } : null;
    };
    const tag = (o: QuoteOption): QuoteResultOption => ({ ...o, carrier: display, accountId: a.id, comparable: null });

    let live: QuoteOption[] | null = null;
    const key = cacheKey(a.id, req);
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_TTL_MS) live = hit.options;
    else {
      try {
        const adapter = adapterFor({ carrier: a.carrier, mode: a.mode, credentialEnv: a.credential_env }, {
          onCall: (c) => deps.log({
            integration_code: a.carrier, direction: 'out', status: c.status, endpoint: c.endpoint, duration_ms: c.durationMs,
            summary: `quote ${req.country.toUpperCase()} ${req.weightG} g${c.error ? ` · ${c.error}` : ''}`.slice(0, 300),
          }),
        });
        if (adapter.quote) {
          live = await withTimeout(adapter.quote(req, { timeoutMs: LIVE_TIMEOUT_MS }), LIVE_TIMEOUT_MS + 500);
          cache.set(key, { at: now(), options: live });
        }
      } catch (e) {
        notes.push(`${display} (${a.name}): live price unavailable (${e instanceof Error && e.message === 'timeout' ? 'timed out' : 'carrier error'}); rate card used.`);
        live = null;
      }
    }
    const liveOffered = (live ?? []).map(offer).filter((o): o is QuoteOption => o !== null);
    if (liveOffered.length) return liveOffered.map(tag);

    // Fallback: our own rate cards for this carrier (USD cents). Rate cards are curated separately from the account's
    // services, so they are not filtered by them. NOTE: quote_carrier_rates prices by actual weight only (no box size).
    const cards = await deps.rateCards(a.carrier, req).catch(() => [] as RateCardRow[]);
    return cards
      .map((c): QuoteOption => ({
        serviceCode: c.carrier_service_code, serviceName: c.service_label, priceMinor: Number(c.price_cents), currency: 'USD',
        source: 'rate_card', daysMin: c.days_min, daysMax: c.days_max,
      }))
      .map(tag);
  }));

  const reporting = ((await deps.reportingCurrency?.()) ?? 'USD').toUpperCase();
  const rates = new Map<string, Promise<FxRate | null>>();
  const rateFor = (from: string) => {
    if (from === reporting) return Promise.resolve<FxRate | null>({ rate: 1, fxRateId: null });
    if (!rates.has(from)) rates.set(from, (deps.fx?.(from, reporting) ?? Promise.resolve(null)).catch(() => null));
    return rates.get(from)!;
  };
  const options: QuoteResultOption[] = [];
  for (const o of perAccount.flat()) {
    const fx = await rateFor(o.currency.toUpperCase());
    const ok = fx && Number.isFinite(fx.rate) && fx.rate > 0;
    options.push({ ...o, comparable: ok ? { amountMinor: Math.round(o.priceMinor * fx.rate), currency: reporting, fxRateId: fx.fxRateId } : null });
  }
  const missing = [...new Set(options.filter((o) => !o.comparable).map((o) => o.currency))];
  if (missing.length) notes.push(`No exchange rate from ${missing.join(', ')} to ${reporting}: those options are shown in their own currency only.`);
  if (accounts.length && options.length === 0) notes.push('No price for this destination and weight: no live price and no rate card.');
  return { options, notes, reportingCurrency: reporting };
}

type SbRead = {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
  from: (t: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
};

/** The platform's reporting currency (site_settings.platform_currency), USD when unset. */
export function reportingCurrencyVia(sb: SbRead): () => Promise<string> {
  return async () => {
    const { data } = await sb.from('site_settings').select('value').eq('key', 'platform_currency').maybeSingle();
    const v = typeof data?.value === 'string' ? data.value.toUpperCase() : 'USD';
    return /^[A-Z]{3}$/.test(v) ? v : 'USD';
  };
}

/**
 * Stored FX rates only (never fetched here, never hardcoded):
 *   USD ⇄ CNY — the approved rate: current_fx_rate_id() → fx_rates (CNY per 1 USD; set with set_fx_rate)
 *   USD ⇄ other — the latest dropship_fx_rates row for that currency (units per 1 USD; recorded with ds_record_fx_rate / ECB)
 * Neither side USD → null (two legs would mean two rates; not guessed).
 */
export function fxVia(sb: SbRead): (from: string, to: string) => Promise<FxRate | null> {
  const perUsd = async (cur: string): Promise<{ perUsd: number; id: string } | null> => {
    if (cur === 'CNY') {
      const { data: id } = await sb.rpc('current_fx_rate_id');
      if (!id) return null;
      const { data } = await sb.from('fx_rates').select('id, rate').eq('id', id as string).maybeSingle();
      return data ? { perUsd: Number(data.rate), id: String(data.id) } : null;
    }
    const { data } = await sb.from('dropship_fx_rates').select('id, rate_per_usd, effective_from').eq('currency', cur)
      .lte('effective_from', new Date().toISOString()).order('effective_from', { ascending: false }).limit(1).maybeSingle();
    return data ? { perUsd: Number(data.rate_per_usd), id: String(data.id) } : null;
  };
  return async (from, to) => {
    const f = from.toUpperCase();
    const t = to.toUpperCase();
    if (f === t) return { rate: 1, fxRateId: null };
    if (f !== 'USD' && t !== 'USD') return null;
    const other = await perUsd(f === 'USD' ? t : f);
    if (!other || !(other.perUsd > 0)) return null;
    return { rate: f === 'USD' ? other.perUsd : 1 / other.perUsd, fxRateId: other.id };
  };
}

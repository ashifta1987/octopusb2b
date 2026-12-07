import 'server-only';
import { getCarrierAdapter } from '@/lib/carriers';
import { CARRIER_NAME, CarrierError, type CarrierCode, type QuoteOption, type QuoteRequest } from '@/lib/carriers/types';

/**
 * Logistics quotes (1 Dec backend review: POST /api/logistics/quotes). For every capable LIVE carrier account: ask the carrier's
 * live API (adapter.quote) in parallel with a short timeout; if a carrier has no live quote, errors or times out, fall back to our
 * rate cards (quote_carrier_rates) and mark those options source 'rate_card'. Carrier-neutral: no carrier name appears here in a
 * condition — capability is "does the adapter have quote()".
 *
 * Never blocks on a slow carrier (live budget: site setting LIVE_TIMEOUT_SETTING, else LIVE_TIMEOUT_MS), caches live answers per
 * account + lane + 100 g band + size + goods type for CACHE_TTL_MS, and every outbound carrier call is logged to integration_logs
 * through the adapter's onCall hook — with the carrier's own refusal code and message when it refuses.
 * Sandbox accounts are never asked: a sandbox price must never reach a customer-facing response.
 */
/**
 * Live-quote budget when the site setting is absent. MEASURED 7 Dec 2026 from the deployed region (bom1), live YunExpress FS01,
 * GET /v1/price-trial/get, integration_logs.duration_ms: 26 priced calls 09:58–10:00 UTC — min 633, p50 1,405, p95 3,147,
 * max 3,806 ms (US slowest, 14–15 products per answer). The same endpoint had a multi-minute slow period at 09:34–09:37 UTC
 * the same day: eleven calls aborted at the old 4,000 ms budget. 9,000 ms ≈ 2.9 × p95 survives such a period; when the next
 * one is longer, raise LIVE_TIMEOUT_SETTING instead of shipping a deploy.
 */
export const LIVE_TIMEOUT_MS = 9_000;
/** site_settings key that overrides LIVE_TIMEOUT_MS without a deploy (migration 340). Whole milliseconds. */
export const LIVE_TIMEOUT_SETTING = 'logistics.live_quote_timeout_ms';
/** A setting outside these bounds is ignored (LIVE_TIMEOUT_MS is used): below, nothing could answer; above, the adapter's own
 *  25 s per-call ceiling and the staff member's patience. */
export const LIVE_TIMEOUT_MIN_MS = 1_000;
export const LIVE_TIMEOUT_MAX_MS = 20_000;
/** The outer guard sits this far above the live budget, so the adapter's own abort always fires first and its reason survives. */
export const OUTER_GUARD_MARGIN_MS = 500;
export const CACHE_TTL_MS = 5 * 60_000;

/** The live-quote budget from the site setting's raw value (number or numeric string), else LIVE_TIMEOUT_MS. */
export function resolveLiveTimeoutMs(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= LIVE_TIMEOUT_MIN_MS && n <= LIVE_TIMEOUT_MAX_MS ? n : LIVE_TIMEOUT_MS;
}

/** Why a carrier gave no live price, in the same words as its integration_logs row. Carrier-neutral. */
export function liveFailureReason(e: unknown, outerGuardMs: number): string {
  if (e instanceof CarrierError) {
    if (e.detail?.timedOutMs != null) return `no answer (timed out after ${e.detail.timedOutMs} ms)`;
    if (e.detail?.carrierCode || e.detail?.carrierMessage) {
      return `refused${e.detail.carrierCode ? ` (${e.detail.carrierCode})` : ''}: ${(e.detail.carrierMessage ?? '').slice(0, 120)}`;
    }
    if (e.code === 'CARRIER_UNREACHABLE') return 'no answer (connection failed)';
    return e.message.slice(0, 160);
  }
  if (e instanceof Error && e.message === 'timeout') return `no answer (timed out after ${outerGuardMs} ms)`;
  return 'carrier error';
}

export type QuoteAccount = { id: string; carrier: CarrierCode; name: string; mode: 'sandbox' | 'live'; credential_env: string | null };
export type QuoteService = { account_id: string; code: string; name: string; max_weight_g: number | null; accepts_battery: boolean; accepts_liquid: boolean; accepts_magnet: boolean | null };
export type RateCardRow = { carrier_service_code: string; service_label: string; price_cents: number | string; days_min: number | null; days_max: number | null };

export type QuoteResultOption = QuoteOption & { carrier: string; accountId: string };
export type QuoteResult = { options: QuoteResultOption[]; notes: string[] };

export type QuoteDeps = {
  accounts: () => Promise<QuoteAccount[]>;
  services: (accountIds: string[]) => Promise<QuoteService[]>;
  rateCards: (carrier: CarrierCode, req: QuoteRequest) => Promise<RateCardRow[]>;
  log: (row: { integration_code: string; direction: 'out'; status: number; endpoint: string; duration_ms: number; summary: string }) => Promise<void>;
  /** Raw value of the LIVE_TIMEOUT_SETTING site setting (null/undefined when absent); read once per request. */
  liveTimeoutSetting?: () => Promise<unknown>;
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
  const budgetMs = accounts.length && deps.liveTimeoutSetting
    ? resolveLiveTimeoutMs(await deps.liveTimeoutSetting().catch(() => null))
    : LIVE_TIMEOUT_MS;
  const outerGuardMs = budgetMs + OUTER_GUARD_MARGIN_MS;

  const perAccount = await Promise.all(accounts.map(async (a): Promise<QuoteResultOption[]> => {
    const display = CARRIER_NAME[a.carrier] ?? a.carrier;
    const mine = services.filter((s) => s.account_id === a.id);
    // Configured services decide which carrier products we offer and what they are called; none configured = all offered.
    const offer = (o: QuoteOption) => {
      if (mine.length === 0) return o;
      const s = mine.find((x) => x.code === o.serviceCode);
      return s && serviceFits(s, req) ? { ...o, serviceName: s.name } : null;
    };
    const tag = (o: QuoteOption): QuoteResultOption => ({ ...o, carrier: display, accountId: a.id });

    let live: QuoteOption[] | null = null;
    let why: string | null = null;
    const key = cacheKey(a.id, req);
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_TTL_MS) live = hit.options;
    else {
      try {
        const adapter = adapterFor({ carrier: a.carrier, mode: a.mode, credentialEnv: a.credential_env }, {
          onCall: (c) => deps.log({
            integration_code: a.carrier, direction: 'out', status: c.status, endpoint: c.endpoint, duration_ms: c.durationMs,
            summary: `quote ${req.country.toUpperCase()} ${req.weightG} g${req.battery ? ' battery' : ''}${c.outcome ? ` · ${c.outcome}` : c.error ? ` · ${c.error}` : ''}`.slice(0, 300),
          }),
        });
        if (adapter.quote) {
          live = await withTimeout(adapter.quote(req, { timeoutMs: budgetMs }), outerGuardMs);
          cache.set(key, { at: now(), options: live });
        }
      } catch (e) {
        why = `live price unavailable: ${liveFailureReason(e, outerGuardMs)}`;
        live = null;
      }
    }
    if (live && live.length === 0) why = 'no price for this lane';
    const liveOffered = (live ?? []).map(offer).filter((o): o is QuoteOption => o !== null);
    if (liveOffered.length) return liveOffered.map(tag);
    if (live && live.length > 0) why = `priced ${live.length} carrier product${live.length === 1 ? '' : 's'}, none of them a configured service that fits this parcel`;

    // Fallback: our own rate cards for this carrier (USD cents). Rate cards are curated separately from the account's
    // services, so they are not filtered by them. Priced on BILLABLE weight: the card's own volumetric divisor turns the
    // box size into a box weight (migration 288, rateCardsVia below), so a light bulky parcel is not underpriced here.
    const cards = await deps.rateCards(a.carrier, req).catch(() => [] as RateCardRow[]);
    if (why) notes.push(`${display} (${a.name}): ${why}${cards.length ? '; rate card used' : ''}.`);
    return cards
      .map((c): QuoteOption => ({
        serviceCode: c.carrier_service_code, serviceName: c.service_label, priceMinor: Number(c.price_cents), currency: 'USD',
        source: 'rate_card', daysMin: c.days_min, daysMax: c.days_max,
      }))
      .map(tag);
  }));

  const options = perAccount.flat();
  if (accounts.length && options.length === 0) notes.push('No price for this destination and weight: no live price and no rate card.');
  return { options, notes };
}

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

/** Rate cards on billable weight (actual vs box weight by each card's volumetric divisor) — quote_carrier_rates_boxed, migration 288. */
export function rateCardsVia(sb: RpcClient): QuoteDeps['rateCards'] {
  return async (carrier, r) => {
    const { data, error } = await sb.rpc('quote_carrier_rates_boxed', {
      p_carrier_code: carrier, p_country: r.country, p_weight_g: r.weightG, p_parcels: 1,
      p_length_cm: r.lengthCm ?? null, p_width_cm: r.widthCm ?? null, p_height_cm: r.heightCm ?? null,
    });
    if (error) throw new Error(error.message);
    return (data ?? []) as RateCardRow[];
  };
}

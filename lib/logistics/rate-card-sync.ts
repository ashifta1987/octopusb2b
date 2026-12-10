import 'server-only';
import { getCarrierAdapter } from '@/lib/carriers';
import { type CarrierCode, type QuoteOption } from '@/lib/carriers/types';
import { fitRateCard, type RateSample } from './rate-card-fit';

/**
 * Rate card sync — asks every live carrier what it charges on our lanes and works out the card that would fit.
 *
 * IT PROPOSES NOTHING AND PUBLISHES NOTHING. shipping_rate_cards decide what merchants pay, so a card reaches them
 * only through save_rate_card_import (a named person proposes) → approve_rate_card_import (a DIFFERENT person, which
 * rate_card_imports_two_person enforces in the database) → publish_shipping_rate_card. save_rate_card_import refuses a
 * caller with no auth.uid(), so this job could not propose even if it tried. What it does is the part a person should
 * not be doing by hand: ask the carrier at a spread of weights, convert the answers to USD, fit the line, and say how
 * far off the line sits. A person reads that and decides.
 *
 * Carrier-neutral (CLAUDE.md rule 1): the only test applied to a carrier is "does its adapter have quote()". No
 * partner name appears in a condition here. Sandbox accounts are skipped — a sandbox price must never become a card.
 */

/** Where we ask the carrier for a price. Spread wide enough to separate the base charge from the per-weight charge,
 *  and to show whether the carrier's curve is a line at all over the range a dropship parcel lives in. */
export const SAMPLE_WEIGHTS_G = [100, 250, 500, 1000, 2000, 3000, 5000] as const;

/** Wall-clock budget for one run. Past it the run stops where it is and is recorded as 'partial' — a short record of
 *  real lanes beats a long one that never finishes. The ceiling is set by the cron route's own maxDuration (60 s), with
 *  room left to write the run and its log row; raising it means raising maxDuration in app/api/cron/[job]/route.ts too. */
export const RUN_BUDGET_MS = 45_000;
export const RUN_BUDGET_MIN_MS = 5_000;
export const RUN_BUDGET_MAX_MS = 50_000;
/** Each quote gets this long before we move on; the adapter aborts itself and the reason reaches integration_logs. */
export const QUOTE_TIMEOUT_MS = 12_000;
/** Lanes per run. More than this and a run cannot finish inside the budget, so the rest wait for the next one. */
export const MAX_COUNTRIES = 12;

export type SyncAccount = { id: string; carrier: CarrierCode; name: string; mode: 'sandbox' | 'live'; credential_env: string | null };

export type SyncCandidate = {
  carrier_code: string;
  carrier_account_id: string;
  country: string;
  carrier_service_code: string;
  service_label: string;
  /** Deliberately null: which of economy / standard / express a carrier service is sold as is a promise Octopus makes
   *  to a merchant, so a person sets it when proposing. The job never guesses it. */
  method: null;
  base_cents: number;
  per_100g_cents: number;
  step_g: number;
  days_min: number | null;
  days_max: number | null;
  /** Every answer behind the fit: the carrier's own figure and currency, and the USD cents it converted to. */
  samples: { weight_g: number; price_minor: number; currency: string; usd_cents: number }[];
  /** The conversion used, so an approver can check it rather than trust it. */
  fx: { currency: string; usd_cents_per_minor_unit: number } | null;
  max_over_cents: number;
  max_over_pct: number;
  max_sampled_weight_g: number;
};

export type SyncRun = {
  started_at: string;
  status: 'ok' | 'partial' | 'failed';
  carrier_code: string | null;
  carrier_account_id: string | null;
  countries: string[];
  weights_g: number[];
  candidates: SyncCandidate[];
  notes: string[];
  error: string | null;
};

export type SyncDeps = {
  accounts: () => Promise<SyncAccount[]>;
  /** Lanes worth pricing: the countries merchants can sell to, plus any that already have a card. */
  countries: () => Promise<string[]>;
  /** USD cents for one minor-unit amount in a currency. One call per currency; the rate is kept on the run. */
  usdCentsPerMinorUnit: (currency: string) => Promise<number | null>;
  log: (row: { integration_code: string; direction: 'out'; status: number; endpoint: string; duration_ms: number; summary: string }) => Promise<void>;
  record: (run: SyncRun) => Promise<string>;
  adapterFor?: typeof getCarrierAdapter;
  now?: () => number;
  budgetMs?: number;
};

export type SyncResult = { runs: { id: string; carrier: string; account: string; status: SyncRun['status']; candidates: number; notes: number }[] };

function groupByService(byWeight: { weightG: number; options: QuoteOption[] }[]) {
  const out = new Map<string, { label: string; currency: string; daysMin: number | null; daysMax: number | null; mixedCurrency: boolean; points: { weightG: number; minor: number }[] }>();
  for (const { weightG, options } of byWeight) {
    for (const o of options) {
      if (o.source !== 'live' || !Number.isFinite(o.priceMinor)) continue;
      const g = out.get(o.serviceCode);
      if (!g) {
        out.set(o.serviceCode, {
          label: o.serviceName || o.serviceCode, currency: o.currency,
          daysMin: o.daysMin ?? null, daysMax: o.daysMax ?? null, mixedCurrency: false,
          points: [{ weightG, minor: o.priceMinor }],
        });
      } else {
        // Never fit a line through two currencies: drop the service rather than add francs to yuan.
        if (g.currency !== o.currency) g.mixedCurrency = true;
        g.points.push({ weightG, minor: o.priceMinor });
      }
    }
  }
  return out;
}

export async function syncRateCards(deps: SyncDeps): Promise<SyncResult> {
  const now = deps.now ?? Date.now;
  const adapterFor = deps.adapterFor ?? getCarrierAdapter;
  const budgetMs = Math.min(Math.max(deps.budgetMs ?? RUN_BUDGET_MS, RUN_BUDGET_MIN_MS), RUN_BUDGET_MAX_MS);
  const deadline = now() + budgetMs;

  const [allAccounts, allCountries] = await Promise.all([deps.accounts(), deps.countries()]);
  const countries = [...new Set(allCountries.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)))]
    .sort()
    .slice(0, MAX_COUNTRIES);

  const fxCache = new Map<string, number | null>();
  const usdRate = async (currency: string) => {
    if (!fxCache.has(currency)) fxCache.set(currency, await deps.usdCentsPerMinorUnit(currency));
    return fxCache.get(currency) ?? null;
  };

  const runs: SyncResult['runs'] = [];
  for (const account of allAccounts) {
    // A sandbox price must never reach a merchant, so it must never become a card either.
    if (account.mode !== 'live') continue;
    const startedAt = new Date(now()).toISOString();
    // Rule 4: every outbound carrier call lands in integration_logs, with the carrier's own words when it refuses.
    const adapter = adapterFor(
      { carrier: account.carrier, mode: account.mode, credentialEnv: account.credential_env },
      {
        onCall: (c) => deps.log({
          integration_code: account.carrier, direction: 'out', status: c.status, endpoint: c.endpoint,
          duration_ms: c.durationMs,
          summary: `rate-card-sync ${c.outcome ?? c.error ?? ''}`.trim().slice(0, 300),
        }),
      },
    );
    if (typeof adapter.quote !== 'function') continue;

    const notes: string[] = [];
    const candidates: SyncCandidate[] = [];
    const done: string[] = [];
    let status: SyncRun['status'] = 'ok';
    let error: string | null = null;

    try {
      for (const country of countries) {
        if (now() >= deadline) {
          status = 'partial';
          notes.push(`Stopped after ${done.length} of ${countries.length} countries: the ${Math.round(budgetMs / 1000)} s budget ran out.`);
          break;
        }
        const byWeight: { weightG: number; options: QuoteOption[] }[] = [];
        for (const weightG of SAMPLE_WEIGHTS_G) {
          if (now() >= deadline) break;
          try {
            // No box size on purpose: we want the carrier's price against ACTUAL weight. Our own card carries the
            // volumetric rule (volumetric_divisor), and applying it at both ends would charge for the air twice.
            const options = await adapter.quote!({ country, weightG }, { timeoutMs: QUOTE_TIMEOUT_MS });
            byWeight.push({ weightG, options });
          } catch (e) {
            notes.push(`${country} at ${weightG} g: ${e instanceof Error ? e.message.slice(0, 160) : 'carrier error'}`);
            status = status === 'ok' ? 'partial' : status;
          }
        }
        done.push(country);

        const services = groupByService(byWeight);
        if (services.size === 0) {
          notes.push(`${country}: the carrier priced nothing at any sampled weight.`);
          continue;
        }
        for (const [code, g] of services) {
          if (g.mixedCurrency) {
            notes.push(`${country} ${code}: the carrier answered in more than one currency, so no card was fitted.`);
            continue;
          }
          const rate = await usdRate(g.currency);
          if (rate == null) {
            notes.push(`${country} ${code}: no exchange rate for ${g.currency}, so no card was fitted.`);
            status = status === 'ok' ? 'partial' : status;
            continue;
          }
          const samples: RateSample[] = g.points.map((p) => ({ weightG: p.weightG, priceCents: Math.round(p.minor * rate) }));
          const fit = fitRateCard(samples);
          if (!fit.ok) {
            notes.push(`${country} ${code}: ${fit.reason}`);
            continue;
          }
          candidates.push({
            carrier_code: account.carrier,
            carrier_account_id: account.id,
            country,
            carrier_service_code: code,
            service_label: g.label,
            method: null,
            base_cents: fit.baseCents,
            per_100g_cents: fit.per100gCents,
            step_g: fit.stepG,
            days_min: g.daysMin,
            days_max: g.daysMax,
            samples: g.points.map((p) => ({ weight_g: p.weightG, price_minor: p.minor, currency: g.currency, usd_cents: Math.round(p.minor * rate) })),
            fx: { currency: g.currency, usd_cents_per_minor_unit: rate },
            max_over_cents: fit.maxOverCents,
            max_over_pct: fit.maxOverPct,
            max_sampled_weight_g: fit.maxSampledWeightG,
          });
        }
      }
    } catch (e) {
      status = 'failed';
      error = e instanceof Error ? e.message.slice(0, 500) : String(e);
    }

    const run: SyncRun = {
      started_at: startedAt,
      status,
      carrier_code: account.carrier,
      carrier_account_id: account.id,
      countries: done,
      weights_g: [...SAMPLE_WEIGHTS_G],
      candidates,
      notes,
      error,
    };
    const id = await deps.record(run);
    await deps.log({
      integration_code: account.carrier,
      direction: 'out',
      status: status === 'ok' ? 200 : status === 'partial' ? 207 : 500,
      endpoint: 'rate-card-sync',
      duration_ms: now() - Date.parse(startedAt),
      summary: `rate-card-sync: ${candidates.length} candidate card(s) over ${done.length} lane(s)${notes.length ? `, ${notes.length} note(s)` : ''}`,
    });
    runs.push({ id, carrier: account.carrier, account: account.name, status, candidates: candidates.length, notes: notes.length });
  }

  return { runs };
}

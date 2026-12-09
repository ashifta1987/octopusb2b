/**
 * Fitting a shipping rate card to a carrier's own prices.
 *
 * A carrier prices a parcel from a table we cannot see: we only get an answer per weight we ask about. Our rate cards
 * price it as a straight line — `base_cents + per_100g_cents × ceil(billed_g / step_g)` (see test_rate_card_quote).
 * This module turns a handful of carrier answers into that line.
 *
 * The rule the fit obeys, and the reason it is not a plain least-squares line: AT EVERY SAMPLED WEIGHT THE CARD MUST
 * BE AT OR ABOVE WHAT THE CARRIER CHARGED. A line fitted through the middle of the points is below the carrier at
 * roughly half of them, and each of those is a parcel Octopus ships at a loss. So the slope comes from least squares
 * and is rounded UP to whole cents, then the intercept is lifted until no sample sits above the line.
 *
 * The cost of that rule is over-recovery at the other weights, which is why `maxOverCents` and `maxOverPct` come back
 * with the fit: they are what the person approving the card needs to see. A fit that is 4 cents high in the worst case
 * is a good line; one that is two dollars high means the carrier's curve is not a line at all over this range and the
 * card should cover a narrower band of weights.
 *
 * Pure arithmetic on purpose — no network, no database, no carrier names — so the behaviour above is unit-testable.
 */

/** One answer from the carrier: what it charged for this weight, in USD cents. */
export type RateSample = { weightG: number; priceCents: number };

export type RateFit = {
  baseCents: number;
  per100gCents: number;
  stepG: number;
  /** Samples used, lowest weight first. */
  samples: RateSample[];
  /** Worst over-recovery across the samples: card price − carrier price, in USD cents. Never negative. */
  maxOverCents: number;
  /** The same, as a percentage of the carrier's price at that weight. */
  maxOverPct: number;
  /** Heaviest weight we have an answer for: the card should not promise prices far beyond it. */
  maxSampledWeightG: number;
};

export type RateFitFailure = { ok: false; reason: string };
export type RateFitResult = ({ ok: true } & RateFit) | RateFitFailure;

/** Billed steps the card charges for a weight, matching test_rate_card_quote's ceil(billed / step). */
export function stepsFor(weightG: number, stepG: number): number {
  return Math.max(1, Math.ceil(weightG / stepG));
}

/** What a fitted card would charge for a weight. */
export function cardPriceCents(fit: Pick<RateFit, 'baseCents' | 'per100gCents' | 'stepG'>, weightG: number): number {
  return fit.baseCents + fit.per100gCents * stepsFor(weightG, fit.stepG);
}

/**
 * Fit a card to carrier answers. Needs at least two samples at different weights; anything less cannot tell a base
 * charge from a per-weight charge, and guessing one would put an invented number in front of an approver.
 */
export function fitRateCard(raw: RateSample[], stepG = 100): RateFitResult {
  const samples = raw
    .filter((s) => Number.isFinite(s.weightG) && Number.isFinite(s.priceCents) && s.weightG > 0 && s.priceCents >= 0)
    .sort((a, b) => a.weightG - b.weightG);
  if (samples.length < 2) return { ok: false, reason: 'Needs at least two priced weights to tell a base charge from a per-weight charge.' };

  const xs = samples.map((s) => stepsFor(s.weightG, stepG));
  const ys = samples.map((s) => s.priceCents);
  if (new Set(xs).size < 2) return { ok: false, reason: 'Every sampled weight falls in the same weight step.' };

  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - meanX) * (ys[i] - meanY);
    den += (xs[i] - meanX) ** 2;
  }
  // Round the slope up: a slope rounded down is made good by a bigger base, which overcharges light parcels most.
  const per100gCents = Math.max(0, Math.ceil(den === 0 ? 0 : num / den));
  // Lift the intercept until no sample sits above the line. This is what guarantees the card never under-prices.
  const baseCents = Math.max(0, ...ys.map((y, i) => Math.ceil(y - per100gCents * xs[i])));

  const fit = { baseCents, per100gCents, stepG };
  let maxOverCents = 0;
  let maxOverPct = 0;
  for (const s of samples) {
    const over = cardPriceCents(fit, s.weightG) - s.priceCents;
    if (over > maxOverCents) maxOverCents = over;
    if (s.priceCents > 0) maxOverPct = Math.max(maxOverPct, (over / s.priceCents) * 100);
  }

  return {
    ok: true,
    ...fit,
    samples,
    maxOverCents,
    maxOverPct: Math.round(maxOverPct * 10) / 10,
    maxSampledWeightG: samples[samples.length - 1].weightG,
  };
}

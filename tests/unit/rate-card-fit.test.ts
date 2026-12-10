import { describe, expect, it } from 'vitest';
import { cardPriceCents, fitRateCard, stepsFor } from '@/lib/logistics/rate-card-fit';

describe('stepsFor', () => {
  it('charges a whole step for any part of one, and never less than one', () => {
    expect(stepsFor(1, 100)).toBe(1);
    expect(stepsFor(100, 100)).toBe(1);
    expect(stepsFor(101, 100)).toBe(2);
    expect(stepsFor(1000, 100)).toBe(10);
  });
});

describe('fitRateCard', () => {
  it('recovers an exactly linear carrier curve', () => {
    // carrier charges 330 + 119 per 100 g — the shape of the live AE card
    const samples = [100, 500, 1000, 2000].map((w) => ({ weightG: w, priceCents: 330 + 119 * (w / 100) }));
    const fit = fitRateCard(samples);
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(fit.per100gCents).toBe(119);
    expect(fit.baseCents).toBe(330);
    expect(fit.maxOverCents).toBe(0);
  });

  it('never prices below the carrier at any sampled weight', () => {
    // a convex curve: a straight line through it would sit under the ends
    const samples = [
      { weightG: 100, priceCents: 500 },
      { weightG: 500, priceCents: 900 },
      { weightG: 1000, priceCents: 1600 },
      { weightG: 2000, priceCents: 3400 },
      { weightG: 5000, priceCents: 9000 },
    ];
    const fit = fitRateCard(samples);
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    for (const s of samples) expect(cardPriceCents(fit, s.weightG)).toBeGreaterThanOrEqual(s.priceCents);
    expect(fit.maxOverCents).toBeGreaterThan(0);
  });

  it('reports how far above the carrier the worst sample sits, in cents and percent', () => {
    const samples = [
      { weightG: 100, priceCents: 1000 },
      { weightG: 1000, priceCents: 1090 },
    ];
    const fit = fitRateCard(samples);
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    // slope over 9 steps is 10 cents a step; both points land on the line
    expect(fit.per100gCents).toBe(10);
    expect(fit.maxOverCents).toBe(0);
    expect(fit.maxOverPct).toBe(0);
  });

  it('returns whole cents only, so the numbers can go straight into a rate card', () => {
    const samples = [
      { weightG: 100, priceCents: 517 },
      { weightG: 450, priceCents: 913 },
      { weightG: 1337, priceCents: 2004 },
    ];
    const fit = fitRateCard(samples);
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(Number.isInteger(fit.baseCents)).toBe(true);
    expect(Number.isInteger(fit.per100gCents)).toBe(true);
  });

  it('refuses one sample rather than inventing a base charge', () => {
    const fit = fitRateCard([{ weightG: 500, priceCents: 900 }]);
    expect(fit.ok).toBe(false);
    if (fit.ok) return;
    expect(fit.reason).toMatch(/two priced weights/i);
  });

  it('refuses when every sample lands in the same weight step', () => {
    const fit = fitRateCard([
      { weightG: 10, priceCents: 500 },
      { weightG: 90, priceCents: 500 },
    ]);
    expect(fit.ok).toBe(false);
    if (fit.ok) return;
    expect(fit.reason).toMatch(/same weight step/i);
  });

  it('ignores junk samples and still fits from what is left', () => {
    const fit = fitRateCard([
      { weightG: 0, priceCents: 100 },
      { weightG: 100, priceCents: 449 },
      { weightG: -5, priceCents: 10 },
      { weightG: 1000, priceCents: 1520 },
      { weightG: 300, priceCents: Number.NaN },
    ]);
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(fit.samples).toHaveLength(2);
    expect(fit.maxSampledWeightG).toBe(1000);
  });

  it('never returns a negative slope when the carrier quotes a flat price', () => {
    const fit = fitRateCard([
      { weightG: 100, priceCents: 800 },
      { weightG: 2000, priceCents: 800 },
    ]);
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(fit.per100gCents).toBe(0);
    expect(fit.baseCents).toBe(800);
  });
});

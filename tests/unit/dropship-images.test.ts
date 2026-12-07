import { describe, expect, it } from 'vitest';
import { MAX_IMAGES, planImageAdd, planSummary, type Candidate } from '@/lib/dropship-images';

const h = (n: number) => String(n).padStart(64, '0');
const cand = (n: number, url?: string): Candidate => ({ hash: h(n), sourcePath: `products/${n}.jpg`, bytes: 1000 * n, url });

describe('Sourcing images: what gets added to a product', () => {
  it('fresh product: copies all photos; the first becomes primary', () => {
    const p = planImageAdd([], [cand(1), cand(2)], [], 'on_link');
    expect(p.add.map((c) => c.hash)).toEqual([h(1), h(2)]);
    expect(p.becomesPrimary).toBe(true);
    expect(p.bytes).toBe(3000);
  });
  it('existing images: appends after them, never replaces; existing primary unchanged', () => {
    const p = planImageAdd(['https://x/a.jpg'], [cand(1)], [], 'on_demand');
    expect(p.add).toHaveLength(1);
    expect(p.becomesPrimary).toBe(false);
  });
  it('second run adds nothing and reports "already present"', () => {
    const p = planImageAdd(['https://x/a.jpg', 'https://x/c1.jpg'], [cand(1)], [{ hash: h(1), url: 'https://x/c1.jpg', removed: false }], 'on_demand');
    expect(p.add).toHaveLength(0);
    expect(p.alreadyPresent).toHaveLength(1);
    expect(planSummary(p, 1)).toMatch(/1 already present/);
  });
  it('the same photo shared by another product (same object URL) counts as present', () => {
    expect(planImageAdd(['https://x/shared.jpg'], [cand(1, 'https://x/shared.jpg')], [], 'bulk').alreadyPresent).toHaveLength(1);
  });
  it('10-image cap: adds what fits and says so', () => {
    const current = Array.from({ length: 8 }, (_, i) => `https://x/${i}.jpg`);
    const p = planImageAdd(current, [cand(1), cand(2), cand(3), cand(4), cand(5)], [], 'on_demand');
    expect(p.add).toHaveLength(2);
    expect(p.overCap).toHaveLength(3);
    expect(planSummary(p, 5)).toBe(`Added 2 of 5 — product is at the ${MAX_IMAGES} image limit. Each copied image must be reviewed for supplier branding before publishing.`);
  });
  it('a photo staff deleted is not resurrected by automatic runs', () => {
    const copies = [{ hash: h(1), url: 'https://x/c1.jpg', removed: true }];
    for (const entry of ['on_link', 'bulk'] as const) {
      const p = planImageAdd([], [cand(1)], copies, entry);
      expect(p.add).toHaveLength(0);
      expect(p.previouslyRemovedSkipped).toHaveLength(1);
    }
  });
  it('the on-demand button may re-add it, and says it was removed before', () => {
    const p = planImageAdd([], [cand(1)], [{ hash: h(1), url: 'https://x/c1.jpg', removed: true }], 'on_demand');
    expect(p.add).toHaveLength(1);
    expect(p.previouslyRemovedReadded).toHaveLength(1);
    expect(planSummary(p, 1)).toMatch(/removed by staff before and was added back because you asked/);
  });
  it('a photo listed twice in Sourcing is added once', () => {
    expect(planImageAdd([], [cand(1), cand(1)], [], 'on_link').add).toHaveLength(1);
  });
});

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MODERATION_TABS,
  catTree,
  emptyModerationCounts,
  matchesModerationTab,
  moderationActions,
  parseModerationTab,
  supplierProductCounts,
  type CatRow,
  type ModerationTab,
} from '@/app/ods/admin/_catalogue/core';
import { applyModerationTabFilter } from '@/lib/catalogue/divisions';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

function fakeQuery() {
  const calls: string[] = [];
  const q = {
    eq(col: string, v: unknown) { calls.push(`eq:${col}=${String(v)}`); return q; },
    neq(col: string, v: unknown) { calls.push(`neq:${col}=${String(v)}`); return q; },
    is(col: string, v: unknown) { calls.push(`is:${col}=${String(v)}`); return q; },
    or(expr: string) { calls.push(`or:${expr}`); return q; },
  };
  return { q, calls };
}

describe('Product divisions & moderation tabs', () => {
  it('defines all required moderation tabs and excludes archived from All', () => {
    expect(MODERATION_TABS).toEqual([
      ['all', 'All'],
      ['submitted', 'Submitted'],
      ['in_review', 'In review'],
      ['hold', 'On hold'],
      ['live', 'Approved / Live'],
      ['draft', 'Draft'],
      ['rejected', 'Rejected'],
      ['paused', 'Paused'],
      ['archived', 'Archived'],
    ]);

    const fixtureRows = [
      { id: '1', status: 'submitted', moderation_hold: false, archived_at: null },
      { id: '2', status: 'in_review', moderation_hold: false, archived_at: null },
      { id: '3', status: 'submitted', moderation_hold: true, archived_at: null },
      { id: '4', status: 'live', moderation_hold: false, archived_at: null },
      { id: '5', status: 'draft', moderation_hold: false, archived_at: null },
      { id: '6', status: 'rejected', moderation_hold: false, archived_at: null },
      { id: '7', status: 'paused', moderation_hold: false, archived_at: null },
      { id: '8', status: 'archived', moderation_hold: false, archived_at: '2026-11-28T00:00:00Z' },
      { id: '9', status: 'live', moderation_hold: false, archived_at: '2026-11-28T00:00:00Z' },
    ];

    const byTab = Object.fromEntries(
      MODERATION_TABS.map(([t]) => [t, fixtureRows.filter((r) => matchesModerationTab(r, t)).map((r) => r.id)]),
    ) as Record<ModerationTab, string[]>;

    expect(byTab.all).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect(byTab.submitted).toEqual(['1']);
    expect(byTab.in_review).toEqual(['2']);
    expect(byTab.hold).toEqual(['3']);
    expect(byTab.live).toEqual(['4']);
    expect(byTab.draft).toEqual(['5']);
    expect(byTab.rejected).toEqual(['6']);
    expect(byTab.paused).toEqual(['7']);
    expect(byTab.archived).toEqual(['8', '9']);
  });

  it('parses URL tabs cleanly and zero-initialises ModerationCounts', () => {
    expect(parseModerationTab(undefined)).toBe('all');
    expect(parseModerationTab('unknown')).toBe('all');
    expect(parseModerationTab('rejected')).toBe('rejected');
    expect(emptyModerationCounts()).toEqual({
      all: 0, submitted: 0, in_review: 0, hold: 0, live: 0, draft: 0, rejected: 0, paused: 0, archived: 0,
    });
  });

  it('builds SQL/PostgREST query filters per moderation tab (query-level filtering)', () => {
    const cases: [ModerationTab, string[]][] = [
      ['all', ['neq:status=archived', 'is:archived_at=null']],
      ['submitted', ['eq:status=submitted', 'eq:moderation_hold=false', 'is:archived_at=null']],
      ['in_review', ['eq:status=in_review', 'eq:moderation_hold=false', 'is:archived_at=null']],
      ['hold', ['eq:moderation_hold=true', 'neq:status=archived', 'is:archived_at=null']],
      ['live', ['eq:status=live', 'eq:moderation_hold=false', 'is:archived_at=null']],
      ['draft', ['eq:status=draft', 'eq:moderation_hold=false', 'is:archived_at=null']],
      ['rejected', ['eq:status=rejected', 'eq:moderation_hold=false', 'is:archived_at=null']],
      ['paused', ['eq:status=paused', 'eq:moderation_hold=false', 'is:archived_at=null']],
      ['archived', ['or:status.eq.archived,archived_at.not.is.null']],
    ];
    for (const [tab, expected] of cases) {
      const { q, calls } = fakeQuery();
      applyModerationTabFilter(q, tab);
      expect(calls, tab).toEqual(expected);
    }
  });

  it('matches live count invariant across Suppliers, Catalog tree, and Moderation All', () => {
    // Mirror the live SRC counts reported by the owner: 271 live, 19 draft, 15 rejected, 1 paused, 41 archived
    const products = [
      ...Array.from({ length: 271 }, (_, i) => ({ supplier_id: 's1', category_id: 'c1', status: 'live', moderation_hold: false, archived_at: null as string | null, id: `l${i}` })),
      ...Array.from({ length: 19 }, (_, i) => ({ supplier_id: 's1', category_id: 'c1', status: 'draft', moderation_hold: false, archived_at: null as string | null, id: `d${i}` })),
      ...Array.from({ length: 15 }, (_, i) => ({ supplier_id: 's2', category_id: 'c2', status: 'rejected', moderation_hold: false, archived_at: null as string | null, id: `r${i}` })),
      { supplier_id: 's1', category_id: 'c1', status: 'paused', moderation_hold: false, archived_at: null as string | null, id: 'p0' },
      ...Array.from({ length: 41 }, (_, i) => ({ supplier_id: 's3', category_id: 'c2', status: 'archived', moderation_hold: false, archived_at: '2026-11-01T00:00:00Z' as string | null, id: `a${i}` })),
    ];

    const supCounts = supplierProductCounts(products);
    const sumSuppliers = [...supCounts.values()].reduce((a, x) => a + x.total, 0);

    const modAll = products.filter((p) => matchesModerationTab(p, 'all')).length;
    const modLive = products.filter((p) => matchesModerationTab(p, 'live')).length;
    const modArch = products.filter((p) => matchesModerationTab(p, 'archived')).length;

    const cats: CatRow[] = [
      { id: 'root', name: 'Root', slug: 'root', parent_id: null, level: 1, hs_code: null, sort: 1, active: true, products: 0 },
      { id: 'c1', name: 'C1', slug: 'c1', parent_id: 'root', level: 2, hs_code: null, sort: 1, active: true, products: products.filter((p) => p.status !== 'archived' && p.archived_at == null && p.category_id === 'c1').length },
      { id: 'c2', name: 'C2', slug: 'c2', parent_id: 'root', level: 2, hs_code: null, sort: 2, active: true, products: products.filter((p) => p.status !== 'archived' && p.archived_at == null && p.category_id === 'c2').length },
    ];
    const treeTotal = catTree(cats).totals.get('root') ?? 0;

    expect(sumSuppliers).toBe(306);
    expect(treeTotal).toBe(306);
    expect(modAll).toBe(306);
    expect(modLive).toBe(271);
    expect(modArch).toBe(41);
  });

  it('guards moderation drawer actions consistently by status & hold', () => {
    expect(moderationActions({ status: 'submitted', moderation_hold: false })).toEqual({ startReview: true, approve: true, reject: true });
    expect(moderationActions({ status: 'in_review', moderation_hold: false })).toEqual({ startReview: false, approve: true, reject: true });
    expect(moderationActions({ status: 'paused', moderation_hold: false })).toEqual({ startReview: false, approve: true, reject: false });
    expect(moderationActions({ status: 'paused', moderation_hold: true })).toEqual({ startReview: false, approve: false, reject: false });
    expect(moderationActions({ status: 'live', moderation_hold: false })).toEqual({ startReview: false, approve: false, reject: false });
    expect(moderationActions({ status: 'draft', moderation_hold: false })).toEqual({ startReview: false, approve: false, reject: false });
    expect(moderationActions({ status: 'rejected', moderation_hold: false })).toEqual({ startReview: false, approve: false, reject: false });
    expect(moderationActions({ status: 'archived', moderation_hold: false })).toEqual({ startReview: false, approve: false, reject: false });
  });

  it('wires getDivisionScope across all product and supplier screens', () => {
    for (const file of [
      'app/ods/office/products/page.tsx',
      'app/office/products/page.tsx',
      'app/ods/admin/catalog/page.tsx',
      'components/backoffice/catalog-screen.tsx',
      'app/ods/admin/suppliers/page.tsx',
      'app/admin/suppliers/page.tsx',
      'app/ods/admin/hs-codes/page.tsx',
      'app/admin/hs-codes/page.tsx',
      'app/ods/admin/import/page.tsx',
      'app/admin/import/page.tsx',
      'app/ods/admin/import/review/page.tsx',
      'app/admin/import/review/page.tsx',
      'app/ods/office/_lib/search.ts',
      'lib/moderation-count.ts',
    ]) {
      expect(read(file), file).toMatch(/getDivisionScope/);
    }
  });
});

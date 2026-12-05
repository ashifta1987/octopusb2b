import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  countryName,
  dsToneFromLegacy,
  hsSourceLabel,
  merchantStatusBadge,
  notesFromRequestDetails,
  pctOrUnknown,
  problemSla,
  productStatusTone,
  requestBucketOf,
  sanitizeCatalogReviewForRole,
  usdOrUnknown,
  waitingDuration,
} from '@/app/ods/office/dropship/_lib/dropship-core';

const ROOT = process.cwd();
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const abs = join(dir, e.name);
    return e.isDirectory() ? walkFiles(abs) : /\.(ts|tsx)$/.test(e.name) ? [abs] : [];
  });
}

describe('ODS T9b6 Part A · Dropship staff pure helpers & white-label', () => {
  it('unknown amounts and rates show words, never 0', () => {
    expect(usdOrUnknown(null)).toBe('Not set');
    expect(usdOrUnknown(undefined)).toBe('Not set');
    expect(usdOrUnknown(0)).toBe('US$ 0.00');
    expect(pctOrUnknown(null)).toBe('Not known yet');
    expect(pctOrUnknown(undefined)).toBe('Not known yet');
    expect(pctOrUnknown(0)).toBe('0%');
    expect(pctOrUnknown(250)).toBe('2.50%');
  });

  it('white-label sanitizer strips sourcing SKU, cost and margin for non-cost roles', () => {
    const raw = {
      sourcing_sku: 'SUP-991-CN',
      routesSplit: [
        { country: 'AE', our_cost_cents: 640, margin_pct: 42.5 },
        { country: 'US', our_cost_cents: 700, margin_pct: 38.0 },
      ],
    };
    expect(sanitizeCatalogReviewForRole(raw, true)).toEqual(raw);
    expect(sanitizeCatalogReviewForRole(raw, false)).toEqual({
      sourcing_sku: null,
      routesSplit: [
        { country: 'AE', our_cost_cents: null, margin_pct: null },
        { country: 'US', our_cost_cents: null, margin_pct: null },
      ],
    });
  });

  it('status, request buckets, merchant health and SLA map cleanly', () => {
    expect(countryName(null)).toBe('—');
    expect(countryName('ae')).toBe('United Arab Emirates');
    expect(hsSourceLabel('sheet')).toBe('Supplier data');
    expect(hsSourceLabel('ai')).toBe('Suggested automatically');
    expect(hsSourceLabel(null)).toBe('Not set');
    expect(productStatusTone('active', false)).toEqual({ label: 'Checked', tone: 'success' });
    expect(productStatusTone('draft', true)).toEqual({ label: 'Needs review', tone: 'warning' });
    expect(requestBucketOf('submitted')).toBe('new');
    expect(requestBucketOf('quoting')).toBe('quoting');
    expect(requestBucketOf('cancelled')).toBe('declined');
    expect(waitingDuration('2026-11-27T08:00:00Z', Date.parse('2026-11-27T11:00:00Z'))).toBe('3 h');
    expect(waitingDuration('2026-11-25T08:00:00Z', Date.parse('2026-11-27T08:00:00Z'))).toBe('2 days');
    expect(notesFromRequestDetails('[Dropship product request]\nCategory: Lamps\nMatte black finish')).toBe('Matte black finish');
    expect(merchantStatusBadge('paused', 50_000)).toEqual({ label: 'Paused', tone: 'warning' });
    expect(merchantStatusBadge('on', 500)).toEqual({ label: 'Low wallet', tone: 'warning' });
    expect(merchantStatusBadge('on', 5_000)).toEqual({ label: 'Active', tone: 'success' });
    expect(problemSla('2026-11-27T08:00:00Z', Date.parse('2026-11-27T11:00:00Z'))).toEqual({ text: 'Late by 3 h', tone: 'danger' });
    expect(dsToneFromLegacy('ok')).toBe('success');
    expect(dsToneFromLegacy('bad')).toBe('danger');
  });
});

describe('ODS T9b6 Part A · Dropship route coverage, separation & static checks', () => {
  const migratedPages = [
    'app/ods/office/dropship/page.tsx',
    'app/ods/office/dropship/new/page.tsx',
    'app/ods/office/dropship/[id]/page.tsx',
    'app/ods/office/dropship/import/page.tsx',
    'app/ods/office/dropship/ui-kit/page.tsx',
    'app/ods/office/dropship/products/page.tsx',
    'app/ods/office/dropship/products/[id]/page.tsx',
    'app/ods/office/dropship/queue/page.tsx',
    'app/ods/office/dropship/pack/page.tsx',
    'app/ods/office/dropship/pack/[order]/page.tsx',
    'app/ods/office/dropship/requests/page.tsx',
    'app/ods/office/dropship/merchants/page.tsx',
    'app/ods/office/warehouse/fees/page.tsx',
    'app/ods/office/shipping/customs/page.tsx',
    'app/ods/office/shipping/rates/page.tsx',
    'app/ods/office/dropship/problems/page.tsx',
    'app/ods/office/dropship/approvals/page.tsx',
    'app/ods/office/dropship/suppliers/page.tsx',
    'app/ods/office/dropship/partners/page.tsx',
    'app/ods/office/dropship/invoicing/page.tsx',
    'app/ods/office/dropship/docs/page.tsx',
    'app/ods/office/dropship/test-order/page.tsx',
  ];

  it('every migrated Dropship ODS page starts with // ODS T9 and keeps health as T8 re-export', () => {
    for (const p of migratedPages) {
      expect(src(p), p).toMatch(/^\/\/ ODS T9/);
    }
    const health = src('app/ods/office/dropship/health/page.tsx');
    expect(health).toContain("from '@/app/office/dropship/health/page'");
    expect(health).not.toContain('ODS T9');
  });

  it('keeps existing guards and server RPCs', () => {
    expect(src('app/ods/office/dropship/page.tsx')).toContain('requireDropshipStaff');
    expect(src('app/ods/office/warehouse/fees/page.tsx')).toContain('requireFeesRatesDutyStaff');
    expect(src('app/ods/office/shipping/customs/page.tsx')).toContain('requireFeesRatesDutyStaff');
    expect(src('app/ods/office/shipping/rates/page.tsx')).toContain('requireFeesRatesDutyStaff');
    expect(src('app/ods/office/dropship/merchants/page.tsx')).toContain('list_dropship_merchants_staff');
    expect(src('app/ods/office/dropship/test-order/page.tsx')).toContain('if (!isStaging()) notFound()');
  });

  it('Part A files have zero cross-imports from Warehouse, zero [4px], and tabIndex={0} on .ds-scroll', () => {
    const files = walkFiles(join(ROOT, 'app/ods/office/dropship'));
    expect(files.length).toBeGreaterThan(25);
    for (const abs of files) {
      const text = readFileSync(abs, 'utf8');
      // department homes: Fees and plans moved to /office/warehouse/fees; its ODS screen still lives here and imports the
      // moved classic actions/types (app/office/warehouse/fees/*) — the only allowed reference to Warehouse
      expect(text.replace(/from\s+['"]@\/app\/office\/warehouse\/fees\/[^'"]*['"]/g, ''), abs).not.toMatch(/from\s+['"][^'"]*office\/warehouse/);
      expect(text, abs).not.toContain('[4px]');
      if (text.includes('ds-scroll') && !abs.endsWith('ds-ods-ui.tsx')) {
        expect(text, abs).toMatch(/tabIndex=\{0\}|DsScrollRegion/);
      }
    }
  });
});

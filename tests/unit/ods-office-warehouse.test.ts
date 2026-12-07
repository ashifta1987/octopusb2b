import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  WH_INVOICE_EMPTY,
  WH_RETENTION_UNKNOWN,
  gramsOrUnknown,
  usdOrUnknown,
  volumetricGrams,
  weightDiff,
  whKpiSlug,
  whToneFromLegacy,
} from '@/app/ods/office/warehouse/_lib/wh-core';

const ROOT = process.cwd();
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const abs = join(dir, e.name);
    return e.isDirectory() ? walkFiles(abs) : /\.(ts|tsx)$/.test(e.name) ? [abs] : [];
  });
}

describe('ODS T9b6 Part B · Warehouse OS pure helpers', () => {
  it('unknown weights and fees stay unknown, never 0', () => {
    expect(gramsOrUnknown(null)).toBe('Not set');
    expect(gramsOrUnknown(undefined)).toBe('Not set');
    expect(gramsOrUnknown(0)).toBe('0 g');
    expect(gramsOrUnknown(1250)).toBe('1,250 g');
    expect(usdOrUnknown(null)).toBe('Not set');
    expect(usdOrUnknown(0)).toBe('US$ 0.00');
    expect(WH_INVOICE_EMPTY).toBe('Not issued');
    expect(WH_RETENTION_UNKNOWN).toBe('Not set');
  });

  it('calculates volumetric weight, weight difference, slugs and tones correctly', () => {
    expect(volumetricGrams(null)).toBeNull();
    expect(volumetricGrams({ length_mm: 300, width_mm: 200, height_mm: 150 })).toBe(1800);
    expect(weightDiff(null, 500)).toBeNull();
    expect(weightDiff(500, 520)).toBe(20);
    expect(whKpiSlug('Units in stock')).toBe('units-in-stock');
    expect(whToneFromLegacy('ok')).toBe('success');
    expect(whToneFromLegacy('warn')).toBe('warning');
    expect(whToneFromLegacy('bad')).toBe('danger');
  });
});

describe('ODS T9b6 Part B · Warehouse routes, floor layouts & HeldResults checks', () => {
  const migratedPages = [
    'app/ods/office/warehouse/page.tsx',
    'app/ods/office/warehouse/orders/page.tsx',
    'app/ods/office/warehouse/orders/[code]/page.tsx',
    'app/ods/office/warehouse/pick/page.tsx',
    'app/ods/office/warehouse/pack/page.tsx',
    'app/ods/office/warehouse/multi-parcel/page.tsx',
    'app/ods/office/warehouse/putaway/page.tsx',
    'app/ods/office/warehouse/putaway/bins/page.tsx',
    'app/ods/office/warehouse/counts/page.tsx',
    'app/ods/office/warehouse/receive/[asn]/page.tsx',
    'app/ods/office/warehouse/dock/page.tsx',
    'app/ods/office/warehouse/scale/page.tsx',
    'app/ods/office/shipping/dispatch/page.tsx',
    'app/ods/office/warehouse/labels/page.tsx',
    'app/ods/office/warehouse/inbound/page.tsx',
    'app/ods/office/warehouse/materials/page.tsx',
    'app/ods/office/warehouse/transfers/page.tsx',
    'app/ods/office/warehouse/evidence/page.tsx',
    'app/ods/office/warehouse/evidence/[code]/page.tsx',
    'app/ods/office/shipping/carriers/page.tsx',
    'app/ods/office/warehouse/clients/page.tsx',
    'app/ods/office/warehouse/rates/page.tsx',
    'app/ods/office/warehouse/invoices/page.tsx',
    'app/ods/office/warehouse/exceptions/page.tsx',
    'app/ods/office/warehouse/returns/page.tsx',
    'app/ods/office/warehouse/reports/page.tsx',
    'app/ods/office/warehouse/users/page.tsx',
    'app/ods/office/warehouse/locations/page.tsx',
  ];

  it('every migrated Warehouse page includes ODS T9, preserves floor comfortable layouts and b2b-shipments', () => {
    for (const p of migratedPages) {
      expect(src(p), p).toMatch(/^\/\/ ODS T9/);
    }
    const floors = ['pick', 'pack', 'multi-parcel', 'putaway', 'counts', 'scale', 'dock', 'receive'];
    for (const f of floors) {
      expect(src(`app/ods/office/warehouse/${f}/layout.tsx`)).toContain('data-density="comfortable"');
    }
    expect(src('app/ods/office/shipping/b2b-shipments/page.tsx')).toMatch(/^\/\/ ODS T9/);
  });

  it('reuses HeldResults across dispatch, carriers, exceptions, returns & multi-parcel, and keeps confirm on invoice issue', () => {
    for (const c of [
      'app/ods/office/warehouse/_components/handover-screen.tsx',
      'app/ods/office/warehouse/_components/freight-screen.tsx',
      'app/ods/office/warehouse/_components/carriers-screen.tsx',
      'app/ods/office/warehouse/_components/exceptions-screen.tsx',
      'app/ods/office/warehouse/_components/returns-screen.tsx',
      'app/ods/office/warehouse/_components/multi-parcel-screen.tsx',
    ]) {
      expect(src(c), c).toContain('HeldResults');
    }
    expect(src('app/ods/office/warehouse/_components/invoices-screen.tsx')).toContain('window.confirm(');
    expect(src('app/ods/office/warehouse/invoices/page.tsx')).toContain('requireInvoiceAccess');
    expect(src('app/ods/office/warehouse/locations/page.tsx')).toContain('if (!access.isAdmin) redirect');
  });

  it('Part B files have zero cross-imports from Dropship ODS screens, zero [4px], and tabIndex={0} on .ds-scroll', () => {
    const files = walkFiles(join(ROOT, 'app/ods/office/warehouse'));
    expect(files.length).toBeGreaterThan(45);
    for (const abs of files) {
      const text = readFileSync(abs, 'utf8');
      // department homes: /office/warehouse/fees (moved from Dropshipping) still renders the Dropship ODS FeesScreen — the only exception
      const allowed = abs.endsWith(join('warehouse', 'fees', 'page.tsx')) ? text.replace("from '@/app/ods/office/dropship/_components/fees-screen'", '') : text;
      expect(allowed, abs).not.toContain('office/dropship/_components');
      expect(text, abs).not.toContain('office/dropship/_lib');
      expect(text, abs).not.toContain('[4px]');
      if (text.includes('ds-scroll') && !abs.endsWith('wh-ods.tsx')) {
        expect(text, abs).toMatch(/tabIndex=\{0\}|WhScrollRegion/);
      }
    }
  });
});

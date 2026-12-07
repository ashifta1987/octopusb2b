import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { OFFICE_NAV } from '@/lib/nav';
import { odsOfficeRewritePath } from '@/lib/ods-routes';
import { buildOfficeNav, currentNavId, gotoItems, type OfficePerms } from '@/app/ods/office/_lib/nav';
import {
  DEPARTMENT_META,
  LIVE_STATE_META,
  PRICING_SCREEN_LINKS,
  READINESS_COUNT_CARDS,
  filterAndPaginateReadiness,
  getRegistryEditLink,
} from '@/lib/pricing/metadata';
import {
  analyzeVersionMissingRates,
  filterVersionRows,
  formatFieldValueLabel,
  parseVersionPayloadFromEntries,
  sanitiseCsvCell,
  zonedDateTimeToUtcIso,
} from '@/lib/pricing/versions';
import { PRICING_DEPARTMENTS, type PricingRegistryRow } from '@/lib/pricing/types';

const ROOT = join(__dirname, '../..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

function walkTs(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walkTs(abs, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(abs);
  }
  return out;
}

const basePerms = (over: Partial<OfficePerms> = {}): OfficePerms => ({
  isAdmin: false,
  roles: [],
  permissions: [],
  canOpenDropship: false,
  canSeeRates: false,
  canSeeFeesDuty: false,
  canEditDropship: false,
  canSeeSaas: false,
  warehouseMember: false,
  dropshipV2Ui: false,
  ...over,
});

describe('Pricing v2 back-office navigation (classic + ODS)', () => {
  it('adds Pricing & Calculators to OFFICE_NAV and ODS NAV_GROUPS without dropshipV2Ui gating', () => {
    const classicAdmin = OFFICE_NAV.find((s) => s.title === 'Admin')!;
    const classicPricing = classicAdmin.items.find((i) => i.href === '/admin/pricing');
    expect(classicPricing).toEqual({ href: '/admin/pricing', label: 'Pricing & Calculators', area: 'pricing' });
    // Preserves existing entries
    expect(classicAdmin.items.some((i) => i.href === '/admin/services')).toBe(true);
    expect(classicAdmin.items.some((i) => i.href === '/admin/wallet')).toBe(true);
    expect(classicAdmin.items.some((i) => i.href === '/admin/settings/payment')).toBe(true);

    const hasOdsPricing = (p: OfficePerms) =>
      !buildOfficeNav(p).groups.find((g) => g.id === 'admin')!.items.find((i) => i.id === 'pricing')!.hidden;

    expect(hasOdsPricing(basePerms({ isAdmin: true, dropshipV2Ui: false }))).toBe(true);
    expect(hasOdsPricing(basePerms({ permissions: ['pricing:view'], dropshipV2Ui: false }))).toBe(true);
    expect(hasOdsPricing(basePerms({ permissions: ['finance:view'], dropshipV2Ui: false }))).toBe(true);
    expect(hasOdsPricing(basePerms({ permissions: ['services:view'], dropshipV2Ui: false }))).toBe(true);
    expect(hasOdsPricing(basePerms({ canSeePricing: true, dropshipV2Ui: false }))).toBe(true);

    // Non-pricing staff and restricted distributors do not see Pricing & Calculators
    expect(hasOdsPricing(basePerms({ roles: ['support'], permissions: ['support:view', 'orders:view'] }))).toBe(false);
    expect(hasOdsPricing(basePerms({ roles: ['content_editor'], permissions: ['content:view'] }))).toBe(false);
    expect(hasOdsPricing(basePerms({ roles: ['distributor'], permissions: ['services:view'] }))).toBe(false);
    expect(hasOdsPricing(basePerms({ canSeePricing: false, permissions: ['finance:view'] }))).toBe(false);

    expect(gotoItems(basePerms({ permissions: ['pricing:view'] })).some((i) => i.id === 'pricing')).toBe(true);
    expect(gotoItems(basePerms({ roles: ['support'], permissions: ['support:view'] })).some((i) => i.id === 'pricing')).toBe(false);
  });

  it('matches all pricing subroutes to the pricing nav item and preserves export route handler', () => {
    expect(currentNavId('/admin/pricing')).toBe('pricing');
    expect(currentNavId('/admin/pricing/readiness')).toBe('pricing');
    expect(currentNavId('/admin/pricing/launch')).toBe('pricing');
    expect(currentNavId('/admin/pricing/versions')).toBe('pricing');
    expect(odsOfficeRewritePath('/admin/pricing/readiness')).toBe('/ods/admin/pricing/readiness');
    expect(odsOfficeRewritePath('/admin/pricing/versions/export')).toBeNull();
  });

  it('links to Readiness, Launch wizard, Versions, and all 6 canonical department screens', () => {
    const hrefs = PRICING_SCREEN_LINKS.map((s) => s.href);
    expect(hrefs).toEqual(
      expect.arrayContaining([
        '/admin/pricing/readiness',
        '/admin/pricing/launch',
        '/admin/pricing/versions',
        '/admin/services',
        '/office/warehouse/fees',
        '/office/warehouse/rates',
        '/office/shipping/rates',
        '/admin/settings/payment',
        '/admin/wallet',
      ]),
    );
  });
});

describe('Pricing v2 readiness metadata helpers', () => {
  it('defines all 14 clickable readiness counts and 10 departments', () => {
    expect(READINESS_COUNT_CARDS).toHaveLength(14);
    expect(new Set(READINESS_COUNT_CARDS.map((c) => c.filter)).size).toBe(14);
    expect(READINESS_COUNT_CARDS.find((c) => c.key === 'commercial_launch_blockers')?.highlightBlocker).toBe(true);
    for (const dept of PRICING_DEPARTMENTS) {
      expect(DEPARTMENT_META[dept]).toBeDefined();
    }
    expect(LIVE_STATE_META.unconfigured.badge).toContain('UNSET');
    expect(LIVE_STATE_META.explicitly_free.badge).toContain('FREE');
    expect(LIVE_STATE_META.quote_required.badge).toContain('QUOTE_REQUIRED');
    expect(LIVE_STATE_META.disabled.badge).toContain('DISABLED');
  });

  it('maps registry rows to existing edit screens where one exists', () => {
    const mkRow = (over: Partial<PricingRegistryRow>): PricingRegistryRow => ({
      registry_id: 'r1',
      row_seq: 1,
      source_sheet: 'B1',
      coverage_id: '01',
      sub_id: 'test-sub',
      department: 'SRC',
      department_raw: 'Sourcing',
      current_status: 'partial',
      live_state: 'unconfigured',
      has_pending_approval: false,
      has_active_version: false,
      missing_db_field: false,
      missing_calculator: false,
      missing_billing_integration: false,
      missing_wallet_integration: false,
      hardcoded_pricing: false,
      ignored_setting: false,
      launch_blocker: true,
      evidence_ref: 'ev',
      required_fix: null,
      test_id: null,
      calc_code: null,
      source_tables: [],
      ...over,
    });

    expect(getRegistryEditLink(mkRow({ source_tables: ['service_prices'] }))?.href).toBe('/admin/services');
    expect(getRegistryEditLink(mkRow({ source_tables: ['fee_versions'] }))?.href).toBe('/office/warehouse/fees');
    expect(getRegistryEditLink(mkRow({ source_tables: ['wh_rate_versions'] }))?.href).toBe('/office/warehouse/rates');
    expect(getRegistryEditLink(mkRow({ source_tables: ['shipping_rate_cards'] }))?.href).toBe('/office/shipping/rates');
    expect(getRegistryEditLink(mkRow({ source_tables: ['payment_provider_settings'] }))?.href).toBe('/admin/settings/payment');
    expect(getRegistryEditLink(mkRow({ source_tables: ['commercial_rule_versions'] }))?.href).toBe('/admin/pricing/versions?table=commercial_rule_versions');
    expect(getRegistryEditLink(mkRow({ department: 'WALLET', missing_db_field: false }))?.href).toBe('/admin/wallet');
    expect(getRegistryEditLink(mkRow({ department: 'SRC', missing_db_field: true, source_tables: [] }))).toBeNull();
  });

  it('searches and paginates readiness rows cleanly', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      registry_id: `id-${i}`,
      row_seq: i + 1,
      source_sheet: 'B1',
      coverage_id: String(i + 1),
      sub_id: i === 5 ? 'special-rfq-item' : `item-${i}`,
      department: 'SRC' as const,
      department_raw: 'Sourcing',
      current_status: 'missing',
      live_state: 'unconfigured' as const,
      has_pending_approval: false,
      has_active_version: false,
      missing_db_field: true,
      missing_calculator: false,
      missing_billing_integration: false,
      missing_wallet_integration: false,
      hardcoded_pricing: false,
      ignored_setting: false,
      launch_blocker: true,
      evidence_ref: 'ev',
      required_fix: i === 5 ? 'Add RFQ priority rule' : null,
      test_id: null,
      calc_code: 'B',
      source_tables: [],
    }));

    const p1 = filterAndPaginateReadiness(rows, { page: 1, pageSize: 25 });
    expect(p1.total).toBe(30);
    expect(p1.totalPages).toBe(2);
    expect(p1.items).toHaveLength(25);

    const p2 = filterAndPaginateReadiness(rows, { page: 2, pageSize: 25 });
    expect(p2.items).toHaveLength(5);

    const search = filterAndPaginateReadiness(rows, { q: 'special-rfq', page: 1, pageSize: 25 });
    expect(search.total).toBe(1);
    expect(search.items[0]?.sub_id).toBe('special-rfq-item');
  });
});

describe('Pricing v2 version governance helpers', () => {
  it('distinguishes missing rates (UNSET/NULL) from explicit FREE (0) and INTERNAL_COST', () => {
    const unsetRow = {
      id: '1',
      version: 1,
      status: 'draft',
      rate_status: 'UNSET',
      sourcing_commission_bp: null,
      ds_markup_bp: null,
    };
    const unsetRes = analyzeVersionMissingRates(unsetRow);
    expect(unsetRes.hasMissingRate).toBe(true);
    expect(unsetRes.unsetFields).toEqual(['sourcing_commission_bp', 'ds_markup_bp']);
    expect(unsetRes.freeFields).toEqual([]);

    const freeRow = {
      id: '2',
      version: 1,
      status: 'active',
      rate_status: 'FIXED',
      sourcing_commission_bp: 0,
      ds_markup_bp: null,
    };
    const freeRes = analyzeVersionMissingRates(freeRow);
    expect(freeRes.freeFields).toEqual(['sourcing_commission_bp']);
    expect(freeRes.hasMissingRate).toBe(true); // ds_markup_bp still null under FIXED

    const allSetRow = {
      id: '3',
      version: 1,
      status: 'active',
      rate_status: 'PERCENTAGE',
      sourcing_commission_bp: 250,
    };
    expect(analyzeVersionMissingRates(allSetRow).hasMissingRate).toBe(false);

    const internalRow = {
      id: '4',
      version: 1,
      status: 'draft',
      rate_status: 'INTERNAL_COST',
      sourcing_commission_bp: 100,
    };
    expect(analyzeVersionMissingRates(internalRow).isInternalCost).toBe(true);
    expect(analyzeVersionMissingRates(internalRow).hasMissingRate).toBe(false);
  });

  it('parses draft payloads keeping empty -> null (UNSET) and 0 -> 0 (FREE), rejecting negatives', () => {
    const ok = parseVersionPayloadFromEntries(
      {
        rate_status: 'FIXED',
        currency: 'usd',
        sourcing_commission_bp: '',
        ds_markup_bp: '0',
        pool_markup_bp: '125',
        late_fee_enabled: 'false',
      },
      'commercial_rule_versions',
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.payload.rate_status).toBe('FIXED');
      expect(ok.payload.currency).toBe('USD');
      expect(ok.payload.sourcing_commission_bp).toBeNull();
      expect(ok.payload.ds_markup_bp).toBe(0);
      expect(ok.payload.pool_markup_bp).toBe(125);
      expect(ok.payload.late_fee_enabled).toBe(false);
    }

    const neg = parseVersionPayloadFromEntries({ ds_markup_bp: '-1' }, 'commercial_rule_versions');
    expect(neg.ok).toBe(false);

    const protectedCol = parseVersionPayloadFromEntries({}, 'commercial_rule_versions', '{"status":"active"}');
    expect(protectedCol.ok).toBe(false);
  });

  it('converts scheduled date+time with timezone accurately and sanitises CSV cells', () => {
    expect(zonedDateTimeToUtcIso('2026-12-20T14:00', 'UTC')).toBe('2026-12-20T14:00:00.000Z');
    expect(zonedDateTimeToUtcIso('2026-12-20T14:00', 'Asia/Dubai')).toBe('2026-12-20T10:00:00.000Z');
    expect(zonedDateTimeToUtcIso('2026-12-20T14:00', 'Asia/Shanghai')).toBe('2026-12-20T06:00:00.000Z');
    expect(zonedDateTimeToUtcIso('invalid', 'UTC')).toBeNull();

    expect(sanitiseCsvCell('=HYPERLINK("x")')).toBe('"HYPERLINK(""x"")"');
    expect(sanitiseCsvCell('+1+1')).toBe('"1+1"');
    expect(sanitiseCsvCell('-cmd')).toBe('"cmd"');
    expect(sanitiseCsvCell('@SUM(A1)')).toBe('"SUM(A1)"');
    expect(sanitiseCsvCell('normal\tcell\r\n')).toBe('"normal cell"');

    expect(formatFieldValueLabel(null)).toBe('UNSET (null)');
    expect(formatFieldValueLabel(0)).toBe('0 (FREE)');
  });

  it('filters version rows by table, status, scope, search, and missing-rate flag', () => {
    const rows = [
      { id: '1', table_name: 'commercial_rule_versions', scope_key: 'default', version: 1, status: 'draft', rate_status: 'UNSET', note: 'first' },
      { id: '2', table_name: 'commercial_rule_versions', scope_key: 'custom', version: 2, status: 'active', rate_status: 'FIXED', ds_markup_bp: 100, note: 'second' },
    ];
    expect(filterVersionRows(rows, { missingOnly: true }).map((r) => r.id)).toEqual(['1']);
    expect(filterVersionRows(rows, { scope: 'custom' }).map((r) => r.id)).toEqual(['2']);
    expect(filterVersionRows(rows, { status: 'draft' }).map((r) => r.id)).toEqual(['1']);
    expect(filterVersionRows(rows, { q: 'second' }).map((r) => r.id)).toEqual(['2']);
  });
});

describe('Customer-facing safety & auth isolation for Pricing v2 admin UI', () => {
  it('every /admin/pricing page exists in both classic and ODS trees and runs requirePricingStaff', () => {
    const pages = [
      'admin/pricing/page.tsx',
      'admin/pricing/readiness/page.tsx',
      'admin/pricing/launch/page.tsx',
      'admin/pricing/versions/page.tsx',
    ];
    for (const p of pages) {
      expect(existsSync(join(ROOT, 'app', p)), p).toBe(true);
      expect(existsSync(join(ROOT, 'app/ods', p)), `ods/${p}`).toBe(true);
      expect(src(`app/${p}`)).toContain('requirePricingStaff(');
      expect(src(`app/ods/${p}`)).toContain(`from '@/app/${p.replace(/\.tsx$/, '')}'`);
    }
  });

  it('every server action in app/admin/pricing/actions.ts and CSV export route enforces pricing_can + auth', () => {
    const actionsSrc = src('app/admin/pricing/actions.ts');
    const exportedActions = [...actionsSrc.matchAll(/export async function (\w+)/g)].map((m) => m[1]);
    expect(exportedActions.length).toBeGreaterThanOrEqual(15);
    const callMatches = actionsSrc.match(/requirePricingAction\(/g) ?? [];
    expect(callMatches.length).toBeGreaterThanOrEqual(exportedActions.length);

    const exportRoute = src('app/admin/pricing/versions/export/route.ts');
    expect(exportRoute).toContain('getSession()');
    expect(exportRoute).toContain("s.aal !== 'aal2'");
    expect(exportRoute).toContain("pricing_can");
    expect(exportRoute).toContain('pricing_export_versions');
  });

  it('no customer-facing or public route imports pricing admin modules or components', () => {
    const customerDirs = [
      'app/shop',
      'app/account',
      'app/(site)',
      'app/ods/shop',
      'app/ods/account',
      'app/ods/(site)',
      'components/store',
      'components/account',
    ];
    const forbidden = /@\/(?:app\/admin\/pricing|components\/pricing\/(?:pricing-nav|readiness-client|launch-client|versions-client|version-detail-panel|staff-calculator-panel|staff-calculator-embed)|lib\/pricing\/(?:guard|metadata|versions))/;
    const hits: string[] = [];
    for (const d of customerDirs) {
      for (const f of walkTs(join(ROOT, d))) {
        if (forbidden.test(src(f.slice(ROOT.length + 1)))) hits.push(f);
      }
    }
    expect(hits).toEqual([]);
  });

  it('pricing admin UI files contain zero commercial rate or currency literals', () => {
    const files = [
      ...walkTs(join(ROOT, 'lib/pricing')),
      ...walkTs(join(ROOT, 'components/pricing')),
      ...walkTs(join(ROOT, 'app/admin/pricing')),
    ];
    const literalPrice = /(?:US\$|\$\s*\d+(?:\.\d{2})?)/;
    for (const abs of files) {
      const text = readFileSync(abs, 'utf8');
      expect(literalPrice.test(text), abs).toBe(false);
    }
  });
});

import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  GOVERNED_RATE_TABLE_SCHEMAS,
  PRICING_VALID_ROUNDINGS,
  PRICING_VALID_UNITS,
  RATE_DEPARTMENT_CODES,
  STORAGE_UNIT_OPTIONS,
  analyzeRateVersionMissingRates,
  buildEmptyCsvTemplate,
  deriveRateStatusChips,
  describeVersionUnits,
  getRateTablesForDepartment,
  normalizeRateDepartment,
  parseRateFormPayload,
  resolveRateTableSchema,
  storageUnitLabel,
  validatePurchasingCommissionTiers,
  validateServiceRateTiers,
} from '@/lib/pricing/rate-forms';
import {
  EXCLUSION_META,
  LEAKAGE_DETECTOR_KINDS,
  LEAKAGE_DETECTOR_META,
  groupCheckedExclusions,
  refundBypassLabel,
} from '@/lib/pricing/leakage';
import {
  UNKNOWN_COST_LABEL,
  currencyExponent,
  formatBreakEvenSales,
  formatContributionMargin,
  formatMinorCurrency,
  formatProfitMetric,
  formatRequiredDailyOrders,
  parseOpexDraftEntries,
} from '@/lib/pricing/profitability';
import { PRICING_SCREEN_LINKS } from '@/lib/pricing/metadata';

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

describe('Schema derivation & department rate forms (all 26 governed rate tables)', () => {
  it('covers all 26 governed rate tables across canonical departments with valid unit/rounding vocabularies', () => {
    const tableNames = Object.keys(GOVERNED_RATE_TABLE_SCHEMAS);
    expect(tableNames).toHaveLength(26);
    expect(tableNames).not.toContain('operating_expenses');

    const groupedTables = RATE_DEPARTMENT_CODES.flatMap((d) =>
      getRateTablesForDepartment(d).map((s) => s.tableName),
    );
    expect(new Set(groupedTables).size).toBe(26);

    for (const schema of Object.values(GOVERNED_RATE_TABLE_SCHEMAS)) {
      expect((PRICING_VALID_UNITS as readonly string[]).includes(schema.defaultUnit)).toBe(true);
      expect((PRICING_VALID_ROUNDINGS as readonly string[]).includes(schema.defaultRounding)).toBe(true);
      expect(schema.fields.some((f) => f.key === 'rate_status')).toBe(true);
      expect(schema.fields.some((f) => f.key === 'currency')).toBe(true);
      expect(schema.fields.some((f) => f.key === 'unit')).toBe(true);
      expect(schema.fields.some((f) => f.key === 'customer_visible')).toBe(true);
    }

    expect(normalizeRateDepartment('3pl')).toBe('3PL');
    expect(normalizeRateDepartment('ship')).toBe('SHIP');
    expect(normalizeRateDepartment('unknown')).toBeNull();
  });

  it('derives storage unit labels matching Postgres pricing_storage_unit_label() and distinguishes monthly vs daily', () => {
    expect(STORAGE_UNIT_OPTIONS).toEqual([
      'per_pallet_month',
      'per_cbm_month',
      'per_cbm_day',
      'per_bin_day',
    ]);
    expect(storageUnitLabel('per_pallet_month')).toContain('Per pallet per month');
    expect(storageUnitLabel('per_cbm_month')).toContain('Per CBM per month');
    expect(storageUnitLabel('per_cbm_day')).toContain('Per CBM per day');
    expect(storageUnitLabel('per_bin_day')).toContain('Per bin per day');
    expect(storageUnitLabel('invalid')).toBeNull();

    const dsSchema = GOVERNED_RATE_TABLE_SCHEMAS.dropship_fee_versions!;
    const suField = dsSchema.fields.find((f) => f.key === 'storage_unit');
    expect(suField?.options).toEqual(['per_cbm_day']);

    const whSchema = GOVERNED_RATE_TABLE_SCHEMAS.wh_service_rate_versions!;
    const whSuField = whSchema.fields.find((f) => f.key === 'storage_unit');
    expect(whSuField?.options).toEqual(STORAGE_UNIT_OPTIONS);

    const badges = describeVersionUnits(
      { id: '1', version: 1, status: 'draft', unit: 'per_pallet_month', storage_unit: 'per_pallet_month', currency: 'USD' },
      whSchema,
    );
    expect(badges.join(' ')).toContain('Per pallet per month');
  });

  it('resolves extra columns dynamically from governed row payloads without breaking schema fields', () => {
    const resolved = resolveRateTableSchema(
      'wh_material_rate_versions',
      [{ table_name: 'wh_material_rate_versions', scope_column: 'scope_key', status_column: 'status', version_column: 'version', published_column: 'published', impact_domain: 'warehouse' }],
      [{ id: '1', version: 1, status: 'draft', custom_extra_bp: 50 }],
    );
    expect(resolved).not.toBeNull();
    expect(resolved!.fields.some((f) => f.key === 'custom_extra_bp' && f.kind === 'bp')).toBe(true);
    expect(resolveRateTableSchema('nonexistent_table', [])).toBeNull();
  });

  it('validates empty=null (UNSET), 0=FREE, rejects negatives/decimals-on-minor/invalid-units/shape-violations, and forces INTERNAL_COST non-visible', () => {
    const srvSchema = GOVERNED_RATE_TABLE_SCHEMAS.service_rate_versions!;

    // Empty inputs map to null under UNSET
    const unsetRes = parseRateFormPayload(
      { rate_status: 'UNSET', currency: 'usd', unit: 'per_rfq', rounding_code: 'half_up', amount_minor: '', customer_visible: 'false' },
      srvSchema,
    );
    expect(unsetRes.ok).toBe(true);
    if (unsetRes.ok) {
      expect(unsetRes.payload.amount_minor).toBeNull();
      expect(unsetRes.payload.currency).toBe('USD');
      expect(unsetRes.payload.unit).toBe('per_rfq');
    }

    // Explicit 0 stays 0 (FREE) under FIXED
    const freeRes = parseRateFormPayload(
      { rate_status: 'FIXED', currency: 'USD', unit: 'per_rfq', rounding_code: 'half_up', amount_minor: '0' },
      srvSchema,
    );
    expect(freeRes.ok).toBe(true);
    if (freeRes.ok) {
      expect(freeRes.payload.amount_minor).toBe(0);
    }

    // UNSET with non-null amount fails shape validation
    const badShape = parseRateFormPayload(
      { rate_status: 'UNSET', currency: 'USD', unit: 'per_rfq', rounding_code: 'half_up', amount_minor: '0' },
      srvSchema,
    );
    expect(badShape.ok).toBe(false);

    // Negative rejected
    const negRes = parseRateFormPayload(
      { rate_status: 'FIXED', currency: 'USD', unit: 'per_rfq', rounding_code: 'half_up', amount_minor: '-1' },
      srvSchema,
    );
    expect(negRes.ok).toBe(false);

    // Decimal in integer minor field rejected
    const decMinor = parseRateFormPayload(
      { rate_status: 'FIXED', currency: 'USD', unit: 'per_rfq', rounding_code: 'half_up', amount_minor: '12.50' },
      srvSchema,
    );
    expect(decMinor.ok).toBe(false);

    // Invalid unit rejected
    const badUnit = parseRateFormPayload(
      { rate_status: 'UNSET', currency: 'USD', unit: 'per_galactic_unit', rounding_code: 'half_up' },
      srvSchema,
    );
    expect(badUnit.ok).toBe(false);

    // INTERNAL_COST forces customer_visible = false
    const internalRes = parseRateFormPayload(
      { rate_status: 'INTERNAL_COST', currency: 'USD', unit: 'per_transaction', rounding_code: 'half_up', customer_visible: 'true', fixed_cost_minor: '0' },
      GOVERNED_RATE_TABLE_SCHEMAS.processor_cost_versions!,
    );
    expect(internalRes.ok).toBe(true);
    if (internalRes.ok) {
      expect(internalRes.payload.customer_visible).toBe(false);
    }

    // Pool split must equal 10000 bp when both set
    const badPool = parseRateFormPayload(
      { rate_status: 'PERCENTAGE', currency: 'USD', unit: 'percentage_bp', rounding_code: 'half_up', deposit_bp: '3000', balance_bp: '6000' },
      GOVERNED_RATE_TABLE_SCHEMAS.pool_rate_versions!,
    );
    expect(badPool.ok).toBe(false);

    // Inter-division rule must have distinct divisions
    const badInternalDiv = parseRateFormPayload(
      { rate_status: 'FIXED', currency: 'USD', unit: 'per_order', rounding_code: 'half_up', from_division_code: 'DS', to_division_code: 'DS', amount_minor: '0' },
      GOVERNED_RATE_TABLE_SCHEMAS.internal_charge_rule_versions!,
    );
    expect(badInternalDiv.ok).toBe(false);

    // Leading zeros preserved on postcode_prefix text field
    const postcodeRes = parseRateFormPayload(
      { rate_status: 'FIXED', currency: 'USD', unit: 'fixed_flat', rounding_code: 'half_up', postcode_prefix: '00123', amount_minor: '0' },
      GOVERNED_RATE_TABLE_SCHEMAS.shipping_remote_postcodes!,
    );
    expect(postcodeRes.ok).toBe(true);
    if (postcodeRes.ok) {
      expect(postcodeRes.payload.postcode_prefix).toBe('00123');
    }
  });

  it('derives status chips (UNSET vs FREE (0) vs FIXED vs TIERED vs INTERNAL_COST) and missing-rate warnings cleanly', () => {
    const srvSchema = GOVERNED_RATE_TABLE_SCHEMAS.service_rate_versions!;

    const freeChips = deriveRateStatusChips(
      { id: '1', version: 1, status: 'draft', rate_status: 'FIXED', amount_minor: 0 },
      srvSchema,
    );
    expect(freeChips.map((c) => c.code)).toEqual(['FIXED', 'FREE']);

    const unsetAnalysis = analyzeRateVersionMissingRates(
      { id: '2', version: 1, status: 'draft', rate_status: 'UNSET', amount_minor: null },
      srvSchema,
    );
    expect(unsetAnalysis.hasMissingRate).toBe(true);

    const freeAnalysis = analyzeRateVersionMissingRates(
      { id: '3', version: 1, status: 'draft', rate_status: 'FIXED', amount_minor: 0 },
      srvSchema,
    );
    expect(freeAnalysis.isExplicitFree).toBe(true);
    expect(freeAnalysis.hasMissingRate).toBe(false);
  });

  it('validates service and purchasing commission tier brackets against overlaps and negatives', () => {
    const okSrv = validateServiceRateTiers([
      { min_qty: '1', max_qty: '10', amount_minor: '0', rate_bp: '', currency: 'USD' },
      { min_qty: '11', max_qty: '', amount_minor: '1', rate_bp: '', currency: 'usd' },
    ]);
    expect(okSrv.ok).toBe(true);

    const overlapSrv = validateServiceRateTiers([
      { min_qty: '1', max_qty: '10', amount_minor: '0', rate_bp: '', currency: 'USD' },
      { min_qty: '10', max_qty: '20', amount_minor: '0', rate_bp: '', currency: 'USD' },
    ]);
    expect(overlapSrv.ok).toBe(false);

    const okComm = validatePurchasingCommissionTiers([
      { min_order_value_minor: '0', max_order_value_minor: '999', amount_minor: '', rate_bp: '0', floor_amount_minor: '', currency: 'USD' },
      { min_order_value_minor: '1000', max_order_value_minor: '', amount_minor: '', rate_bp: '1', floor_amount_minor: '0', currency: 'USD' },
    ]);
    expect(okComm.ok).toBe(true);
  });

  it('builds value-free CSV header templates with zero commercial values', () => {
    const csv = buildEmptyCsvTemplate(GOVERNED_RATE_TABLE_SCHEMAS.wh_service_rate_versions!);
    expect(csv.startsWith('scope_key,note,rate_status,currency,unit,storage_unit')).toBe(true);
    expect(/\d/.test(csv)).toBe(false);
  });
});

describe('Profitability & Operating Expenses helpers (fail-closed Unknown handling)', () => {
  it('always renders Unknown — cost not entered when value is null, unknown, or cost source missing (never 0)', () => {
    expect(formatProfitMetric(null, 'USD', 'known', 'complete')).toBe(UNKNOWN_COST_LABEL);
    expect(formatProfitMetric(0, 'USD', 'unknown', 'complete')).toBe(UNKNOWN_COST_LABEL);
    expect(formatProfitMetric(0, 'USD', 'known', 'cost source missing')).toBe(UNKNOWN_COST_LABEL);
    expect(formatContributionMargin(null, null, 'known')).toBe(UNKNOWN_COST_LABEL);
    expect(formatContributionMargin(0.2, 2000, 'unknown')).toBe(UNKNOWN_COST_LABEL);
    expect(formatBreakEvenSales(null, 'USD', 'unknown')).toBe(UNKNOWN_COST_LABEL);
    expect(formatBreakEvenSales(null, 'USD', 'unreachable')).toContain('Unreachable');
    expect(formatRequiredDailyOrders(null, 'unknown', 10)).toBe(UNKNOWN_COST_LABEL);
    expect(formatRequiredDailyOrders(0, 'achieved', 10)).toContain('achieved');
  });

  it('respects currency exponents (0, 2, 3) when formatting known minor amounts', () => {
    expect(currencyExponent('KWD')).toBe(3);
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('USD')).toBe(2);
    expect(formatMinorCurrency(1000, 'KWD')).toBe('KWD 1.000');
    expect(formatMinorCurrency(100, 'JPY')).toBe('JPY 100');
    expect(formatMinorCurrency(100, 'USD')).toBe('US$ 1.00');
  });

  it('parses operating expense drafts keeping empty amount as null (unknown) and forcing INTERNAL_COST', () => {
    const unknownAmt = parseOpexDraftEntries({
      scope_key: 'opex-test',
      category: 'warehouse_rent',
      period: 'monthly',
      amount_minor: '',
      currency: 'usd',
      department_scope: '3pl',
      cost_centre: 'warehousing',
    });
    expect(unknownAmt.ok).toBe(true);
    if (unknownAmt.ok) {
      expect(unknownAmt.payload.amount_minor).toBeNull();
      expect(unknownAmt.payload.rate_status).toBe('INTERNAL_COST');
      expect(unknownAmt.payload.customer_visible).toBe(false);
      expect(unknownAmt.payload.currency).toBe('USD');
      expect(unknownAmt.payload.department_scope).toBe('3PL');
    }

    const negAmt = parseOpexDraftEntries({
      category: 'rent',
      period: 'monthly',
      amount_minor: '-5',
      currency: 'USD',
    });
    expect(negAmt.ok).toBe(false);
  });
});

describe('Revenue Leakage Control helpers', () => {
  it('defines all 11 leakage detectors and distinctly classifies checked exclusions', () => {
    expect(LEAKAGE_DETECTOR_KINDS).toHaveLength(11);
    for (const k of LEAKAGE_DETECTOR_KINDS) {
      expect(LEAKAGE_DETECTOR_META[k]).toBeDefined();
    }
    expect(LEAKAGE_DETECTOR_META.incorrect_free_classification.reviewOnlyNote).toContain('never auto-converted');

    const grouped = groupCheckedExclusions(Object.keys(EXCLUSION_META));
    expect(grouped.legitimatelyFree.map((e) => e.code)).toEqual(['explicit_free_zero', 'trial_or_rfq_credit']);
    expect(grouped.approvedCredit.map((e) => e.code)).toEqual(['active_credit_terms', 'credit_reservation']);
    expect(grouped.contractualInclusion.map((e) => e.code)).toEqual(['contractual_inclusion', 'customer_contract_rates']);
    expect(grouped.otherExclusions.map((e) => e.code)).toEqual(['fca_buyer_collects', 'accepted_quote_freeze']);

    expect(refundBypassLabel('none').tone).toBe('green');
    expect(refundBypassLabel('partial_bypass_when_order_id_is_null_or_unpaid_credit_note_ar').tone).toBe('amber');
  });
});

describe('Routes, nav links, auth isolation, and rate-free guarantee', () => {
  it('registers Leakage, Profitability & OpEx, and Department Rate Forms in Pricing hub metadata and subnav', () => {
    const hrefs = PRICING_SCREEN_LINKS.map((s) => s.href);
    expect(hrefs).toEqual(
      expect.arrayContaining([
        '/admin/pricing/rates',
        '/admin/pricing/leakage',
        '/admin/pricing/profitability',
      ]),
    );
    const subNav = src('components/pricing/pricing-nav.tsx');
    expect(subNav).toContain('/admin/pricing/leakage');
    expect(subNav).toContain('/admin/pricing/profitability');
    expect(subNav).toContain('/admin/pricing/rates');
  });

  it('creates all new pages in both classic and ODS trees with strict server guards', () => {
    const pairs: Array<[string, string]> = [
      ['admin/pricing/leakage/page.tsx', 'requireLeakageStaff('],
      ['admin/pricing/profitability/page.tsx', 'requireProfitabilityStaff('],
      ['admin/pricing/rates/page.tsx', 'requirePricingStaff('],
      ['admin/pricing/rates/[department]/page.tsx', 'requirePricingStaff('],
    ];
    for (const [p, guardCall] of pairs) {
      expect(existsSync(join(ROOT, 'app', p)), p).toBe(true);
      expect(existsSync(join(ROOT, 'app/ods', p)), `ods/${p}`).toBe(true);
      expect(src(`app/${p}`)).toContain(guardCall);
      expect(src(`app/ods/${p}`)).toContain(`from '@/app/${p.replace(/\.tsx$/, '')}'`);
    }
  });

  it('every server action in report-actions.ts and rate-actions.ts enforces auth/permissions', () => {
    for (const [file, guardRe] of [
      ['app/admin/pricing/report-actions.ts', /require(?:Leakage|Profitability)Action\(/g],
      ['app/admin/pricing/rate-actions.ts', /requirePricingAction\(/g],
    ] as const) {
      const text = src(file);
      const exported = [...text.matchAll(/export async function (\w+)/g)].map((m) => m[1]);
      const guards = text.match(guardRe) ?? [];
      expect(exported.length).toBeGreaterThan(0);
      expect(guards.length).toBeGreaterThanOrEqual(exported.length);
    }
  });

  it('includes Typed rate versions deep links on all 8 existing screens (classic + ODS)', () => {
    const filesWithDeepLinks = [
      'app/admin/services/page.tsx',
      'app/office/warehouse/fees/page.tsx',
      'app/ods/office/dropship/_components/fees-screen.tsx',
      'app/office/warehouse/rates/page.tsx',
      'app/ods/office/warehouse/rates/page.tsx',
      'app/office/shipping/rates/page.tsx',
      'app/ods/office/dropship/_components/rates-screen.tsx',
      'app/admin/settings/payment/page.tsx',
      'app/ods/admin/settings/payment/page.tsx',
      'app/admin/wallet/page.tsx',
      'app/ods/admin/wallet/_components/wallet-screen.tsx',
      'app/admin/turnkey/page.tsx',
      'app/admin/turnkey/settings/page.tsx',
      'app/ods/admin/turnkey/_components/overview-view.tsx',
      'app/ods/admin/turnkey/_components/settings-view.tsx',
      'app/admin/ads/page.tsx',
      'app/ods/admin/ads/_components/ads-screen.tsx',
    ];
    for (const f of filesWithDeepLinks) {
      const content = src(f);
      expect(content, f).toContain('Typed rate versions');
      expect(content, f).toContain('/admin/pricing/rates/');
    }
  });

  it('no customer-facing or public route imports pricing admin modules and zero commercial values appear in UI code', () => {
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
    const forbidden =
      /@\/(?:app\/admin\/pricing\/(?:page|readiness|launch|versions|leakage|profitability|rates|actions|report-actions|rate-actions)|components\/pricing\/(?:pricing-nav|readiness-client|launch-client|versions-client|version-detail-panel|leakage-client|profitability-client|department-rates-client)|lib\/pricing\/(?:guard|metadata|versions|leakage|profitability|rate-forms))/;
    const hits: string[] = [];
    for (const d of customerDirs) {
      for (const f of walkTs(join(ROOT, d))) {
        if (forbidden.test(src(f.slice(ROOT.length + 1)))) hits.push(f);
      }
    }
    expect(hits).toEqual([]);

    const pricingFiles = [
      ...walkTs(join(ROOT, 'lib/pricing')),
      ...walkTs(join(ROOT, 'components/pricing')),
      ...walkTs(join(ROOT, 'app/admin/pricing')),
    ];
    const literalPrice = /(?:US\$|\$\s*\d+(?:\.\d{2})?)/;
    for (const abs of pricingFiles) {
      expect(literalPrice.test(readFileSync(abs, 'utf8')), abs).toBe(false);
    }
  });
});

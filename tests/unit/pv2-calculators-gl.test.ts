import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CALCULATOR_SPECS,
  CUSTOMER_CALCULATOR_LIST,
  getDefaultInputs,
} from '@/lib/pricing/calculators';
import {
  formatRouteRejectionMessage,
  LENGTH_UNITS,
  STORAGE_UNIT_OPTIONS,
  UNKNOWN_COST_LABEL,
  WEIGHT_UNITS,
} from '@/lib/pricing/calculators-g-l';
import {
  enrichCalculatorResultServerSide,
  enrichSavedCalculationSummary,
} from '@/lib/pricing/calculator-gl-server';
import type { PricingRpcClient } from '@/lib/pricing/engine';
import {
  assertCustomerSafePayload,
  scanJsonForCustomerLeaks,
  scanRenderedHtmlForCustomerLeaks,
} from '@/lib/pricing/leak-scan';
import type { PricingCalculationResult } from '@/lib/pricing/types';

const ROOT = join(__dirname, '../..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('Pricing v2 Calculators G–L Registry & Field Specs', () => {
  it('marks G–L built in CALCULATOR_SPECS with exact RPCs, departments, and audience', () => {
    for (const code of ['G', 'H', 'I', 'J', 'K', 'L'] as const) {
      const spec = CALCULATOR_SPECS[code];
      expect(spec.buildStatus).toBe('built');
      expect(spec.fields.length).toBeGreaterThan(1);
      expect(spec.nextActions.length).toBeGreaterThanOrEqual(1);
    }
    expect(CALCULATOR_SPECS.G.department).toBe('DS');
    expect(CALCULATOR_SPECS.H.department).toBe('3PL');
    expect(CALCULATOR_SPECS.I.department).toBe('SHIP');
    expect(CALCULATOR_SPECS.J.department).toBe('ADS');
    expect(CALCULATOR_SPECS.K.department).toBe('WALLET');
    expect(CALCULATOR_SPECS.K.audience).toBe('staff');
    expect(CALCULATOR_SPECS.L.department).toBe('SRC');

    expect(CUSTOMER_CALCULATOR_LIST.map((c) => c.code)).toEqual([
      'A',
      'B',
      'C',
      'D',
      'E',
      'F',
      'G',
      'H',
      'I',
      'J',
      'L',
    ]);
  });

  it('exposes explicit weight, dimension, and storage unit choices matching Postgres helpers', () => {
    expect(WEIGHT_UNITS.map((u) => u.value)).toEqual(['g', 'kg', 'lb', 'oz']);
    expect(LENGTH_UNITS.map((u) => u.value)).toEqual(['cm', 'mm', 'm', 'in', 'ft']);
    expect(STORAGE_UNIT_OPTIONS.map((u) => u.value)).toEqual([
      'per_pallet_month',
      'per_cbm_month',
      'per_cbm_day',
      'per_bin_day',
    ]);
    expect(UNKNOWN_COST_LABEL).toBe('Unknown — cost not entered');
  });
});

describe('Calculators G–L Validators, Unit Handling, Routes & Boundaries', () => {
  it('G (Dropshipping): validates weight/dimension units, private_stock dims, retail bounds, and isolates staff cost', () => {
    const specG = CALCULATOR_SPECS.G;
    const defaults = getDefaultInputs(specG);
    expect(defaults.weight_unit).toBe('g');

    // Invalid weight <= 0 rejected in order mode
    const badWeight = specG.validateInputs({ ...defaults, weight: 0 }, { isStaff: false });
    expect(badWeight.ok).toBe(false);

    // Unsupported weight unit rejected
    const badWeightUnit = specG.validateInputs(
      { ...defaults, weight: 2, weight_unit: 'stones' },
      { isStaff: false },
    );
    expect(badWeightUnit.ok).toBe(false);

    // Partial dimensions rejected (must enter L, W, H together)
    const partialDims = specG.validateInputs(
      { ...defaults, length: 20, width: 10, height: '' },
      { isStaff: false },
    );
    expect(partialDims.ok).toBe(false);

    // Private stock requires all 3 box dimensions > 0
    const badPrivateStock = specG.validateInputs(
      { ...defaults, quote_mode: 'private_stock', length: 20, width: '', height: 10 },
      { isStaff: false },
    );
    expect(badPrivateStock.ok).toBe(false);

    // Retail mode requires landed_minor > 0
    const badRetail = specG.validateInputs(
      { ...defaults, quote_mode: 'retail', landed_minor: '0' },
      { isStaff: false },
    );
    expect(badRetail.ok).toBe(false);

    // Valid kg + inches conversion pass-through; staff unit_cost_minor stripped for customer
    const custOk = specG.validateInputs(
      {
        ...defaults,
        quote_mode: 'order',
        origin_country: 'cn',
        country: 'ae',
        weight: '1.5',
        weight_unit: 'kg',
        length: '10',
        width: '8',
        height: '6',
        dim_unit: 'in',
        qty: 3,
        parcel_count: 2,
        unit_sell_minor: '1200',
        unit_cost_minor: '700',
        retail_price_minor: '5000',
        merchant_ad_spend_minor: '250',
        merchant_platform_fee_minor: '150',
        merchant_returns_allowance_minor: '100',
        merchant_other_expense_minor: '50',
      },
      { isStaff: false },
    );
    expect(custOk.ok).toBe(true);
    if (custOk.ok) {
      const payload = specG.buildRpcPayload(custOk.value, { isStaff: false });
      expect(payload.origin_country).toBe('CN');
      expect(payload.country).toBe('AE');
      expect(payload.weight).toBe(1.5);
      expect(payload.weight_unit).toBe('kg');
      // Never send actual_weight_g alongside non-g unit (Postgres treats actual_weight_g as grams)
      expect(payload.actual_weight_g).toBeUndefined();
      expect(payload.dim_unit).toBe('in');
      expect(payload.parcel_count).toBe(2);
      expect((payload.lines as Array<Record<string, unknown>>)[0].unit_cost_minor).toBeUndefined();
      expect(payload.merchant_ad_spend_minor).toBe(250);
      expect(scanJsonForCustomerLeaks(payload)).toEqual([]);
    }

    // actual_weight_g prefill fallback maps cleanly to weight + weight_unit='g'
    const fallbackWeight = specG.validateInputs(
      { ...defaults, weight: '', actual_weight_g: 420, country: 'US' },
      { isStaff: false },
    );
    expect(fallbackWeight.ok).toBe(true);
    if (fallbackWeight.ok) {
      const p = specG.buildRpcPayload(fallbackWeight.value, { isStaff: false });
      expect(p.weight).toBe(420);
      expect(p.weight_unit).toBe('g');
    }

    // Staff keeps unit_cost_minor
    const staffOk = specG.validateInputs(
      { ...defaults, unit_sell_minor: '1200', unit_cost_minor: '700', country: 'US' },
      { isStaff: true },
    );
    expect(staffOk.ok).toBe(true);
    if (staffOk.ok) {
      const p = specG.buildRpcPayload(staffOk.value, { isStaff: true });
      expect((p.lines as Array<Record<string, unknown>>)[0].unit_cost_minor).toBe(700);
    }
  });

  it('H (Warehouse 3PL): validates days_in_month boundaries, lot UUIDs, storage units, and strips staff unit_charge_minor', () => {
    const specH = CALCULATOR_SPECS.H;
    const defaults = getDefaultInputs(specH);

    expect(specH.validateInputs({ ...defaults, days_in_month: 0 }, { isStaff: false }).ok).toBe(false);
    expect(specH.validateInputs({ ...defaults, days_in_month: 32 }, { isStaff: false }).ok).toBe(false);

    const badLotUuid = specH.validateInputs(
      { ...defaults, lots: [{ lot_id: 'not-a-uuid', storage_unit: 'per_pallet_month', pallets: 2 }] },
      { isStaff: false },
    );
    expect(badLotUuid.ok).toBe(false);

    const badStorageUnit = specH.validateInputs(
      { ...defaults, lots: [{ storage_unit: 'per_acre', pallets: 1 }] },
      { isStaff: false },
    );
    expect(badStorageUnit.ok).toBe(false);

    const validProspect = specH.validateInputs(
      {
        ...defaults,
        mode: 'estimate',
        plan_code: 'standard',
        days_in_month: 30,
        inbound_cartons: 10,
        inbound_pallets: 2,
        orders_count: 25,
        items_count: 60,
        returns_count: 3,
        lots: [
          {
            owner: 'Prospect Co',
            storage_unit: 'per_cbm_day',
            cbm: '1.5',
            age_days: 45,
            stay_days: 20,
            free_days: 5,
            storage_class: 'climate',
          },
        ],
        materials: [{ material_code: 'box_m', qty: 10, unit_charge_minor: '99' }],
        kitting_orders: [{ qty_kits: 5, component_count: 3 }],
      },
      { isStaff: false },
    );
    expect(validProspect.ok).toBe(true);
    if (validProspect.ok) {
      const payload = specH.buildRpcPayload(validProspect.value, { isStaff: false });
      expect(payload.mode).toBe('estimate');
      expect((payload.lots as Array<Record<string, unknown>>)[0].cbm).toBe(1.5);
      expect((payload.materials as Array<Record<string, unknown>>)[0].unit_charge_minor).toBeUndefined();
      expect(scanJsonForCustomerLeaks(payload)).toEqual([]);
    }
  });

  it('I (Shipping & Freight): validates multi-parcel units, invalid routes, self-ship, and formats route rejection messages', () => {
    const specI = CALCULATOR_SPECS.I;
    const defaults = getDefaultInputs(specI);

    // Invalid country ISO-2 rejected
    expect(specI.validateInputs({ ...defaults, country: 'USA' }, { isStaff: false }).ok).toBe(false);

    // Empty parcels rejected unless self_ship
    expect(specI.validateInputs({ ...defaults, country: 'US', parcels: [] }, { isStaff: false }).ok).toBe(false);

    // Self-ship succeeds even without country/parcels
    const selfShip = specI.validateInputs(
      { ...defaults, method: 'self_ship', country: '', parcels: [] },
      { isStaff: false },
    );
    expect(selfShip.ok).toBe(true);
    if (selfShip.ok) {
      const p = specI.buildRpcPayload(selfShip.value, { isStaff: false });
      expect(p.method).toBe('self_ship');
      expect(p.country).toBeUndefined();
      expect(p.parcels).toBeUndefined();
    }

    // Multi-parcel with mixed units + DG flags; carrier_code stripped for customer
    const multiOk = specI.validateInputs(
      {
        ...defaults,
        division_code: 'SHIP',
        country: 'gb',
        method: 'express',
        carrier_code: 'yunexpress',
        doc_service_code: 'doc_coo',
        duty_already_included: true,
        parcels: [
          { weight: '2.2', weight_unit: 'lb', length: '12', width: '10', height: '8', dim_unit: 'in', has_battery: true },
          { weight: '500', weight_unit: 'g', length: '200', width: '150', height: '100', dim_unit: 'mm', oversize: true },
        ],
      },
      { isStaff: false },
    );
    expect(multiOk.ok).toBe(true);
    if (multiOk.ok) {
      const p = specI.buildRpcPayload(multiOk.value, { isStaff: false });
      expect(p.country).toBe('GB');
      expect(p.carrier_code).toBeUndefined();
      expect(p.doc_service_code).toBe('doc_coo');
      expect((p.parcels as Array<Record<string, unknown>>).length).toBe(2);
      expect(scanJsonForCustomerLeaks(p)).toEqual([]);
    }

    // Route rejection message clarity
    const rejectedResult = {
      ok: false,
      blocked_reasons: ['NO_VALID_ROUTE', 'MAX_WEIGHT_EXCEEDED', 'RESTRICTED_ITEM'],
    } as PricingCalculationResult;
    const msg = formatRouteRejectionMessage(rejectedResult);
    expect(msg).toContain('no active shipping route');
    expect(msg).toContain('maximum allowed weight');
    expect(msg).toContain('restricted-item flags');
  });

  it('J (Ads & Shared Finance): restricts internal modes/fields to staff and strips staff fields for customer', () => {
    const specJ = CALCULATOR_SPECS.J;
    const defaults = getDefaultInputs(specJ);

    // Customer refused from provider_cost / partner_payout
    expect(specJ.validateInputs({ ...defaults, mode: 'provider_cost' }, { isStaff: false }).ok).toBe(false);
    expect(specJ.validateInputs({ ...defaults, mode: 'partner_payout' }, { isStaff: false }).ok).toBe(false);

    // Staff allowed
    const staffJ = specJ.validateInputs(
      { ...defaults, mode: 'partner_payout', gmv_minor: '100000', months_active: 3 },
      { isStaff: true },
    );
    expect(staffJ.ok).toBe(true);
    if (staffJ.ok) {
      const p = specJ.buildRpcPayload(staffJ.value, { isStaff: true });
      expect(p.gmv_minor).toBe(100000);
      expect(p.months_active).toBe(3);
    }

    // Customer allowed for ad_budget / fx_conversion / provider_checkout
    const custJ = specJ.validateInputs(
      {
        ...defaults,
        mode: 'full',
        placement_code: 'home_banner',
        daily_budget_minor: '5000',
        spent_today_minor: '1200',
        valid_clicks: 10,
        paid_minor: '4000',
        already_refunded_minor: '500',
        exchange_rate: '7.1',
        gmv_minor: '99999',
      },
      { isStaff: false },
    );
    expect(custJ.ok).toBe(true);
    if (custJ.ok) {
      const p = specJ.buildRpcPayload(custJ.value, { isStaff: false });
      expect(p.exchange_rate).toBeUndefined();
      expect(p.gmv_minor).toBeUndefined();
      expect(scanJsonForCustomerLeaks(p)).toEqual([]);
    }
  });

  it('K (Internal Profitability): blocks non-staff, validates department_report dates, and preserves unknown-cost semantics', () => {
    const specK = CALCULATOR_SPECS.K;
    const defaults = getDefaultInputs(specK);

    expect(specK.validateInputs({ ...defaults, mode: 'estimated', revenue_minor: '5000' }, { isStaff: false }).ok).toBe(false);
    expect(
      specK.validateInputs(
        { ...defaults, mode: 'department_report', from_date: '2026-12-10', to_date: '2026-12-01' },
        { isStaff: true },
      ).ok,
    ).toBe(false);

    const staffK = specK.validateInputs(
      { ...defaults, mode: 'actual', revenue_minor: '10000', goods_cost_basis: 'none', has_shipping: true },
      { isStaff: true },
    );
    expect(staffK.ok).toBe(true);
    if (staffK.ok) {
      const p = specK.buildRpcPayload(staffK.value, { isStaff: true });
      expect(p.goods_cost_minor).toBeUndefined();
      expect(p.carrier_cost_minor).toBeUndefined();
    }
  });

  it('L (Consolidated Quote Builder): validates quote_ref, item categories, split fulfilment, and overlap structure', () => {
    const specL = CALCULATOR_SPECS.L;
    const defaults = getDefaultInputs(specL);

    expect(specL.validateInputs({ ...defaults, quote_ref: '' }, { isStaff: false }).ok).toBe(false);

    const validL = specL.validateInputs(
      {
        ...defaults,
        quote_ref: 'Q-CONSOL-99',
        primary_division_code: '',
        items: [
          { calc_type: 'sourcing', line_kind: 'product', division_code: 'SRC', ref_id: 'ORD-1', fulfilment_mode: 'octopus_ship', qty: 10, amount_minor: '20000', deposit_paid_minor: '5000' },
          { calc_type: 'event', line_kind: 'service', service_code: 'qc', division_code: 'SRC', ref_id: 'ORD-1', fulfilment_mode: 'self_ship', qty: 1, deposit_paid_minor: '0' },
          { calc_type: 'event', line_kind: 'service', service_code: 'wh_count', division_code: '3PL', ref_id: 'ORD-1', qty: 1, deposit_paid_minor: '0' },
          { calc_type: 'turnkey', line_kind: 'expense', service_code: 'travel', division_code: 'TK', ref_id: 'ORD-1', qty: 1, amount_minor: '1500', deposit_paid_minor: '0' },
          { calc_type: 'event', line_kind: 'credit', service_code: 'calculator', division_code: 'SRC', ref_id: 'ORD-1', qty: 1, deposit_paid_minor: '1000' },
        ],
      },
      { isStaff: false },
    );
    expect(validL.ok).toBe(true);
    if (validL.ok) {
      const p = specL.buildRpcPayload(validL.value, { isStaff: false });
      expect(p.quote_ref).toBe('Q-CONSOL-99');
      const items = p.items as Array<Record<string, unknown>>;
      expect(items.length).toBe(5);
      expect(items[0].line_kind).toBe('product');
      expect((items[0].inputs as Record<string, unknown>).order_value_minor).toBe(20000);
      expect(items[1].fulfilment_mode).toBe('self_ship');
      expect(items[3].line_kind).toBe('expense');
      expect(items[4].line_kind).toBe('credit');
      expect(scanJsonForCustomerLeaks(p)).toEqual([]);
    }
  });
});

describe('Server Enrichment & Leak Scanner for Customer G/H/I/J/L', () => {
  it('enriches G merchant retail profit, I shipping docs via Postgres, J remaining budget, and L split fulfilment without leaks', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        ok: false,
        requires_quote: true,
        total_minor: null,
        lines: [{ code: 'doc_coo', label: 'doc_coo', rate_status: 'UNSET', display_state: 'QUOTE_REQUIRED', amount_minor: null }],
      },
      error: null,
    });
    const client: PricingRpcClient = { rpc };

    // G merchant profit breakdown after merchant-entered expenses
    const gOut = await enrichCalculatorResultServerSide({
      client,
      audience: 'customer',
      calcCode: 'G',
      payload: {
        merchant_ad_spend_minor: 400,
        merchant_platform_fee_minor: 200,
        merchant_returns_allowance_minor: 100,
        merchant_other_expense_minor: 50,
      },
      result: {
        ok: true,
        calc_code: 'G',
        calculation_version: 1,
        audience: 'customer',
        currency: 'USD',
        landed_minor: 3000,
        merchant_retail_minor: 5000,
        merchant_profit_minor: 2000,
        merchant_profit_bp: 4000,
        lines: [{ code: 'merchant_retail', label: 'Merchant retail', rate_status: 'FIXED', amount_minor: 5000 }],
        inclusions: [],
        exclusions: [],
        assumptions: [],
        subtotal_minor: 3000,
        discount_minor: 0,
        surcharge_minor: 0,
        tax_minor: 0,
        total_due_now_minor: 3000,
        total_due_later_minor: 0,
        total_minor: 3000,
        requires_quote: false,
        blocked_reasons: [],
        staff_only_details: {},
      },
    });
    expect(scanJsonForCustomerLeaks(gOut)).toEqual([]);
    expect(() => assertCustomerSafePayload(gOut, 'customer_G')).not.toThrow();
    const mb = gOut.merchant_profit_breakdown as { total_merchant_expenses_minor: number; net_merchant_profit_minor: number };
    expect(mb.total_merchant_expenses_minor).toBe(750);
    expect(mb.net_merchant_profit_minor).toBe(1250);

    // I document RPC enrichment
    const iOut = await enrichCalculatorResultServerSide({
      client,
      audience: 'customer',
      calcCode: 'I',
      payload: { doc_service_code: 'doc_coo', currency: 'USD' },
      result: {
        ok: true,
        calc_code: 'I',
        calculation_version: 1,
        audience: 'customer',
        currency: 'USD',
        lines: [{ code: 'shipping_freight', label: 'Shipping (standard)', rate_status: 'USAGE', amount_minor: 1500 }],
        inclusions: [],
        exclusions: [{ code: 'duty', reason: 'Duty & import tax excluded' }],
        assumptions: [],
        subtotal_minor: 1500,
        discount_minor: 0,
        surcharge_minor: 0,
        tax_minor: 0,
        total_due_now_minor: 1500,
        total_due_later_minor: 0,
        total_minor: 1500,
        requires_quote: false,
        blocked_reasons: [],
        staff_only_details: {},
      },
    });
    expect(rpc).toHaveBeenCalledWith('pricing_customer_quote', {
      p_request: { calc_type: 'event', service_code: 'doc_coo', currency: 'USD', persist: false },
    });
    expect(iOut.lines.some((l) => l.code === 'doc_coo')).toBe(true);
    expect(iOut.requires_quote).toBe(true);
    expect(scanJsonForCustomerLeaks(iOut)).toEqual([]);

    // J remaining budget summary
    const jOut = await enrichCalculatorResultServerSide({
      client,
      audience: 'customer',
      calcCode: 'J',
      payload: { daily_budget_minor: 5000, spent_today_minor: 1200 },
      result: {
        ok: true,
        calc_code: 'J',
        calculation_version: 1,
        audience: 'customer',
        currency: 'USD',
        refundable_balance_minor: 2500,
        lines: [{ code: 'ad_clicks', label: 'Valid ad clicks', rate_status: 'USAGE', amount_minor: 800 }],
        inclusions: [],
        exclusions: [],
        assumptions: [],
        subtotal_minor: 800,
        discount_minor: 0,
        surcharge_minor: 0,
        tax_minor: 0,
        total_due_now_minor: 800,
        total_due_later_minor: 0,
        total_minor: 800,
        requires_quote: false,
        blocked_reasons: [],
        staff_only_details: {},
      },
    });
    expect((jOut.ad_budget_summary as { remaining_budget_minor: number }).remaining_budget_minor).toBe(3000);
    expect(scanJsonForCustomerLeaks(jOut)).toEqual([]);

    // L consolidated meta + saved reopen enrichment
    const lSaved = enrichSavedCalculationSummary({
      id: '00000000-0000-0000-0000-000000000010',
      calc_code: 'L',
      currency: 'USD',
      total_minor: 0,
      total_due_now_minor: 0,
      total_due_later_minor: 0,
      requires_quote: false,
      formula_summary: 'div=SRC',
      inputs: {
        quote_ref: 'Q-1',
        items: [
          { line_kind: 'product', fulfilment_mode: 'octopus_ship', division_code: 'SRC', ref_id: 'R1' },
          { line_kind: 'service', fulfilment_mode: 'self_ship', division_code: '3PL', ref_id: 'R1' },
        ],
      },
      lines: [],
      inclusions: [],
      exclusions: [],
      assumptions: [],
      subtotal_minor: 0,
      discount_minor: 0,
      surcharge_minor: 0,
      tax_minor: 0,
      blocked_reasons: [],
      valid_until: null,
      created_at: '2026-12-07T00:00:00Z',
    });
    expect((lSaved.consolidated_meta as { split_fulfilment: boolean }).split_fulfilment).toBe(true);
    expect(scanJsonForCustomerLeaks(lSaved)).toEqual([]);
  });

  it('catches customer leaks across G/H/I/J/L if staff-only keys or carrier names appear and verifies embed paths exist', () => {
    expect(
      scanJsonForCustomerLeaks({
        calc_code: 'G',
        staff_only_details: { octopus_margin_minor: 400 },
      }).length,
    ).toBeGreaterThan(0);

    expect(
      scanJsonForCustomerLeaks({
        calc_code: 'I',
        lines: [{ code: 'ship', label: 'DHL Express', amount_minor: 1200 }],
      }).length,
    ).toBeGreaterThan(0);

    expect(
      scanJsonForCustomerLeaks({
        calc_code: 'J',
        provider_cost_minor: 150,
        fx_spread_bp: 50,
        partner_payout_minor: 300,
      }).length,
    ).toBeGreaterThan(0);

    expect(
      scanRenderedHtmlForCustomerLeaks('<div>Preview / Available at launch</div>', {
        expectGatedText: 'Preview / Available at launch',
        calculatorSectionHtml: '<div>Preview / Available at launch</div>',
      }),
    ).toEqual([]);

    // Ensure G–L embed target pages exist in Classic + ODS and wire embeds cleanly
    const embedChecks: Array<[string, string]> = [
      ['app/account/dropship/landed-cost/page.tsx', 'CalculatorEmbedLoader'],
      ['app/account/dropship/catalogue/[id]/page.tsx', 'CalculatorEmbedLoader'],
      ['app/office/dropship/[id]/page.tsx', 'StaffCalculatorEmbed'],
      ['app/ods/office/dropship/[id]/page.tsx', 'StaffCalculatorEmbed'],
      ['app/(store)/3pl/page.tsx', 'CalculatorEmbedLoader'],
      ['app/(store)/3pl/apply/page.tsx', 'CalculatorEmbedLoader'],
      ['app/ods/(site)/3pl/apply/page.tsx', 'CalculatorEmbedLoader'],
      ['app/ods/shop/warehouse/page.tsx', 'CalculatorEmbedLoader'],
      ['app/office/warehouse/invoices/page.tsx', 'StaffCalculatorEmbed'],
      ['app/ods/office/warehouse/invoices/page.tsx', 'StaffCalculatorEmbed'],
      ['app/office/shipping/b2b-shipments/page.tsx', 'StaffCalculatorEmbed'],
      ['app/ods/office/shipping/b2b-shipments/page.tsx', 'StaffCalculatorEmbed'],
      ['app/office/shipping/rates/page.tsx', 'StaffCalculatorEmbed'],
      ['app/ods/office/shipping/rates/page.tsx', 'StaffCalculatorEmbed'],
      ['app/office/orders/[id]/page.tsx', 'StaffOrderProfitabilityEmbed'],
      ['app/ods/office/orders/[id]/page.tsx', 'StaffOrderProfitabilityEmbed'],
      ['app/ods/office/rfqs/[id]/page.tsx', 'StaffOrderProfitabilityEmbed'],
      ['app/admin/ads/page.tsx', 'StaffCalculatorEmbed'],
      ['app/ods/admin/ads/page.tsx', 'StaffCalculatorEmbed'],
      ['app/admin/currency/page.tsx', 'StaffCalculatorEmbed'],
      ['app/ods/admin/currency/page.tsx', 'StaffCalculatorEmbed'],
    ];
    for (const [rel, token] of embedChecks) {
      expect(existsSync(join(ROOT, rel)), rel).toBe(true);
      expect(src(rel), rel).toContain(token);
    }
  });
});

import { PRICING_CALCULATOR_REGISTRY } from './engine';
import type {
  CalculatorFieldSpec,
  CalculatorSelectOption,
  CalculatorSpec,
  CalculatorUnitOption,
  CalculatorValidationError,
  CalculatorValidationResult,
} from './calculators';
import type { PricingCalculationResult } from './types';

/**
 * Pricing v2 Calculator Input Schemas, Validators, and Helpers for Calculators G–L.
 *
 * Shared cleanly between staff (/admin/pricing/calculators), customer (/account/calculators),
 * and embedded Estimate panels. Zero server-only imports so customer bundles stay isolated.
 *
 * INVARIANTS:
 * - Zero commercial values, rates, percentages, limits, or opex numbers anywhere.
 * - Zero authoritative client-side Octopus pricing/margin/rounding arithmetic.
 * - Staff-only terminology and carrier codes never appear in customer-visible text.
 */

export const UNKNOWN_COST_LABEL = 'Unknown — cost not entered';

export const WEIGHT_UNITS: readonly CalculatorUnitOption[] = [
  { value: 'g', label: 'g (Grams)' },
  { value: 'kg', label: 'kg (Kilograms)' },
  { value: 'lb', label: 'lb (Pounds)' },
  { value: 'oz', label: 'oz (Ounces)' },
] as const;

export const LENGTH_UNITS: readonly CalculatorUnitOption[] = [
  { value: 'cm', label: 'cm (Centimetres)' },
  { value: 'mm', label: 'mm (Millimetres)' },
  { value: 'm', label: 'm (Metres)' },
  { value: 'in', label: 'in (Inches)' },
  { value: 'ft', label: 'ft (Feet)' },
] as const;

export const STORAGE_UNIT_OPTIONS: readonly CalculatorSelectOption[] = [
  { value: 'per_pallet_month', label: 'Per pallet / month' },
  { value: 'per_cbm_month', label: 'Per m³ / month' },
  { value: 'per_cbm_day', label: 'Per m³ / day' },
  { value: 'per_bin_day', label: 'Per bin / day' },
] as const;

const WEIGHT_UNIT_SET = new Set(WEIGHT_UNITS.map((u) => u.value));
const LENGTH_UNIT_SET = new Set(LENGTH_UNITS.map((u) => u.value));
const STORAGE_UNIT_SET = new Set(STORAGE_UNIT_OPTIONS.map((u) => u.value));

export const SHIPPING_BLOCK_MESSAGES: Record<string, string> = {
  INVALID_COUNTRY: 'Route rejected: destination country must be a valid 2-letter ISO code.',
  NO_VALID_ROUTE: 'Route rejected: no active shipping route or rate card matches this destination, division, and method.',
  RATE_DISABLED: 'Route rejected: shipping rate for this route is currently disabled.',
  MAX_WEIGHT_EXCEEDED: 'Route rejected: chargeable weight exceeds the maximum allowed weight for this service.',
  RESTRICTED_ITEM: 'Route rejected: selected shipping route does not permit one or more restricted-item flags (battery/liquid/magnet/powder).',
  WEIGHT_SIZE_MISSING: 'Weight is missing or invalid; enter a positive parcel weight.',
  QUOTE_REQUIRED: 'Rate parameters are unset; request a custom quote.',
  PICK_PACK_UNSET: 'Processing fee is unset; request a custom quote.',
  NO_FEE_VERSION: 'Active processing fee version is unset; request a custom quote.',
  NO_LANDED: 'Enter a positive landed cost to evaluate merchant retail profit.',
  INVALID_RETAIL_RULE: 'Retail pricing rule is invalid; check rule inputs.',
};

export function formatRouteRejectionMessage(result: PricingCalculationResult | null): string | null {
  if (!result || result.ok) return null;
  const reasons = Array.isArray(result.blocked_reasons) ? result.blocked_reasons.map(String) : [];
  if (reasons.length === 0) return null;
  const routeReasons = reasons.filter((r) => r !== 'QUOTE_REQUIRED');
  if (routeReasons.length === 0) return null;
  return routeReasons.map((r) => SHIPPING_BLOCK_MESSAGES[r] ?? r).join(' · ');
}

export interface MerchantProfitBreakdown {
  retail_price_minor: number;
  landed_minor: number | null;
  gross_merchant_profit_minor: number | null;
  merchant_ad_spend_minor: number;
  merchant_platform_fee_minor: number;
  merchant_returns_allowance_minor: number;
  merchant_other_expense_minor: number;
  total_merchant_expenses_minor: number;
  net_merchant_profit_minor: number | null;
  gross_merchant_profit_bp: number | null;
}

export interface AdBudgetSummary {
  daily_budget_minor: number;
  spent_today_minor: number;
  valid_clicks_charge_minor: number;
  remaining_budget_minor: number;
}

export interface ConsolidatedLineMeta {
  index: number;
  line_kind: 'product' | 'service' | 'expense' | 'credit';
  fulfilment_mode?: string;
  division_code?: string;
  ref_id?: string;
  service_code?: string;
}

export interface ConsolidatedMetaSummary {
  split_fulfilment: boolean;
  fulfilment_modes: string[];
  line_kind_counts: Record<'product' | 'service' | 'expense' | 'credit', number>;
  item_meta: ConsolidatedLineMeta[];
}

export interface CalculatorGLDeps {
  SUPPORTED_PRICING_CURRENCIES: readonly CalculatorSelectOption[];
  MONEY_INPUT_UNITS: readonly CalculatorUnitOption[];
  CURRENCY_FIELD: CalculatorFieldSpec;
  stripNulls: (obj: Record<string, unknown>) => Record<string, unknown>;
  makeGenericValidator: (
    fields: readonly CalculatorFieldSpec[],
    extraCheck?: (
      out: Record<string, unknown>,
      errors: Record<string, string>,
      opts: { isStaff: boolean; raw: Record<string, unknown> },
    ) => void,
  ) => (raw: Record<string, unknown>, opts: { isStaff: boolean }) => CalculatorValidationResult | CalculatorValidationError;
  validateCountryField: (raw: unknown) => { value: string | null; error?: string };
  validateUuidField: (raw: unknown, label: string) => { value: string | null; error?: string };
  parseIntField: (
    raw: unknown,
    opts: { required?: boolean; min?: number; max?: number; label: string },
  ) => { value: number | null; error?: string };
}

export function buildCalculatorsGLSpecs(deps: CalculatorGLDeps): Record<'G' | 'H' | 'I' | 'J' | 'K' | 'L', CalculatorSpec> {
  const {
    SUPPORTED_PRICING_CURRENCIES,
    MONEY_INPUT_UNITS,
    CURRENCY_FIELD,
    stripNulls,
    makeGenericValidator,
    validateCountryField,
    validateUuidField,
  } = deps;

  /* ───────────────────────── Calculator G: Dropshipping ───────────────────────── */
  const FIELDS_G: readonly CalculatorFieldSpec[] = [
    {
      name: 'quote_mode',
      label: 'Calculation mode',
      type: 'select',
      defaultValue: 'order',
      options: [
        { value: 'order', label: 'Order fulfilment & landed cost' },
        { value: 'catalogue', label: 'Catalogue estimate' },
        { value: 'retail', label: 'Merchant retail profit (from landed)' },
        { value: 'private_stock', label: 'Private stock daily CBM storage' },
      ],
    },
    { name: 'product_id', label: 'Product ID (optional)', type: 'uuid', placeholder: 'Product UUID' },
    {
      name: 'variant_id',
      label: 'Variant ID (optional)',
      type: 'uuid',
      placeholder: 'Variant UUID',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'origin_country',
      label: 'Origin country (ISO-2)',
      type: 'text',
      defaultValue: 'CN',
      placeholder: 'CN',
      unit: 'ISO-2',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'country',
      label: 'Destination country (ISO-2)',
      type: 'text',
      defaultValue: 'US',
      placeholder: 'e.g. US, AE, GB',
      unit: 'ISO-2',
      visibleWhen: (v) => v.quote_mode !== 'retail' && v.quote_mode !== 'private_stock',
    },
    {
      name: 'postcode',
      label: 'Destination postcode (optional)',
      type: 'text',
      placeholder: 'Optional remote postcode check',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'plan_code',
      label: 'Dropship plan code (optional)',
      type: 'text',
      placeholder: 'e.g. starter, growth',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'method',
      label: 'Shipping method',
      type: 'select',
      defaultValue: 'standard',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
      options: [
        { value: 'economy', label: 'Economy' },
        { value: 'standard', label: 'Standard' },
        { value: 'express', label: 'Express' },
        { value: 'self_ship', label: 'Self-ship (FCA buyer collects)' },
      ],
    },
    {
      name: 'incoterm',
      label: 'Duty terms (informational)',
      type: 'select',
      defaultValue: 'DDP',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
      options: [
        { value: 'DDP', label: 'DDP (Duty informational)' },
        { value: 'DAP', label: 'DAP (Buyer pays duty)' },
        { value: 'FCA', label: 'FCA (Self-ship)' },
      ],
    },
    {
      name: 'packaging_type',
      label: 'Packaging',
      type: 'select',
      defaultValue: 'standard',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
      options: [
        { value: 'standard', label: 'Standard packaging' },
        { value: 'protective', label: 'Protective packaging' },
        { value: 'branded', label: 'Branded packaging' },
      ],
    },
    {
      name: 'qty',
      label: 'Quantity',
      type: 'integer',
      min: 1,
      defaultValue: 1,
      unit: 'units',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'parcel_count',
      label: 'Parcels',
      type: 'integer',
      min: 1,
      defaultValue: 1,
      unit: 'parcels',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'weight',
      label: 'Packed parcel weight',
      type: 'number',
      min: 0.001,
      step: 0.01,
      defaultValue: 500,
      unitField: 'weight_unit',
      unitOptions: WEIGHT_UNITS,
      defaultUnit: 'g',
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
      helpText: 'Converted server-side by PostgreSQL.',
    },
    {
      name: 'dim_unit',
      label: 'Dimension unit',
      type: 'select',
      defaultValue: 'cm',
      options: LENGTH_UNITS,
      visibleWhen: (v) => v.quote_mode !== 'retail',
    },
    {
      name: 'length',
      label: 'Box length',
      type: 'number',
      min: 0,
      step: 0.1,
      unit: 'L',
      visibleWhen: (v) => v.quote_mode !== 'retail',
    },
    {
      name: 'width',
      label: 'Box width',
      type: 'number',
      min: 0,
      step: 0.1,
      unit: 'W',
      visibleWhen: (v) => v.quote_mode !== 'retail',
    },
    {
      name: 'height',
      label: 'Box height',
      type: 'number',
      min: 0,
      step: 0.1,
      unit: 'H',
      visibleWhen: (v) => v.quote_mode !== 'retail',
    },
    {
      name: 'unit_sell_minor',
      label: 'Product unit sell price (if no variant UUID)',
      type: 'money_minor',
      unitField: 'unit_sell_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'unit_cost_minor',
      label: 'Supplier unit cost (staff only)',
      type: 'money_minor',
      unitField: 'unit_cost_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'add_insert',
      label: 'Include insert handling',
      type: 'boolean',
      defaultValue: false,
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'add_sticker',
      label: 'Include sticker handling',
      type: 'boolean',
      defaultValue: false,
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'add_signature',
      label: 'Signature required on delivery',
      type: 'boolean',
      defaultValue: false,
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'include_protection',
      label: 'Include payment protection',
      type: 'boolean',
      defaultValue: false,
      visibleWhen: (v) => v.quote_mode === 'order' || v.quote_mode === 'catalogue' || !v.quote_mode,
    },
    {
      name: 'on_hand_qty',
      label: 'Units stored on hand',
      type: 'integer',
      min: 1,
      defaultValue: 10,
      unit: 'units',
      visibleWhen: (v) => v.quote_mode === 'private_stock',
    },
    {
      name: 'days',
      label: 'Storage duration',
      type: 'integer',
      min: 0,
      defaultValue: 30,
      unit: 'days',
      visibleWhen: (v) => v.quote_mode === 'private_stock',
    },
    {
      name: 'free_days',
      label: 'Free storage days allowance',
      type: 'integer',
      min: 0,
      defaultValue: 0,
      unit: 'days',
      visibleWhen: (v) => v.quote_mode === 'private_stock',
    },
    {
      name: 'landed_minor',
      label: 'Landed cost',
      type: 'money_minor',
      unitField: 'landed_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.quote_mode === 'retail',
    },
    {
      name: 'fx_rate_to_usd',
      label: 'FX rate to USD (optional)',
      type: 'number',
      min: 0.000001,
      step: 0.0001,
      defaultValue: 1,
      visibleWhen: (v) => v.quote_mode === 'retail',
    },
    {
      name: 'retail_price_minor',
      label: 'Your retail selling price (optional)',
      type: 'money_minor',
      unitField: 'retail_price_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.quote_mode !== 'private_stock',
      helpText: 'Used to compute your merchant retail profit view.',
    },
    {
      name: 'merchant_ad_spend_minor',
      label: 'Optional advertising spend (merchant input)',
      type: 'money_minor',
      unitField: 'merchant_ad_spend_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.quote_mode !== 'private_stock',
    },
    {
      name: 'merchant_platform_fee_minor',
      label: 'Optional store / platform fees (merchant input)',
      type: 'money_minor',
      unitField: 'merchant_platform_fee_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.quote_mode !== 'private_stock',
    },
    {
      name: 'merchant_returns_allowance_minor',
      label: 'Optional returns allowance (merchant input)',
      type: 'money_minor',
      unitField: 'merchant_returns_allowance_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.quote_mode !== 'private_stock',
    },
    {
      name: 'merchant_other_expense_minor',
      label: 'Optional other expenses (merchant input)',
      type: 'money_minor',
      unitField: 'merchant_other_expense_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.quote_mode !== 'private_stock',
    },
    CURRENCY_FIELD,
  ];

  const validateG = makeGenericValidator(FIELDS_G, (out, errors, { raw }) => {
    const mode = String(out.quote_mode ?? 'order');
    if (out.origin_country) {
      const oc = validateCountryField(out.origin_country);
      if (oc.error) errors.origin_country = oc.error;
      else out.origin_country = oc.value;
    }

    const dimUnit = String(out.dim_unit ?? 'cm').trim().toLowerCase();
    if (!LENGTH_UNIT_SET.has(dimUnit)) {
      errors.dim_unit = 'Unsupported dimension unit.';
    } else {
      out.dim_unit = dimUnit;
    }

    const hasAnyDim = out.length != null || out.width != null || out.height != null;
    if (mode === 'private_stock') {
      for (const k of ['length', 'width', 'height'] as const) {
        if (out[k] == null || Number(out[k]) <= 0) {
          errors[k] = `${k[0].toUpperCase()}${k.slice(1)} must be positive for private stock CBM storage.`;
        }
      }
    } else if (hasAnyDim) {
      for (const k of ['length', 'width', 'height'] as const) {
        if (out[k] == null || Number(out[k]) <= 0) {
          errors[k] = 'Enter all three positive box dimensions (L, W, H), or leave all empty.';
        }
      }
    }

    if (mode === 'order' || mode === 'catalogue') {
      const wUnit = String(raw.weight_unit ?? 'g').trim().toLowerCase();
      if (!WEIGHT_UNIT_SET.has(wUnit)) {
        errors.weight = 'Unsupported weight unit.';
      } else {
        out.weight_unit = wUnit;
      }

      if (out.weight == null && raw.actual_weight_g != null && String(raw.actual_weight_g).trim() !== '') {
        const g = Number(raw.actual_weight_g);
        if (Number.isFinite(g) && g > 0) {
          out.weight = g;
          out.weight_unit = 'g';
        }
      }

      if (out.method !== 'self_ship') {
        if (!out.country) errors.country = 'Destination country is required.';
        if (out.weight == null || Number(out.weight) <= 0) {
          errors.weight = 'Packed parcel weight must be greater than 0.';
        }
      }
    }

    if (mode === 'retail' && (out.landed_minor == null || Number(out.landed_minor) <= 0)) {
      errors.landed_minor = 'Landed cost must be greater than 0 in retail profit mode.';
    }
  });

  /* ───────────────────────── Calculator H: Warehouse (3PL) ───────────────────────── */
  const FIELDS_H: readonly CalculatorFieldSpec[] = [
    {
      name: 'mode',
      label: 'Calculation mode',
      type: 'select',
      defaultValue: 'estimate',
      options: [
        { value: 'estimate', label: 'Estimated monthly cost (prospects / pre-application)' },
        { value: 'invoice_preview', label: 'Monthly invoice preview (client org)' },
      ],
    },
    {
      name: 'plan_code',
      label: '3PL plan',
      type: 'select',
      defaultValue: '',
      options: [
        { value: '', label: 'Default / Standard' },
        { value: 'standard', label: 'Standard' },
        { value: 'volume', label: 'Volume' },
        { value: 'custom', label: 'Custom' },
      ],
    },
    { name: 'warehouse_code', label: 'Warehouse code (optional)', type: 'text', placeholder: 'e.g. WH-FS' },
    { name: 'period', label: 'Billing period month', type: 'date', helpText: 'First day of target month (YYYY-MM-DD).' },
    { name: 'days_in_month', label: 'Days in month factor', type: 'integer', min: 1, max: 31, defaultValue: 30, unit: 'days/mo' },
    { name: 'inbound_cartons', label: 'Inbound cartons received', type: 'integer', min: 0, defaultValue: 0, unit: 'cartons' },
    { name: 'inbound_pallets', label: 'Inbound pallets received', type: 'integer', min: 0, defaultValue: 0, unit: 'pallets' },
    { name: 'orders_count', label: 'Outbound orders packed', type: 'integer', min: 0, defaultValue: 0, unit: 'orders' },
    { name: 'items_count', label: 'Total outbound items picked', type: 'integer', min: 0, defaultValue: 0, unit: 'items' },
    { name: 'returns_count', label: 'Returns items handled', type: 'integer', min: 0, defaultValue: 0, unit: 'items' },
    {
      name: 'lots',
      label: 'Daily storage occupancy by lot (age bands & special storage)',
      type: 'repeater',
      itemLabel: 'Storage lot',
      defaultValue: [
        { storage_unit: 'per_pallet_month', pallets: 1, age_days: 0, stay_days: 30, free_days: 0, storage_class: 'general' },
      ],
      columns: [
        { name: 'lot_id', label: 'Lot UUID (optional)', type: 'text', placeholder: 'Existing lot UUID' },
        { name: 'owner', label: 'Owner ref (optional)', type: 'text', placeholder: 'Client / brand ref' },
        { name: 'storage_unit', label: 'Billing unit', type: 'select', defaultValue: 'per_pallet_month', options: STORAGE_UNIT_OPTIONS },
        { name: 'pallets', label: 'Pallets', type: 'number', min: 0, step: 0.01, unit: 'pallets' },
        { name: 'cbm', label: 'Volume', type: 'number', min: 0, step: 0.001, unit: 'm³' },
        { name: 'bins', label: 'Bins', type: 'integer', min: 0, unit: 'bins' },
        { name: 'age_days', label: 'Original lot age', type: 'integer', min: 0, defaultValue: 0, unit: 'days' },
        { name: 'stay_days', label: 'Stay days', type: 'integer', min: 0, defaultValue: 30, unit: 'days' },
        { name: 'free_days', label: 'Free period', type: 'integer', min: 0, defaultValue: 0, unit: 'days' },
        {
          name: 'storage_class',
          label: 'Special storage class',
          type: 'select',
          defaultValue: 'general',
          options: [
            { value: 'general', label: 'General' },
            { value: 'climate', label: 'Climate-controlled' },
            { value: 'dg', label: 'Dangerous goods' },
            { value: 'high_value', label: 'High value' },
          ],
        },
      ],
    },
    {
      name: 'materials',
      label: 'Packaging materials used',
      type: 'repeater',
      itemLabel: 'Material',
      defaultValue: [],
      columns: [
        { name: 'material_code', label: 'Material code', type: 'text', placeholder: 'e.g. box_m' },
        { name: 'qty', label: 'Qty', type: 'integer', min: 1, defaultValue: 1, unit: 'units' },
        { name: 'unit_charge_minor', label: 'Unit charge override (staff)', type: 'money_minor', unit: 'minor', staffOnly: true },
      ],
    },
    {
      name: 'kitting_orders',
      label: 'Kitting / bundling orders',
      type: 'repeater',
      itemLabel: 'Kitting order',
      defaultValue: [],
      columns: [
        { name: 'qty_kits', label: 'Kits', type: 'integer', min: 1, defaultValue: 1, unit: 'kits' },
        { name: 'component_count', label: 'Components / kit', type: 'integer', min: 1, defaultValue: 2, unit: 'components' },
      ],
    },
    CURRENCY_FIELD,
  ];

  const validateH = makeGenericValidator(FIELDS_H, (out, errors) => {
    const lots = Array.isArray(out.lots) ? (out.lots as Array<Record<string, unknown>>) : [];
    lots.forEach((lot, idx) => {
      if (lot.lot_id) {
        const u = validateUuidField(lot.lot_id, `Lot ${idx + 1} UUID`);
        if (u.error) errors[`lots.${idx}.lot_id`] = u.error;
      }
      const su = String(lot.storage_unit ?? 'per_pallet_month');
      if (!STORAGE_UNIT_SET.has(su)) {
        errors[`lots.${idx}.storage_unit`] = 'Unsupported storage unit.';
      }
      if (su.includes('pallet') && lot.pallets != null && Number(lot.pallets) < 0) {
        errors[`lots.${idx}.pallets`] = 'Pallets must be non-negative.';
      }
      if (su.includes('cbm') && lot.cbm != null && Number(lot.cbm) < 0) {
        errors[`lots.${idx}.cbm`] = 'CBM volume must be non-negative.';
      }
      if (su.includes('bin') && lot.bins != null && Number(lot.bins) < 0) {
        errors[`lots.${idx}.bins`] = 'Bins must be non-negative.';
      }
    });
  });

  /* ───────────────────────── Calculator I: Shipping & Freight ───────────────────────── */
  const FIELDS_I: readonly CalculatorFieldSpec[] = [
    {
      name: 'division_code',
      label: 'Division scope',
      type: 'select',
      defaultValue: 'SHIP',
      options: [
        { value: 'SHIP', label: 'B2B Shipping & Freight (SHIP)' },
        { value: 'DS', label: 'Dropshipping (DS)' },
        { value: '3PL', label: 'Warehouse 3PL (3PL)' },
        { value: 'TK', label: 'Turnkey (TK)' },
      ],
    },
    {
      name: 'method',
      label: 'Service / shipping method',
      type: 'select',
      defaultValue: 'standard',
      options: [
        { value: 'standard', label: 'Standard' },
        { value: 'express', label: 'Express' },
        { value: 'economy', label: 'Economy' },
        { value: 'self_ship', label: 'Self-ship (FCA buyer collects)' },
      ],
    },
    {
      name: 'freight_mode',
      label: 'Freight mode',
      type: 'select',
      defaultValue: 'parcel',
      options: [
        { value: 'parcel', label: 'Parcel / courier' },
        { value: 'air', label: 'Air freight' },
        { value: 'sea_lcl', label: 'Sea LCL' },
        { value: 'sea_fcl', label: 'Sea FCL' },
        { value: 'truck', label: 'Truck / cross-border' },
      ],
    },
    {
      name: 'country',
      label: 'Destination country (ISO-2)',
      type: 'text',
      defaultValue: 'US',
      placeholder: 'e.g. US, AE, GB',
      unit: 'ISO-2',
      visibleWhen: (v) => v.method !== 'self_ship',
    },
    {
      name: 'postcode',
      label: 'Destination postcode (optional)',
      type: 'text',
      placeholder: 'Remote area check',
      visibleWhen: (v) => v.method !== 'self_ship',
    },
    { name: 'warehouse_code', label: 'Origin warehouse code (optional)', type: 'text', placeholder: 'e.g. WH-FS' },
    {
      name: 'carrier_code',
      label: 'Carrier code filter (staff only)',
      type: 'text',
      placeholder: 'Optional carrier code',
      staffOnly: true,
      visibleWhen: (v) => v.method !== 'self_ship',
    },
    {
      name: 'parcels',
      label: 'Parcels (multi-parcel weights & dimensions)',
      type: 'repeater',
      itemLabel: 'Parcel',
      visibleWhen: (v) => v.method !== 'self_ship',
      defaultValue: [
        {
          weight: 500,
          weight_unit: 'g',
          length: 20,
          width: 15,
          height: 10,
          dim_unit: 'cm',
          has_battery: false,
          has_liquid: false,
          has_magnet: false,
          has_powder: false,
          oversize: false,
          signature_required: false,
        },
      ],
      columns: [
        { name: 'weight', label: 'Actual weight', type: 'number', min: 0.001, step: 0.01, defaultValue: 500 },
        { name: 'weight_unit', label: 'Weight unit', type: 'select', defaultValue: 'g', options: WEIGHT_UNITS },
        { name: 'length', label: 'Length', type: 'number', min: 0, step: 0.1, defaultValue: 20 },
        { name: 'width', label: 'Width', type: 'number', min: 0, step: 0.1, defaultValue: 15 },
        { name: 'height', label: 'Height', type: 'number', min: 0, step: 0.1, defaultValue: 10 },
        { name: 'dim_unit', label: 'Dim unit', type: 'select', defaultValue: 'cm', options: LENGTH_UNITS },
        { name: 'has_battery', label: 'Battery', type: 'boolean', defaultValue: false },
        { name: 'has_liquid', label: 'Liquid', type: 'boolean', defaultValue: false },
        { name: 'has_magnet', label: 'Magnet', type: 'boolean', defaultValue: false },
        { name: 'has_powder', label: 'Powder', type: 'boolean', defaultValue: false },
        { name: 'oversize', label: 'Oversize', type: 'boolean', defaultValue: false },
        { name: 'signature_required', label: 'Signature', type: 'boolean', defaultValue: false },
      ],
    },
    {
      name: 'insured_value_minor',
      label: 'Declared cargo insurance value (optional)',
      type: 'money_minor',
      unitField: 'insured_value_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.method !== 'self_ship',
    },
    {
      name: 'doc_service_code',
      label: 'Shipping documents (optional)',
      type: 'select',
      defaultValue: '',
      options: [
        { value: '', label: 'None' },
        { value: 'ops_included', label: 'Standard ops docs (packing list / invoice — Included)' },
        { value: 'doc_coo', label: 'Certificate of Origin (doc_coo)' },
        { value: 'doc_legalization', label: 'Document legalization (doc_legalization)' },
        { value: 'doc_export_decl', label: 'Export declaration (doc_export_decl)' },
        { value: 'doc_bl_amendment', label: 'B/L amendment (doc_bl_amendment)' },
      ],
    },
    {
      name: 'duty_already_included',
      label: 'Duty responsibility is INFORMATIONAL only (Octopus never charges import duty)',
      type: 'boolean',
      defaultValue: false,
      helpText: 'Duty & import tax are excluded from Octopus billing and never duplicated.',
    },
    CURRENCY_FIELD,
  ];

  const validateI = makeGenericValidator(FIELDS_I, (out, errors, { raw }) => {
    if (out.method === 'self_ship') return;

    if (!out.country) {
      errors.country = 'Destination country is required unless Self-ship is selected.';
    }

    let parcels = Array.isArray(out.parcels) ? (out.parcels as Array<Record<string, unknown>>) : [];
    // Support prefill payloads passing top-level weight / actual_weight_g when parcels repeater was omitted
    if (parcels.length === 0 && (raw.weight != null || raw.actual_weight_g != null)) {
      const wVal = raw.weight != null && String(raw.weight).trim() !== '' ? Number(raw.weight) : Number(raw.actual_weight_g);
      const wUnit = raw.weight != null ? String(raw.weight_unit ?? 'g').trim().toLowerCase() : 'g';
      if (Number.isFinite(wVal) && wVal > 0) {
        parcels = [
          {
            weight: wVal,
            weight_unit: wUnit,
            ...(raw.length != null && raw.width != null && raw.height != null
              ? {
                  length: Number(raw.length),
                  width: Number(raw.width),
                  height: Number(raw.height),
                  dim_unit: String(raw.dim_unit ?? 'cm').trim().toLowerCase(),
                }
              : {}),
          },
        ];
        out.parcels = parcels;
      }
    }

    if (parcels.length === 0) {
      errors.parcels = 'Add at least one parcel with positive weight.';
      return;
    }

    parcels.forEach((p, idx) => {
      const w = Number(p.weight);
      if (!Number.isFinite(w) || w <= 0) {
        errors[`parcels.${idx}.weight`] = `Parcel ${idx + 1} weight must be greater than 0.`;
      }
      const wu = String(p.weight_unit ?? 'g').trim().toLowerCase();
      if (!WEIGHT_UNIT_SET.has(wu)) {
        errors[`parcels.${idx}.weight_unit`] = `Parcel ${idx + 1} weight unit is invalid.`;
      } else {
        p.weight_unit = wu;
      }

      const du = String(p.dim_unit ?? 'cm').trim().toLowerCase();
      if (!LENGTH_UNIT_SET.has(du)) {
        errors[`parcels.${idx}.dim_unit`] = `Parcel ${idx + 1} dimension unit is invalid.`;
      } else {
        p.dim_unit = du;
      }

      const hasAnyDim = p.length != null || p.width != null || p.height != null;
      if (hasAnyDim) {
        for (const dk of ['length', 'width', 'height'] as const) {
          if (p[dk] == null || !Number.isFinite(Number(p[dk])) || Number(p[dk]) <= 0) {
            errors[`parcels.${idx}.${dk}`] = `Parcel ${idx + 1} requires positive L, W, and H when dimensions are entered.`;
          }
        }
      }
    });
  });

  /* ───────────────────────── Calculator J: Advertising & Shared Finance ───────────────────────── */
  const FIELDS_J: readonly CalculatorFieldSpec[] = [
    {
      name: 'mode',
      label: 'Calculation scope',
      type: 'select',
      defaultValue: 'ad_budget',
      options: [
        { value: 'ad_budget', label: 'Ad budget & valid clicks' },
        { value: 'fx_conversion', label: 'FX currency conversion' },
        { value: 'provider_checkout', label: 'Checkout & refundable balance' },
        { value: 'full', label: 'Combined ads, FX & settlement' },
        { value: 'provider_cost', label: 'Processor internal costs (staff only)', staffOnly: true },
        { value: 'partner_payout', label: 'Partner payout commission (staff only)', staffOnly: true },
      ],
    },
    {
      name: 'placement_code',
      label: 'Ad placement code',
      type: 'text',
      placeholder: 'e.g. home_banner',
      visibleWhen: (v) => v.mode === 'ad_budget' || v.mode === 'full' || !v.mode,
    },
    {
      name: 'max_cpc_minor',
      label: 'Max CPC bid',
      type: 'money_minor',
      unitField: 'max_cpc_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.mode === 'ad_budget' || v.mode === 'full' || !v.mode,
    },
    {
      name: 'daily_budget_minor',
      label: 'Daily budget cap',
      type: 'money_minor',
      unitField: 'daily_budget_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.mode === 'ad_budget' || v.mode === 'full' || !v.mode,
    },
    {
      name: 'valid_clicks',
      label: 'Valid clicks',
      type: 'integer',
      min: 0,
      defaultValue: 0,
      unit: 'clicks',
      visibleWhen: (v) => v.mode === 'ad_budget' || v.mode === 'full' || !v.mode,
    },
    {
      name: 'spent_today_minor',
      label: 'Already spent today',
      type: 'money_minor',
      unitField: 'spent_today_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.mode === 'ad_budget' || v.mode === 'full' || !v.mode,
    },
    {
      name: 'base_minor',
      label: 'Base payment / conversion amount',
      type: 'money_minor',
      unitField: 'base_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.mode !== 'ad_budget' && v.mode !== 'partner_payout',
    },
    CURRENCY_FIELD,
    {
      name: 'to_currency',
      label: 'Target currency',
      type: 'select',
      defaultValue: 'CNY',
      options: SUPPORTED_PRICING_CURRENCIES,
      unit: 'ISO-3',
      visibleWhen: (v) => v.mode === 'fx_conversion' || v.mode === 'full',
    },
    {
      name: 'exchange_rate',
      label: 'FX rate override (staff only)',
      type: 'number',
      min: 0.000001,
      step: 0.0001,
      staffOnly: true,
      visibleWhen: (v) => v.mode === 'fx_conversion' || v.mode === 'full',
    },
    {
      name: 'provider_code',
      label: 'Payment provider',
      type: 'select',
      defaultValue: '',
      visibleWhen: (v) => v.mode === 'provider_checkout' || v.mode === 'provider_cost' || v.mode === 'full',
      options: [
        { value: '', label: 'None' },
        { value: 'stripe', label: 'Stripe' },
        { value: 'paypal', label: 'PayPal' },
        { value: 'bank_transfer', label: 'Bank transfer' },
        { value: 'mock', label: 'Mock (staging)' },
      ],
    },
    {
      name: 'paid_minor',
      label: 'Paid / settled amount',
      type: 'money_minor',
      unitField: 'paid_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.mode === 'provider_checkout' || v.mode === 'full',
    },
    {
      name: 'already_refunded_minor',
      label: 'Already refunded amount',
      type: 'money_minor',
      unitField: 'already_refunded_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.mode === 'provider_checkout' || v.mode === 'full',
    },
    {
      name: 'pending_refund_minor',
      label: 'Pending refund requests',
      type: 'money_minor',
      unitField: 'pending_refund_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      visibleWhen: (v) => v.mode === 'provider_checkout' || v.mode === 'full',
    },
    {
      name: 'partner_id',
      label: 'Partner UUID (staff only)',
      type: 'uuid',
      staffOnly: true,
      visibleWhen: (v) => v.mode === 'partner_payout' || v.mode === 'full',
    },
    {
      name: 'months_active',
      label: 'Months active (staff only)',
      type: 'integer',
      min: 1,
      defaultValue: 1,
      unit: 'months',
      staffOnly: true,
      visibleWhen: (v) => v.mode === 'partner_payout' || v.mode === 'full',
    },
    {
      name: 'gmv_minor',
      label: 'Merchant GMV (staff only)',
      type: 'money_minor',
      unitField: 'gmv_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode === 'partner_payout' || v.mode === 'full',
    },
    {
      name: 'merchant_plan_fee_minor',
      label: 'Merchant plan fee (staff only)',
      type: 'money_minor',
      unitField: 'merchant_plan_fee_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode === 'partner_payout' || v.mode === 'full',
    },
    {
      name: 'refunded_minor',
      label: 'Refunded clawback base (staff only)',
      type: 'money_minor',
      unitField: 'refunded_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode === 'partner_payout' || v.mode === 'full',
    },
  ];

  const validateJ = makeGenericValidator(FIELDS_J, (out, errors, { isStaff }) => {
    const mode = String(out.mode ?? 'ad_budget');
    if (!isStaff && (mode === 'provider_cost' || mode === 'partner_payout')) {
      errors.mode = 'Staff authorization required for internal cost or partner payout simulation.';
    }
    if (out.exchange_rate != null && Number(out.exchange_rate) <= 0) {
      errors.exchange_rate = 'Exchange rate must be positive.';
    }
  });

  /* ───────────────────────── Calculator K: Internal Profitability (Staff Finance/Admin Only) ───────────────────────── */
  const FIELDS_K: readonly CalculatorFieldSpec[] = [
    {
      name: 'mode',
      label: 'Profitability basis',
      type: 'select',
      defaultValue: 'estimated',
      staffOnly: true,
      options: [
        { value: 'estimated', label: 'Estimated (quote / pre-order)' },
        { value: 'actual', label: 'Actual (realized order)' },
        { value: 'department_report', label: 'Department report & OpEx' },
      ],
    },
    {
      name: 'from_date',
      label: 'From date',
      type: 'date',
      staffOnly: true,
      visibleWhen: (v) => v.mode === 'department_report',
    },
    {
      name: 'to_date',
      label: 'To date',
      type: 'date',
      staffOnly: true,
      visibleWhen: (v) => v.mode === 'department_report',
    },
    {
      name: 'revenue_minor',
      label: 'Net revenue',
      type: 'money_minor',
      unitField: 'revenue_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report',
      helpText: 'Leave empty if unknown; unknown values never default to profit.',
    },
    {
      name: 'goods_cost_basis',
      label: 'Goods cost basis',
      type: 'select',
      defaultValue: 'stock_purchases',
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report',
      options: [
        { value: 'stock_purchases', label: 'Stock purchases (actual)' },
        { value: 'supplier_cost', label: 'Supplier cost (estimated)' },
        { value: 'no_goods', label: 'Service only (no goods COGS)' },
        { value: 'none', label: 'Unknown — cost not entered (none)' },
        { value: 'mixed', label: 'Mixed / incomplete cost (mixed)' },
      ],
    },
    {
      name: 'goods_cost_minor',
      label: 'Goods cost (leave empty if unknown)',
      type: 'money_minor',
      unitField: 'goods_cost_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report' && v.goods_cost_basis !== 'no_goods',
    },
    {
      name: 'has_shipping',
      label: 'Includes shipping leg (requires known carrier cost)',
      type: 'boolean',
      defaultValue: false,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report',
    },
    {
      name: 'carrier_cost_minor',
      label: 'Carrier cost (leave empty if unknown)',
      type: 'money_minor',
      unitField: 'carrier_cost_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report' && Boolean(v.has_shipping),
    },
    {
      name: 'warehouse_cost_minor',
      label: 'Warehouse variable cost',
      type: 'money_minor',
      unitField: 'warehouse_cost_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report',
    },
    {
      name: 'processor_fee_minor',
      label: 'Processor fee cost',
      type: 'money_minor',
      unitField: 'processor_fee_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report',
    },
    {
      name: 'bank_fee_minor',
      label: 'Bank fee cost',
      type: 'money_minor',
      unitField: 'bank_fee_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report',
    },
    {
      name: 'partner_commission_minor',
      label: 'Partner commission expense',
      type: 'money_minor',
      unitField: 'partner_commission_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report',
    },
    {
      name: 'refund_minor',
      label: 'Refunds issued',
      type: 'money_minor',
      unitField: 'refund_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
      visibleWhen: (v) => v.mode !== 'department_report',
    },
    {
      name: 'fixed_opex_minor',
      label: 'Fixed operating expenses (for break-even)',
      type: 'money_minor',
      unitField: 'fixed_opex_minor__unit',
      unitOptions: MONEY_INPUT_UNITS,
      staffOnly: true,
    },
    CURRENCY_FIELD,
  ];

  const validateK = makeGenericValidator(FIELDS_K, (out, errors, { isStaff }) => {
    if (!isStaff) {
      errors.mode = 'FORBIDDEN: staff Finance or Admin access required.';
      return;
    }
    if (out.mode === 'department_report' && out.from_date && out.to_date && String(out.to_date) < String(out.from_date)) {
      errors.to_date = 'End date must be on or after the start date.';
    }
  });

  /* ───────────────────────── Calculator L: Consolidated Quote Builder ───────────────────────── */
  const FIELDS_L: readonly CalculatorFieldSpec[] = [
    {
      name: 'quote_ref',
      label: 'Consolidated quote reference',
      type: 'text',
      required: true,
      defaultValue: 'Q-CONSOL-1',
      placeholder: 'e.g. Q-CONSOL-1',
    },
    {
      name: 'primary_division_code',
      label: 'Primary division assignment',
      type: 'select',
      defaultValue: '',
      options: [
        { value: '', label: 'Auto-assign single division (TK > MMB > SRC > POOL > 3PL > DS)' },
        { value: 'TK', label: 'Turnkey (TK)' },
        { value: 'MMB', label: 'Make My Brand (MMB)' },
        { value: 'SRC', label: 'Sourcing (SRC)' },
        { value: 'POOL', label: 'MOQ Pool (POOL)' },
        { value: '3PL', label: 'Warehouse (3PL)' },
        { value: 'DS', label: 'Dropshipping (DS)' },
        { value: 'SHIP', label: 'Shipping (SHIP)' },
      ],
      helpText: 'All combined items share one consolidated division assignment.',
    },
    {
      name: 'items',
      label: 'Combined quote items (product / service / expense / credit)',
      type: 'repeater',
      itemLabel: 'Quote line',
      defaultValue: [
        {
          calc_type: 'event',
          line_kind: 'service',
          service_code: 'media',
          division_code: 'SRC',
          ref_id: 'ORD-1',
          fulfilment_mode: 'octopus_ship',
          qty: 1,
          deposit_paid_minor: 0,
        },
      ],
      columns: [
        {
          name: 'line_kind',
          label: 'Line category',
          type: 'select',
          defaultValue: 'service',
          options: [
            { value: 'product', label: 'Product' },
            { value: 'service', label: 'Service' },
            { value: 'expense', label: 'Expense' },
            { value: 'credit', label: 'Credit / Deposit' },
          ],
        },
        {
          name: 'calc_type',
          label: 'Calculator / source',
          type: 'select',
          defaultValue: 'event',
          options: [
            { value: 'event', label: 'Service charge event' },
            { value: 'sourcing', label: 'Sourcing (C)' },
            { value: 'branding', label: 'Branding (D)' },
            { value: 'turnkey', label: 'Turnkey (E)' },
            { value: 'moq_pool', label: 'MOQ pool (F)' },
            { value: 'dropship', label: 'Dropship (G)' },
            { value: 'warehouse', label: 'Warehouse 3PL (H)' },
            { value: 'shipping', label: 'Shipping (I)' },
          ],
        },
        {
          name: 'service_code',
          label: 'Service / overlap key',
          type: 'select',
          defaultValue: 'media',
          options: [
            { value: '', label: 'None / custom' },
            { value: 'rfq', label: 'Sourcing RFQ (rfq)' },
            { value: 'dropship_request', label: 'Dropship request' },
            { value: 'sample', label: 'Sample handling' },
            { value: 'qc', label: 'QC inspection (qc)' },
            { value: 'wh_count', label: '3PL counting (wh_count — overlaps qc)' },
            { value: 'factory_audit', label: 'Factory audit' },
            { value: 'certification', label: 'Certification check' },
            { value: 'media', label: 'Media package' },
            { value: 'media_photo', label: 'Media photo' },
            { value: 'brand_pack', label: 'Brand packaging' },
            { value: 'wh_materials', label: 'Warehouse materials (overlaps brand_pack)' },
            { value: 'pick_pack', label: 'Pick & pack' },
            { value: 'storage', label: 'Storage' },
            { value: 'coordination', label: 'Turnkey coordination' },
            { value: 'doc_coo', label: 'Certificate of Origin (doc_coo)' },
            { value: 'calculator', label: 'Calculator tool (always Free)' },
          ],
        },
        {
          name: 'division_code',
          label: 'Source division',
          type: 'select',
          defaultValue: 'SRC',
          options: [
            { value: 'SRC', label: 'SRC' },
            { value: 'MMB', label: 'MMB' },
            { value: 'POOL', label: 'POOL' },
            { value: 'TK', label: 'TK' },
            { value: '3PL', label: '3PL' },
            { value: 'DS', label: 'DS' },
            { value: 'SHIP', label: 'SHIP' },
          ],
        },
        { name: 'ref_id', label: 'Shared reference', type: 'text', placeholder: 'e.g. ORD-1', defaultValue: 'ORD-1' },
        {
          name: 'fulfilment_mode',
          label: 'Fulfilment leg',
          type: 'select',
          defaultValue: 'octopus_ship',
          options: [
            { value: '', label: 'Default' },
            { value: 'octopus_ship', label: 'Octopus shipping' },
            { value: 'self_ship', label: 'Self-ship (FCA buyer collects)' },
            { value: '3pl_stock', label: '3PL warehouse dispatch' },
          ],
        },
        { name: 'qty', label: 'Qty', type: 'integer', min: 1, defaultValue: 1, unit: 'units' },
        { name: 'country', label: 'Country (ISO-2)', type: 'text', placeholder: 'US' },
        { name: 'amount_minor', label: 'Value / amount (minor)', type: 'money_minor', unit: 'minor' },
        { name: 'deposit_paid_minor', label: 'Deposit paid (minor)', type: 'money_minor', unit: 'minor', defaultValue: 0 },
      ],
    },
    CURRENCY_FIELD,
  ];

  const validateL = makeGenericValidator(FIELDS_L, (out, errors) => {
    const items = Array.isArray(out.items) ? (out.items as Array<Record<string, unknown>>) : [];
    items.forEach((it, idx) => {
      if (it.country) {
        const cc = validateCountryField(it.country);
        if (cc.error) errors[`items.${idx}.country`] = cc.error;
        else it.country = cc.value;
      }
      if (it.qty != null && Number(it.qty) < 1) {
        errors[`items.${idx}.qty`] = `Item ${idx + 1} quantity must be at least 1.`;
      }
    });
  });

  const G: CalculatorSpec = {
    code: 'G',
    slug: 'dropship',
    title: 'Dropship Landed, Fulfilment & Merchant Profit',
    shortTitle: 'Dropship',
    description:
      'Fulfilment, landed cost, private stock CBM storage, and merchant retail profit after optional advertising, platform, returns, and other merchant-entered expenses.',
    audience: 'both',
    department: 'DS',
    rpcName: PRICING_CALCULATOR_REGISTRY.G.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/account/dropship/landed-cost', '/account/dropship/catalogue/[id]', '/account/dropship/pricing', '/office/dropship/[id]'],
    fields: FIELDS_G,
    validateInputs: validateG,
    buildRpcPayload: (v, opts) => {
      const mode = String(v.quote_mode ?? 'order');
      if (mode === 'retail') {
        return stripNulls({
          quote_mode: 'retail',
          product_id: v.product_id,
          landed_minor: v.landed_minor,
          fx_rate_to_usd: v.fx_rate_to_usd,
          retail_price_minor: v.retail_price_minor,
          merchant_ad_spend_minor: v.merchant_ad_spend_minor,
          merchant_platform_fee_minor: v.merchant_platform_fee_minor,
          merchant_returns_allowance_minor: v.merchant_returns_allowance_minor,
          merchant_other_expense_minor: v.merchant_other_expense_minor,
          currency: v.currency,
        });
      }
      if (mode === 'private_stock') {
        return stripNulls({
          quote_mode: 'private_stock',
          product_id: v.product_id,
          box_l_cm: v.length,
          box_w_cm: v.width,
          box_h_cm: v.height,
          dim_unit: v.dim_unit ?? 'cm',
          on_hand_qty: v.on_hand_qty ?? 10,
          days: v.days ?? 30,
          free_days: v.free_days ?? 0,
          currency: v.currency,
        });
      }
      const line: Record<string, unknown> = {
        qty: v.qty ?? 1,
        ...(v.variant_id ? { variant_id: v.variant_id } : {}),
        ...(v.unit_sell_minor != null ? { unit_sell_minor: v.unit_sell_minor } : {}),
        ...(opts.isStaff && v.unit_cost_minor != null ? { unit_cost_minor: v.unit_cost_minor } : {}),
      };
      return stripNulls({
        quote_mode: mode,
        product_id: v.product_id,
        origin_country: v.origin_country,
        country: v.country,
        postcode: v.postcode,
        plan_code: v.plan_code,
        method: v.method ?? 'standard',
        incoterm: v.incoterm ?? 'DDP',
        packaging_type: v.packaging_type ?? 'standard',
        parcel_count: v.parcel_count ?? 1,
        weight: v.weight,
        weight_unit: v.weight_unit ?? 'g',
        length: v.length,
        width: v.width,
        height: v.height,
        dim_unit: v.dim_unit ?? 'cm',
        add_insert: Boolean(v.add_insert),
        add_sticker: Boolean(v.add_sticker),
        add_signature: Boolean(v.add_signature),
        include_protection: Boolean(v.include_protection),
        retail_price_minor: v.retail_price_minor,
        merchant_ad_spend_minor: v.merchant_ad_spend_minor,
        merchant_platform_fee_minor: v.merchant_platform_fee_minor,
        merchant_returns_allowance_minor: v.merchant_returns_allowance_minor,
        merchant_other_expense_minor: v.merchant_other_expense_minor,
        lines: [line],
        currency: v.currency,
      });
    },
    nextActions: [
      { id: 'ds-landed', label: 'Open Landed Cost Calculator', variant: 'primary', audience: 'customer', buildHref: () => '/account/dropship/landed-cost' },
      { id: 'ds-catalogue', label: 'Open Dropship Catalogue', variant: 'secondary', audience: 'customer', buildHref: () => '/account/dropship/catalogue' },
      { id: 'ds-quote', label: 'Request a quote', variant: 'primary', audience: 'customer', whenRequiresQuote: true, buildHref: () => '/account/dropship/requests' },
      { id: 'staff-ds', label: 'Open Dropship Office', variant: 'secondary', audience: 'staff', buildHref: () => '/office/dropship' },
      { id: 'staff-fees', label: 'Open Fees & Plans', variant: 'secondary', audience: 'staff', buildHref: () => '/office/warehouse/fees' },
    ],
  };

  const H: CalculatorSpec = {
    code: 'H',
    slug: 'warehouse',
    title: 'Warehouse (3PL) Monthly & Lot Occupancy',
    shortTitle: '3PL Warehouse',
    description:
      'Estimates monthly 3PL cost (prospects before application) and invoice previews: inbound receiving, lot occupancy with age bands & free periods, special storage, returns, materials, kitting, and monthly minimum.',
    audience: 'both',
    department: '3PL',
    rpcName: PRICING_CALCULATOR_REGISTRY.H.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/3pl', '/3pl/apply', '/services/warehouse', '/shop/warehouse', '/office/warehouse/invoices', '/office/warehouse/rates'],
    fields: FIELDS_H,
    validateInputs: validateH,
    buildRpcPayload: (v) =>
      stripNulls({
        mode: v.mode ?? 'estimate',
        plan_code: v.plan_code,
        warehouse_code: v.warehouse_code,
        period: v.period,
        days_in_month: v.days_in_month ?? 30,
        inbound_cartons: v.inbound_cartons ?? 0,
        inbound_pallets: v.inbound_pallets ?? 0,
        orders_count: v.orders_count ?? 0,
        items_count: v.items_count ?? 0,
        returns_count: v.returns_count ?? 0,
        lots: Array.isArray(v.lots) ? v.lots : [],
        materials: Array.isArray(v.materials) ? v.materials : [],
        kitting_orders: Array.isArray(v.kitting_orders) ? v.kitting_orders : [],
        currency: v.currency,
      }),
    nextActions: [
      { id: 'wh-apply', label: 'Apply for 3PL', variant: 'primary', audience: 'customer', buildHref: () => '/3pl/apply' },
      { id: 'wh-portal', label: 'Open Warehouse Portal', variant: 'secondary', audience: 'customer', buildHref: () => '/account/warehouse' },
      { id: 'wh-quote', label: 'Request a quote', variant: 'primary', audience: 'customer', whenRequiresQuote: true, buildHref: () => '/3pl/apply' },
      { id: 'staff-wh-inv', label: 'Open 3PL Client Invoices', variant: 'secondary', audience: 'staff', buildHref: () => '/office/warehouse/invoices' },
      { id: 'staff-wh', label: 'Open 3PL Rates', variant: 'secondary', audience: 'staff', buildHref: () => '/office/warehouse/rates' },
    ],
  };

  const I: CalculatorSpec = {
    code: 'I',
    slug: 'shipping',
    title: 'Shipping & Freight Quote',
    shortTitle: 'Shipping & Freight',
    description:
      'Multi-parcel actual vs volumetric weight with carrier divisor and per-service step rounding, route validation, surcharges, cargo insurance, documents, self-ship, and informational-only duty notice.',
    audience: 'both',
    department: 'SHIP',
    rpcName: PRICING_CALCULATOR_REGISTRY.I.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/account/dropship/landed-cost', '/office/dropship/[id]', '/office/shipping/rates', '/office/shipping/b2b-shipments'],
    fields: FIELDS_I,
    validateInputs: validateI,
    buildRpcPayload: (v, opts) =>
      stripNulls({
        division_code: v.division_code ?? 'SHIP',
        method: v.method ?? 'standard',
        freight_mode: v.freight_mode ?? 'parcel',
        country: v.method === 'self_ship' ? undefined : v.country,
        postcode: v.method === 'self_ship' ? undefined : v.postcode,
        warehouse_code: v.warehouse_code,
        parcels: v.method === 'self_ship' ? undefined : Array.isArray(v.parcels) ? v.parcels : [],
        insured_value_minor: v.method === 'self_ship' ? undefined : v.insured_value_minor,
        doc_service_code: v.doc_service_code,
        duty_already_included: Boolean(v.duty_already_included),
        currency: v.currency,
        ...(opts.isStaff && v.method !== 'self_ship' ? { carrier_code: v.carrier_code } : {}),
      }),
    nextActions: [
      { id: 'cust-ship', label: 'Open My Shipping', variant: 'primary', audience: 'customer', buildHref: () => '/account/shipping' },
      { id: 'cust-landed', label: 'Dropship Landed Cost', variant: 'secondary', audience: 'customer', buildHref: () => '/account/dropship/landed-cost' },
      { id: 'ship-quote', label: 'Request a quote', variant: 'primary', audience: 'customer', whenRequiresQuote: true, buildHref: () => '/request/sourcing' },
      { id: 'staff-ship', label: 'Open Shipping Rates', variant: 'secondary', audience: 'staff', buildHref: () => '/office/shipping/rates' },
      { id: 'staff-b2b', label: 'Open B2B Shipments', variant: 'secondary', audience: 'staff', buildHref: () => '/office/shipping/b2b-shipments' },
    ],
  };

  const J: CalculatorSpec = {
    code: 'J',
    slug: 'ads-finance',
    title: 'Advertising & Shared Finance',
    shortTitle: 'Ads & Finance',
    description:
      'Ad click budget caps & remaining funds, multi-currency FX conversion, checkout surcharges, and refundable balance (staff-only view exposes provider costs, FX spreads & partner payouts).',
    audience: 'both',
    department: 'ADS',
    rpcName: PRICING_CALCULATOR_REGISTRY.J.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/account/wallet', '/admin/currency', '/admin/ads', '/admin/settings/payment'],
    fields: FIELDS_J,
    validateInputs: validateJ,
    buildRpcPayload: (v, opts) =>
      stripNulls({
        mode: !opts.isStaff && (v.mode === 'provider_cost' || v.mode === 'partner_payout') ? 'ad_budget' : (v.mode ?? 'ad_budget'),
        placement_code: v.placement_code,
        max_cpc_minor: v.max_cpc_minor,
        daily_budget_minor: v.daily_budget_minor,
        valid_clicks: v.valid_clicks,
        spent_today_minor: v.spent_today_minor,
        base_minor: v.base_minor,
        currency: v.currency,
        to_currency: v.to_currency,
        provider_code: v.provider_code,
        paid_minor: v.paid_minor,
        already_refunded_minor: v.already_refunded_minor,
        pending_refund_minor: v.pending_refund_minor,
        ...(opts.isStaff
          ? {
              exchange_rate: v.exchange_rate,
              partner_id: v.partner_id,
              months_active: v.months_active,
              gmv_minor: v.gmv_minor,
              merchant_plan_fee_minor: v.merchant_plan_fee_minor,
              refunded_minor: v.refunded_minor,
            }
          : {}),
      }),
    nextActions: [
      { id: 'cust-wallet', label: 'Open Wallet', variant: 'primary', audience: 'customer', buildHref: () => '/account/wallet' },
      { id: 'cust-stmt', label: 'Wallet Statements', variant: 'secondary', audience: 'customer', buildHref: () => '/account/wallet/statement' },
      { id: 'staff-ads', label: 'Open Advertising Admin', variant: 'primary', audience: 'staff', buildHref: () => '/admin/ads' },
      { id: 'staff-currency', label: 'Open Currency & FX', variant: 'secondary', audience: 'staff', buildHref: () => '/admin/currency' },
      { id: 'staff-partners', label: 'Open Sales Partners', variant: 'secondary', audience: 'staff', buildHref: () => '/office/dropship/partners' },
    ],
  };

  const K: CalculatorSpec = {
    code: 'K',
    slug: 'profitability',
    title: 'Internal Profitability & Break-Even',
    shortTitle: 'Profitability',
    description:
      'Staff Finance/Admin only: estimated vs actual contribution & operating profitability; unknown costs always display Unknown — cost not entered (never zero or false profit).',
    audience: 'staff',
    department: 'WALLET',
    rpcName: PRICING_CALCULATOR_REGISTRY.K.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/admin/pricing/profitability', '/office/orders/[id]', '/office/dropship/[id]', '/admin/finance'],
    fields: FIELDS_K,
    validateInputs: validateK,
    buildRpcPayload: (v, opts) => {
      if (!opts.isStaff) return {};
      return stripNulls({
        mode: v.mode ?? 'estimated',
        from_date: v.from_date,
        to_date: v.to_date,
        revenue_minor: v.revenue_minor,
        goods_cost_basis: v.goods_cost_basis ?? 'stock_purchases',
        goods_cost_minor: v.goods_cost_minor,
        has_shipping: Boolean(v.has_shipping),
        carrier_cost_minor: v.carrier_cost_minor,
        warehouse_cost_minor: v.warehouse_cost_minor,
        processor_fee_minor: v.processor_fee_minor,
        bank_fee_minor: v.bank_fee_minor,
        partner_commission_minor: v.partner_commission_minor,
        refund_minor: v.refund_minor,
        fixed_opex_minor: v.fixed_opex_minor,
        currency: v.currency,
      });
    },
    nextActions: [
      { id: 'staff-prof', label: 'Open Profitability & OpEx', variant: 'primary', audience: 'staff', buildHref: () => '/admin/pricing/profitability' },
      { id: 'staff-cc', label: 'Open Cost Centres', variant: 'secondary', audience: 'staff', buildHref: () => '/admin/finance/cost-centres' },
    ],
  };

  const L: CalculatorSpec = {
    code: 'L',
    slug: 'consolidated-quote',
    title: 'Consolidated Quote Builder',
    shortTitle: 'Consolidated Quote',
    description:
      'Combines compatible product, service, expense, and credit lines under one reference, flags §8 overlaps, assigns one division, reconciles deposits, supports split fulfilment, charges zero calculator fee, and freezes quotes.',
    audience: 'both',
    department: 'SRC',
    rpcName: PRICING_CALCULATOR_REGISTRY.L.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/admin/pricing/calculators/L', '/account/calculators/L'],
    fields: FIELDS_L,
    validateInputs: validateL,
    buildRpcPayload: (v) => {
      const rawItems = Array.isArray(v.items) ? (v.items as Array<Record<string, unknown>>) : [];
      const items = rawItems.map((row) => {
        const calcType = String(row.calc_type ?? 'event');
        const lineKind = String(row.line_kind ?? 'service');
        const serviceCode = row.service_code ? String(row.service_code) : undefined;
        const divisionCode = String(row.division_code ?? 'SRC');
        const refId = String(row.ref_id ?? v.quote_ref ?? 'CONSOL');
        const fulfilmentMode = row.fulfilment_mode ? String(row.fulfilment_mode) : undefined;
        const qty = Number(row.qty ?? 1);
        const amt = row.amount_minor != null ? Number(row.amount_minor) : undefined;
        const country = row.country ? String(row.country) : undefined;

        const subInputs: Record<string, unknown> = {
          qty,
          ...(country ? { country } : {}),
        };
        if (calcType === 'sourcing' && amt != null) {
          subInputs.order_value_minor = amt;
        } else if (calcType === 'dropship') {
          subInputs.method = fulfilmentMode === 'self_ship' ? 'self_ship' : 'standard';
          if (subInputs.method !== 'self_ship') {
            subInputs.country = country || 'US';
            subInputs.weight = 500;
            subInputs.weight_unit = 'g';
          }
          if (amt != null) subInputs.lines = [{ qty, unit_sell_minor: amt }];
        } else if (calcType === 'shipping') {
          subInputs.division_code = divisionCode;
          subInputs.method = fulfilmentMode === 'self_ship' ? 'self_ship' : 'standard';
          if (subInputs.method !== 'self_ship') {
            subInputs.country = country || 'US';
            subInputs.weight = 500;
            subInputs.weight_unit = 'g';
          }
        } else if (calcType === 'turnkey') {
          subInputs.mode = 'project';
          if (amt != null && lineKind === 'expense') {
            subInputs.expenses = [{ expense_kind: serviceCode || 'expense', qty, rebill_minor: amt }];
          } else if (amt != null && lineKind === 'product') {
            subInputs.quote_lines = [{ label: serviceCode || 'Equipment', qty, unit_sell_minor: amt }];
          }
        } else if (calcType === 'warehouse') {
          subInputs.mode = 'estimate';
        }

        return stripNulls({
          calc_type: calcType,
          line_kind: lineKind,
          service_code: serviceCode,
          division_code: divisionCode,
          ref_id: refId,
          fulfilment_mode: fulfilmentMode,
          deposit_paid_minor: Number(row.deposit_paid_minor ?? 0),
          inputs: subInputs,
        });
      });

      return stripNulls({
        quote_ref: v.quote_ref ?? 'Q-CONSOL-1',
        primary_division_code: v.primary_division_code,
        items,
        currency: v.currency,
      });
    },
    nextActions: [
      { id: 'req-quote', label: 'Request a quote', variant: 'primary', audience: 'customer', buildHref: () => '/request/sourcing' },
      { id: 'my-orders', label: 'View My Orders', variant: 'secondary', audience: 'customer', buildHref: () => '/account/orders' },
      { id: 'staff-pricing', label: 'Open Pricing Hub', variant: 'primary', audience: 'staff', buildHref: () => '/admin/pricing' },
      { id: 'staff-leakage', label: 'Open Revenue Leakage', variant: 'secondary', audience: 'staff', buildHref: () => '/admin/pricing/leakage' },
    ],
  };

  return { G, H, I, J, K, L };
}

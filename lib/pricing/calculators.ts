import { money as formatCoreMoney } from '@/lib/format';
import { PRICING_CALCULATOR_REGISTRY } from './engine';
import { buildCalculatorsGLSpecs } from './calculators-g-l';
import type { PricingCalculationResult, PricingCalculatorCode, PricingDepartment } from './types';

/**
 * Pricing v2 Calculator Registry & Input Schemas (A–L).
 *
 * Shared between staff (/admin/pricing/calculators), customer (/account/calculators),
 * and embedded Estimate panels. Worker PV2-UI4b builds G–L on top of this module.
 *
 * INVARIANTS:
 * - Zero commercial values, rates, percentages, limits, or opex numbers anywhere.
 * - Zero client-side pricing/margin/rounding arithmetic (PostgreSQL is sole authority).
 * - Safe for client + server imports (no server-only dependencies).
 */

export type CalculatorAudience = 'customer' | 'staff' | 'both';
export type CalculatorBuildStatus = 'built' | 'pending';

export interface SavedCalculationSummary {
  id: string;
  calc_code: string;
  currency: string;
  total_minor: number | null;
  total_due_now_minor: number | null;
  total_due_later_minor: number | null;
  requires_quote: boolean;
  formula_summary: string | null;
  inputs: Record<string, unknown>;
  lines: PricingCalculationResult['lines'];
  inclusions: PricingCalculationResult['inclusions'];
  exclusions: PricingCalculationResult['exclusions'];
  assumptions: string[];
  subtotal_minor: number | null;
  discount_minor: number;
  surcharge_minor: number;
  tax_minor: number;
  blocked_reasons: string[];
  valid_until: string | null;
  created_at: string;
}

export interface CalculatorSelectOption {
  readonly value: string;
  readonly label: string;
  readonly staffOnly?: boolean;
}

export interface CalculatorUnitOption {
  readonly value: string;
  readonly label: string;
}

export interface CalculatorRepeaterColumnSpec {
  readonly name: string;
  readonly label: string;
  readonly type: 'text' | 'integer' | 'number' | 'money_minor' | 'select' | 'boolean';
  readonly unit?: string;
  readonly options?: readonly CalculatorSelectOption[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly placeholder?: string;
  readonly defaultValue?: string | number | boolean;
  readonly staffOnly?: boolean;
}

export interface CalculatorFieldSpec {
  readonly name: string;
  readonly label: string;
  readonly type: 'number' | 'integer' | 'money_minor' | 'select' | 'boolean' | 'date' | 'text' | 'uuid' | 'repeater';
  readonly required?: boolean;
  readonly unit?: string;
  readonly unitOptions?: readonly CalculatorUnitOption[];
  readonly unitField?: string;
  readonly defaultUnit?: string;
  readonly options?: readonly CalculatorSelectOption[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly placeholder?: string;
  readonly helpText?: string;
  readonly defaultValue?: unknown;
  readonly staffOnly?: boolean;
  /** Optional visibility predicate on the current form values. */
  readonly visibleWhen?: (values: Record<string, unknown>) => boolean;
  /** Column schema when type === 'repeater'. */
  readonly columns?: readonly CalculatorRepeaterColumnSpec[];
  readonly itemLabel?: string;
}

export interface CalculatorNextAction {
  readonly id: string;
  readonly label: string;
  readonly variant?: 'primary' | 'secondary' | 'dark';
  readonly audience?: CalculatorAudience;
  readonly whenRequiresQuote?: boolean;
  readonly buildHref: (inputs: Record<string, unknown>, result: PricingCalculationResult | null) => string;
}

export interface CalculatorValidationResult {
  ok: true;
  value: Record<string, unknown>;
}

export interface CalculatorValidationError {
  ok: false;
  fieldErrors: Record<string, string>;
  formError?: string;
}

export interface CalculatorSpec {
  readonly code: PricingCalculatorCode;
  readonly slug: string;
  readonly title: string;
  readonly shortTitle: string;
  readonly description: string;
  readonly audience: CalculatorAudience;
  readonly department: PricingDepartment;
  readonly rpcName: string;
  readonly buildStatus: CalculatorBuildStatus;
  readonly embedRoutes: readonly string[];
  readonly fields: readonly CalculatorFieldSpec[];
  readonly nextActions: readonly CalculatorNextAction[];
  readonly validateInputs: (
    raw: Record<string, unknown>,
    opts: { isStaff: boolean },
  ) => CalculatorValidationResult | CalculatorValidationError;
  readonly buildRpcPayload: (validated: Record<string, unknown>, opts: { isStaff: boolean }) => Record<string, unknown>;
}

export const SUPPORTED_PRICING_CURRENCIES: readonly CalculatorSelectOption[] = [
  { value: 'USD', label: 'USD (US Dollar)' },
  { value: 'AED', label: 'AED (UAE Dirham)' },
  { value: 'CNY', label: 'CNY (Chinese Yuan)' },
  { value: 'EUR', label: 'EUR (Euro)' },
  { value: 'GBP', label: 'GBP (British Pound)' },
  { value: 'SAR', label: 'SAR (Saudi Riyal)' },
  { value: 'KWD', label: 'KWD (Kuwaiti Dinar)' },
  { value: 'JPY', label: 'JPY (Japanese Yen)' },
] as const;

export const MONEY_INPUT_UNITS: readonly CalculatorUnitOption[] = [
  { value: 'minor', label: 'Minor units (cents/fils)' },
  { value: 'major', label: 'Major units (e.g. dollars)' },
] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_COUNTRY_RE = /^[A-Z]{2}$/;
const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

/** Mirrors Postgres pricing_currency_exponent(p_currency). */
export function currencyExponent(currency: string | null | undefined): number {
  const cur = (currency ?? 'USD').trim().toUpperCase();
  if (cur === 'KWD' || cur === 'BHD' || cur === 'OMR' || cur === 'JOD' || cur === 'TND') return 3;
  if (cur === 'JPY' || cur === 'KRW' || cur === 'VND') return 0;
  return 2;
}

/**
 * Exact string decimal shift from major units text -> integer minor units (zero float rounding).
 * Returns null when invalid or exceeding currency decimal precision.
 */
export function parseMajorToMinor(raw: string, currency = 'USD'): number | null {
  const s = raw.trim().replace(/,/g, '');
  if (!s) return null;
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const exp = currencyExponent(currency);
  const [whole, frac = ''] = s.split('.');
  if (exp === 0) {
    if (frac.length > 0 && !/^0+$/.test(frac)) return null;
    const n = Number(whole);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (frac.length > exp) return null;
  const padded = `${whole}${frac.padEnd(exp, '0')}`;
  const n = Number(padded);
  return Number.isSafeInteger(n) ? n : null;
}

/** Exact integer minor -> major decimal string for editing. */
export function formatMinorToMajorString(minor: number, currency = 'USD'): string {
  const exp = currencyExponent(currency);
  const abs = Math.abs(Math.trunc(minor));
  const sign = minor < 0 ? '-' : '';
  if (exp === 0) return `${sign}${abs}`;
  const digits = String(abs).padStart(exp + 1, '0');
  const whole = digits.slice(0, -exp);
  const frac = digits.slice(-exp);
  return `${sign}${whole}.${frac}`;
}

/** Format minor units for display in any ISO currency, delegating USD/CNY to lib/format.ts. */
export function formatMoneyMinor(minor: number | null | undefined, currency: string | null | undefined = 'USD'): string {
  if (minor === null || minor === undefined) return '—';
  const cur = (currency ?? 'USD').trim().toUpperCase() || 'USD';
  if (cur === 'USD' || cur === 'CNY') {
    return formatCoreMoney(minor, cur);
  }
  const exp = currencyExponent(cur);
  const factor = Math.pow(10, exp);
  const val = Number(minor) / factor;
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(val);
  return `${cur} ${formatted}`;
}

/** Parse minor or major money field input value into integer minor units (never coerces empty to 0). */
export function parseMoneyInput(
  raw: unknown,
  currency: string,
  unitMode: 'minor' | 'major' = 'minor',
): { empty: true; value: null } | { empty: false; value: number } | { empty: false; error: string } {
  if (raw === null || raw === undefined) return { empty: true, value: null };
  const s = String(raw).trim();
  if (s === '') return { empty: true, value: null };
  if (unitMode === 'major') {
    const parsed = parseMajorToMinor(s, currency);
    if (parsed === null) {
      return { empty: false, error: `Enter a non-negative amount with at most ${currencyExponent(currency)} decimals.` };
    }
    return { empty: false, value: parsed };
  }
  if (!/^\d+$/.test(s)) {
    return { empty: false, error: 'Enter a non-negative whole number in minor units.' };
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 0) {
    return { empty: false, error: 'Enter a valid non-negative amount.' };
  }
  return { empty: false, value: n };
}

function parseIntField(
  raw: unknown,
  opts: { required?: boolean; min?: number; max?: number; label: string },
): { value: number | null; error?: string } {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    if (opts.required) return { value: null, error: `${opts.label} is required.` };
    return { value: null };
  }
  const s = String(raw).trim();
  if (!/^-?\d+$/.test(s)) return { value: null, error: `${opts.label} must be a whole number.` };
  const n = Number(s);
  if (!Number.isSafeInteger(n)) return { value: null, error: `${opts.label} is out of range.` };
  if (opts.min !== undefined && n < opts.min) return { value: null, error: `${opts.label} must be at least ${opts.min}.` };
  if (opts.max !== undefined && n > opts.max) return { value: null, error: `${opts.label} must be at most ${opts.max}.` };
  return { value: n };
}

function validateCurrencyField(raw: unknown): { value: string; error?: string } {
  const cur = String(raw ?? 'USD').trim().toUpperCase() || 'USD';
  if (!ISO_CURRENCY_RE.test(cur)) {
    return { value: 'USD', error: 'Currency must be a 3-letter ISO code (e.g. USD).' };
  }
  return { value: cur };
}

function validateCountryField(raw: unknown): { value: string | null; error?: string } {
  const c = String(raw ?? '').trim().toUpperCase();
  if (!c) return { value: null };
  if (!ISO_COUNTRY_RE.test(c)) {
    return { value: null, error: 'Country must be a 2-letter ISO code (e.g. AE, US, GB).' };
  }
  return { value: c };
}

function validateUuidField(raw: unknown, label: string): { value: string | null; error?: string } {
  const s = String(raw ?? '').trim();
  if (!s) return { value: null };
  if (!UUID_RE.test(s)) return { value: null, error: `${label} must be a valid UUID.` };
  return { value: s };
}

function makeGenericValidator(
  fields: readonly CalculatorFieldSpec[],
  extraCheck?: (
    out: Record<string, unknown>,
    errors: Record<string, string>,
    ctx: { isStaff: boolean; raw: Record<string, unknown> },
  ) => void,
) {
  return (raw: Record<string, unknown>, opts: { isStaff: boolean }): CalculatorValidationResult | CalculatorValidationError => {
    const errors: Record<string, string> = {};
    const out: Record<string, unknown> = {};
    const curCheck = validateCurrencyField(raw.currency);
    const currency = curCheck.value;
    if (curCheck.error) errors.currency = curCheck.error;

    for (const f of fields) {
      if (f.staffOnly && !opts.isStaff) continue;
      if (f.visibleWhen && !f.visibleWhen(raw)) continue;

      const val = raw[f.name];
      if (f.name === 'currency') {
        out.currency = currency;
        continue;
      }

      if (f.type === 'boolean') {
        out[f.name] = Boolean(val);
        continue;
      }

      if (f.type === 'select' || f.type === 'text') {
        const s = String(val ?? '').trim();
        if (f.required && !s) {
          errors[f.name] = `${f.label} is required.`;
        } else if (f.name === 'country' && s) {
          const cc = validateCountryField(s);
          if (cc.error) errors[f.name] = cc.error;
          else out[f.name] = cc.value;
        } else {
          out[f.name] = s || null;
        }
        continue;
      }

      if (f.type === 'uuid') {
        const u = validateUuidField(val, f.label);
        if (u.error) errors[f.name] = u.error;
        else if (f.required && !u.value) errors[f.name] = `${f.label} is required.`;
        else out[f.name] = u.value;
        continue;
      }

      if (f.type === 'date') {
        const s = String(val ?? '').trim();
        if (!s) {
          if (f.required) errors[f.name] = `${f.label} is required.`;
          else out[f.name] = null;
        } else if (!ISO_DATE_RE.test(s)) {
          errors[f.name] = `${f.label} must use YYYY-MM-DD format.`;
        } else {
          out[f.name] = s;
        }
        continue;
      }

      if (f.type === 'integer') {
        const parsed = parseIntField(val, { required: f.required, min: f.min ?? 0, max: f.max, label: f.label });
        if (parsed.error) errors[f.name] = parsed.error;
        else out[f.name] = parsed.value;
        continue;
      }

      if (f.type === 'number') {
        const s = String(val ?? '').trim();
        if (!s) {
          if (f.required) errors[f.name] = `${f.label} is required.`;
          else out[f.name] = null;
        } else {
          const n = Number(s);
          if (!Number.isFinite(n)) errors[f.name] = `${f.label} must be a valid number.`;
          else if (f.min !== undefined && n < f.min) errors[f.name] = `${f.label} must be at least ${f.min}.`;
          else if (f.max !== undefined && n > f.max) errors[f.name] = `${f.label} must be at most ${f.max}.`;
          else out[f.name] = n;
        }
        continue;
      }

      if (f.type === 'money_minor') {
        const unitKey = `${f.name}__unit`;
        const unitMode = raw[unitKey] === 'major' ? 'major' : 'minor';
        const parsed = parseMoneyInput(val, currency, unitMode);
        if ('error' in parsed) {
          errors[f.name] = parsed.error;
        } else if (f.required && parsed.value === null) {
          errors[f.name] = `${f.label} is required.`;
        } else {
          out[f.name] = parsed.value;
        }
        continue;
      }

      if (f.type === 'repeater') {
        const rows = Array.isArray(val) ? val : [];
        const cleanRows: Record<string, unknown>[] = [];
        rows.forEach((rowObj, idx) => {
          if (!rowObj || typeof rowObj !== 'object') return;
          const r = rowObj as Record<string, unknown>;
          const cleanRow: Record<string, unknown> = {};
          for (const col of f.columns ?? []) {
            if (col.staffOnly && !opts.isStaff) continue;
            const cv = r[col.name];
            if (col.type === 'boolean') {
              cleanRow[col.name] = Boolean(cv);
            } else if (col.type === 'integer') {
              const p = parseIntField(cv, { min: col.min ?? 0, max: col.max, label: `${f.label} row ${idx + 1} ${col.label}` });
              if (p.error) errors[`${f.name}.${idx}.${col.name}`] = p.error;
              else if (p.value !== null) cleanRow[col.name] = p.value;
            } else if (col.type === 'number') {
              const cs = String(cv ?? '').trim();
              if (cs) {
                const n = Number(cs);
                if (!Number.isFinite(n) || (col.min !== undefined && n < col.min)) {
                  errors[`${f.name}.${idx}.${col.name}`] = `${col.label} must be valid.`;
                } else {
                  cleanRow[col.name] = n;
                }
              }
            } else if (col.type === 'money_minor') {
              const parsed = parseMoneyInput(cv, currency, 'minor');
              if ('error' in parsed) errors[`${f.name}.${idx}.${col.name}`] = parsed.error;
              else if (parsed.value !== null) cleanRow[col.name] = parsed.value;
            } else {
              const s = String(cv ?? '').trim();
              if (s) cleanRow[col.name] = s;
            }
          }
          if (Object.keys(cleanRow).length > 0) cleanRows.push(cleanRow);
        });
        out[f.name] = cleanRows;
      }
    }

    if (extraCheck) extraCheck(out, errors, { isStaff: opts.isStaff, raw });

    if (Object.keys(errors).length > 0) {
      return { ok: false, fieldErrors: errors, formError: Object.values(errors)[0] };
    }
    return { ok: true, value: out };
  };
}

function stripNulls(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out;
}

const CURRENCY_FIELD: CalculatorFieldSpec = {
  name: 'currency',
  label: 'Currency',
  type: 'select',
  options: SUPPORTED_PRICING_CURRENCIES,
  defaultValue: 'USD',
  unit: 'ISO-3',
  helpText: 'All amounts are evaluated server-side in this currency.',
};

/* ───────────────────────── Calculator A: Membership & Plan Comparison ───────────────────────── */
const FIELDS_A: readonly CalculatorFieldSpec[] = [
  {
    name: 'service_scope',
    label: 'Plan scope',
    type: 'select',
    defaultValue: 'all',
    options: [
      { value: 'all', label: 'All plans' },
      { value: 'dropship', label: 'Dropshipping' },
      { value: 'platform', label: 'Platform / SaaS' },
    ],
  },
  {
    name: 'billing_interval',
    label: 'Billing interval',
    type: 'select',
    defaultValue: 'monthly',
    options: [
      { value: 'monthly', label: 'Monthly' },
      { value: 'annual', label: 'Annual' },
    ],
  },
  CURRENCY_FIELD,
  { name: 'current_plan_code', label: 'Current plan code (optional)', type: 'text', placeholder: 'e.g. starter' },
  { name: 'seats', label: 'Team seats', type: 'integer', min: 0, defaultValue: 1, unit: 'seats' },
  { name: 'stores', label: 'Connected stores', type: 'integer', min: 0, defaultValue: 0, unit: 'stores' },
  { name: 'live_products', label: 'Live products', type: 'integer', min: 0, defaultValue: 0, unit: 'products' },
  { name: 'imports_month', label: 'Monthly imports', type: 'integer', min: 0, defaultValue: 0, unit: 'imports/mo' },
  { name: 'orders_month', label: 'Monthly orders', type: 'integer', min: 0, defaultValue: 0, unit: 'orders/mo' },
  { name: 'ai_usage', label: 'Monthly AI usage', type: 'integer', min: 0, defaultValue: 0, unit: 'requests/mo' },
  { name: 'rfqs_month', label: 'Monthly RFQs', type: 'integer', min: 0, defaultValue: 0, unit: 'RFQs/mo' },
  { name: 'promo_code', label: 'Promo code (optional)', type: 'text', placeholder: 'Optional code' },
];

/* ───────────────────────── Calculator B: RFQ & Sample ───────────────────────── */
const FIELDS_B: readonly CalculatorFieldSpec[] = [
  {
    name: 'request_kind',
    label: 'Request type',
    type: 'select',
    defaultValue: 'rfq',
    options: [
      { value: 'rfq', label: 'Sourcing RFQ' },
      { value: 'dropship_request', label: 'Dropship product request' },
      { value: 'sample', label: 'Sample order' },
    ],
  },
  {
    name: 'priority_tier',
    label: 'Priority tier',
    type: 'select',
    defaultValue: 'standard',
    visibleWhen: (v) => v.request_kind !== 'sample',
    options: [
      { value: 'standard', label: 'Standard' },
      { value: 'priority', label: 'Priority' },
    ],
  },
  {
    name: 'rfq_complexity',
    label: 'RFQ complexity',
    type: 'select',
    defaultValue: 'standard',
    visibleWhen: (v) => v.request_kind !== 'sample',
    options: [
      { value: 'standard', label: 'Standard lines' },
      { value: 'special', label: 'Special / multi-spec lines' },
    ],
  },
  {
    name: 'line_count',
    label: 'Line items',
    type: 'integer',
    min: 1,
    defaultValue: 1,
    unit: 'lines',
    visibleWhen: (v) => v.request_kind !== 'sample',
  },
  {
    name: 'qty',
    label: 'Quantity',
    type: 'integer',
    min: 1,
    defaultValue: 1,
    unit: 'units',
  },
  {
    name: 'sample_unit_price_minor',
    label: 'Sample unit price (optional)',
    type: 'money_minor',
    unitField: 'sample_unit_price_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
    visibleWhen: (v) => v.request_kind === 'sample',
    helpText: 'Leave empty if sample price is not quoted yet.',
  },
  {
    name: 'follow_on_order_minor',
    label: 'Follow-on bulk order value (optional)',
    type: 'money_minor',
    unitField: 'follow_on_order_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
    visibleWhen: (v) => v.request_kind === 'sample',
  },
  { name: 'country', label: 'Destination country (ISO-2)', type: 'text', placeholder: 'e.g. AE', unit: 'ISO-2' },
  { name: 'plan_code', label: 'Plan code (optional)', type: 'text', placeholder: 'Optional plan' },
  { name: 'promo_code', label: 'Promo code (optional)', type: 'text', placeholder: 'Optional code' },
  CURRENCY_FIELD,
];

/* ───────────────────────── Calculator C: Sourcing Commission & Resale ───────────────────────── */
const FIELDS_C: readonly CalculatorFieldSpec[] = [
  {
    name: 'mode',
    label: 'Pricing mode',
    type: 'select',
    defaultValue: 'auto',
    options: [
      { value: 'auto', label: 'Automatic (active rule)' },
      { value: 'commission', label: 'Purchasing commission' },
      { value: 'resale', label: 'Resale margin' },
    ],
  },
  { name: 'product_id', label: 'Product ID (optional)', type: 'uuid', placeholder: 'Product UUID' },
  { name: 'qty', label: 'Order quantity', type: 'integer', min: 1, required: true, defaultValue: 1, unit: 'units' },
  {
    name: 'order_value_minor',
    label: 'Goods order value (optional)',
    type: 'money_minor',
    unitField: 'order_value_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
    helpText: 'Optional total order value for commission tier evaluation.',
  },
  { name: 'country', label: 'Destination country (ISO-2)', type: 'text', placeholder: 'e.g. US', unit: 'ISO-2' },
  CURRENCY_FIELD,
  {
    name: 'supplier_cost_minor',
    label: 'Supplier unit cost (staff only)',
    type: 'money_minor',
    unitField: 'supplier_cost_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
    staffOnly: true,
    helpText: 'Internal supplier unit cost; never shown to customers.',
  },
  {
    name: 'markup_bp',
    label: 'Markup override (staff only)',
    type: 'integer',
    min: 0,
    unit: 'bp',
    staffOnly: true,
    helpText: 'Basis points (100 bp = 1%). Leave empty to use governed rule.',
  },
];

/* ───────────────────────── Calculator D: Branding (Package vs Standalone) ───────────────────────── */
const FIELDS_D: readonly CalculatorFieldSpec[] = [
  {
    name: 'artwork_route',
    label: 'Artwork route',
    type: 'select',
    defaultValue: 'package',
    options: [
      { value: 'package', label: 'Branding package (includes logo + included revisions)' },
      { value: 'standalone', label: 'Standalone artwork design' },
      { value: 'logo_only', label: 'Logo design only' },
    ],
  },
  { name: 'qty', label: 'Production units', type: 'integer', min: 1, required: true, defaultValue: 100, unit: 'units' },
  { name: 'revision_no', label: 'Proof revisions', type: 'integer', min: 0, defaultValue: 0, unit: 'revisions' },
  { name: 'custom_packaging', label: 'Include custom packaging', type: 'boolean', defaultValue: false },
  { name: 'pack_labour', label: 'Include custom pack labour', type: 'boolean', defaultValue: false },
  { name: 'sample_setup', label: 'Include brand sample setup', type: 'boolean', defaultValue: false },
  {
    name: 'methods',
    label: 'Physical branding methods',
    type: 'repeater',
    itemLabel: 'Method',
    defaultValue: [],
    columns: [
      {
        name: 'method_code',
        label: 'Method',
        type: 'select',
        defaultValue: 'pad',
        options: [
          { value: 'pad', label: 'Pad / silk print' },
          { value: 'laser', label: 'Laser engraving' },
          { value: 'uv', label: 'UV print' },
          { value: 'box', label: 'Branded box' },
          { value: 'inserts', label: 'Inserts / manuals' },
          { value: 'sticker', label: 'Custom sticker' },
        ],
      },
      {
        name: 'packaging_kind',
        label: 'Packaging',
        type: 'select',
        defaultValue: '',
        options: [
          { value: '', label: 'Default' },
          { value: 'standard', label: 'Standard' },
          { value: 'protective', label: 'Protective' },
          { value: 'branded', label: 'Branded' },
        ],
      },
      { name: 'qty', label: 'Units', type: 'integer', min: 1, defaultValue: 100, unit: 'units' },
      { name: 'colours', label: 'Colours', type: 'integer', min: 1, defaultValue: 1, unit: 'colours' },
    ],
  },
  { name: 'product_id', label: 'Product ID (optional)', type: 'uuid', placeholder: 'Product UUID' },
  { name: 'country', label: 'Destination country (ISO-2)', type: 'text', placeholder: 'e.g. AE', unit: 'ISO-2' },
  { name: 'promo_code', label: 'Promo code (optional)', type: 'text', placeholder: 'Optional code' },
  CURRENCY_FIELD,
  {
    name: 'cost_minor',
    label: 'Internal cost (staff only)',
    type: 'money_minor',
    unitField: 'cost_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
    staffOnly: true,
  },
];

/* ───────────────────────── Calculator E: Turnkey & China Visits ───────────────────────── */
const FIELDS_E: readonly CalculatorFieldSpec[] = [
  {
    name: 'mode',
    label: 'Calculation scope',
    type: 'select',
    defaultValue: 'project',
    options: [
      { value: 'project', label: 'Turnkey project & equipment' },
      { value: 'visit_china', label: 'Visit China trip' },
      { value: 'both', label: 'Combined project + Visit China' },
    ],
  },
  {
    name: 'service_code',
    label: 'Project service stage (optional)',
    type: 'select',
    defaultValue: '',
    visibleWhen: (v) => v.mode !== 'visit_china',
    options: [
      { value: '', label: 'None / equipment only' },
      { value: 'consultation', label: 'Consultation' },
      { value: 'layout_drawing', label: 'Layout drawing' },
      { value: 'process_qc', label: 'Process QC' },
      { value: 'factory_audit', label: 'Factory audit' },
      { value: 'pre_shipment_inspection', label: 'Pre-shipment inspection' },
      { value: 'account_manager', label: 'Account manager' },
      { value: 'coordination', label: 'Turnkey coordination' },
      { value: 'sourcing_quotes', label: 'Sourcing quotes' },
    ],
  },
  {
    name: 'drawing_version',
    label: 'Drawing version',
    type: 'integer',
    min: 1,
    unit: 'version',
    visibleWhen: (v) => v.mode !== 'visit_china' && v.service_code === 'layout_drawing',
  },
  {
    name: 'custom_branded',
    label: 'Custom branded project (uses custom deposit schedule)',
    type: 'boolean',
    defaultValue: false,
    visibleWhen: (v) => v.mode !== 'visit_china',
  },
  {
    name: 'include_coordination',
    label: 'Include coordination fee',
    type: 'boolean',
    defaultValue: false,
    visibleWhen: (v) => v.mode !== 'visit_china',
  },
  {
    name: 'start_on',
    label: 'Trip start date',
    type: 'date',
    visibleWhen: (v) => v.mode !== 'project',
  },
  {
    name: 'end_on',
    label: 'Trip end date',
    type: 'date',
    visibleWhen: (v) => v.mode !== 'project',
  },
  {
    name: 'travellers',
    label: 'Travellers',
    type: 'integer',
    min: 1,
    defaultValue: 1,
    unit: 'people',
    visibleWhen: (v) => v.mode !== 'project',
  },
  {
    name: 'visa_letters',
    label: 'Visa invitation letters',
    type: 'integer',
    min: 0,
    defaultValue: 0,
    unit: 'letters',
    visibleWhen: (v) => v.mode !== 'project',
  },
  {
    name: 'car_days',
    label: 'Car & driver days',
    type: 'integer',
    min: 0,
    defaultValue: 0,
    unit: 'days',
    visibleWhen: (v) => v.mode !== 'project',
  },
  {
    name: 'airport_pickups',
    label: 'Airport pickups',
    type: 'integer',
    min: 0,
    defaultValue: 0,
    unit: 'pickups',
    visibleWhen: (v) => v.mode !== 'project',
  },
  {
    name: 'hotel_help',
    label: 'Hotel booking assistance',
    type: 'boolean',
    defaultValue: false,
    visibleWhen: (v) => v.mode !== 'project',
  },
  {
    name: 'standalone',
    label: 'Standalone trip (without active project)',
    type: 'boolean',
    defaultValue: false,
    visibleWhen: (v) => v.mode === 'visit_china',
  },
  {
    name: 'quote_lines',
    label: 'Equipment & scope lines',
    type: 'repeater',
    itemLabel: 'Equipment line',
    defaultValue: [],
    visibleWhen: (v) => v.mode !== 'visit_china',
    columns: [
      { name: 'label', label: 'Item', type: 'text', placeholder: 'Machine / line' },
      { name: 'qty', label: 'Qty', type: 'integer', min: 1, defaultValue: 1, unit: 'units' },
      { name: 'unit_sell_minor', label: 'Unit sell (minor)', type: 'money_minor', unit: 'minor' },
      { name: 'cost_minor', label: 'Factory cost (staff)', type: 'money_minor', unit: 'minor', staffOnly: true },
    ],
  },
  {
    name: 'person_days',
    label: 'Specialist person-days',
    type: 'repeater',
    itemLabel: 'Role',
    defaultValue: [],
    visibleWhen: (v) => v.mode !== 'visit_china',
    columns: [
      { name: 'role_code', label: 'Role code', type: 'text', placeholder: 'e.g. engineer' },
      { name: 'days', label: 'Days', type: 'number', min: 0, defaultValue: 1, unit: 'days' },
      { name: 'overtime_hours', label: 'Overtime', type: 'number', min: 0, defaultValue: 0, unit: 'hours' },
      { name: 'travel_days', label: 'Travel', type: 'number', min: 0, defaultValue: 0, unit: 'days' },
    ],
  },
  {
    name: 'expenses',
    label: 'Rebilled project expenses',
    type: 'repeater',
    itemLabel: 'Expense',
    defaultValue: [],
    visibleWhen: (v) => v.mode !== 'visit_china',
    columns: [
      { name: 'expense_kind', label: 'Kind', type: 'text', placeholder: 'e.g. travel' },
      { name: 'qty', label: 'Qty', type: 'number', min: 0, defaultValue: 1 },
      { name: 'rebill_minor', label: 'Rebill amount (minor)', type: 'money_minor', unit: 'minor' },
    ],
  },
  CURRENCY_FIELD,
  {
    name: 'proposed_fee_minor',
    label: 'Proposed fee override (staff only)',
    type: 'money_minor',
    unitField: 'proposed_fee_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
    staffOnly: true,
    visibleWhen: (v) => v.mode !== 'visit_china',
  },
];

/* ───────────────────────── Calculator F: MOQ Pool ───────────────────────── */
const FIELDS_F: readonly CalculatorFieldSpec[] = [
  { name: 'pool_id', label: 'Pool ID (optional)', type: 'uuid', placeholder: 'Pool UUID' },
  { name: 'product_id', label: 'Product ID (optional)', type: 'uuid', placeholder: 'Product UUID' },
  { name: 'pledge_qty', label: 'Your pledge quantity', type: 'integer', min: 1, required: true, defaultValue: 10, unit: 'units' },
  { name: 'target_qty', label: 'Pool target quantity (optional)', type: 'integer', min: 1, unit: 'units' },
  { name: 'funded_qty', label: 'Funded (paid) units (optional)', type: 'integer', min: 0, unit: 'units' },
  { name: 'reserved_qty', label: 'Reserved (pending) units (optional)', type: 'integer', min: 0, unit: 'units' },
  {
    name: 'max_unit_price_minor',
    label: 'Max unit price cap (optional)',
    type: 'money_minor',
    unitField: 'max_unit_price_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
  },
  {
    name: 'paid_deposit_minor',
    label: 'Deposit already paid (optional)',
    type: 'money_minor',
    unitField: 'paid_deposit_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
  },
  {
    name: 'pool_status',
    label: 'Pool status',
    type: 'select',
    defaultValue: 'open',
    options: [
      { value: 'open', label: 'Open' },
      { value: 'locked', label: 'Locked (waiting balances)' },
      { value: 'confirmed', label: 'Confirmed' },
      { value: 'failed', label: 'Failed / expired' },
      { value: 'cancelled', label: 'Cancelled' },
    ],
  },
  { name: 'country', label: 'Destination country (ISO-2)', type: 'text', placeholder: 'e.g. AE', unit: 'ISO-2' },
  CURRENCY_FIELD,
  {
    name: 'supplier_unit_cost_minor',
    label: 'Supplier unit cost (staff only)',
    type: 'money_minor',
    unitField: 'supplier_unit_cost_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
    staffOnly: true,
  },
  {
    name: 'unit_price_minor',
    label: 'Unit price override (staff simulation)',
    type: 'money_minor',
    unitField: 'unit_price_minor__unit',
    unitOptions: MONEY_INPUT_UNITS,
    staffOnly: true,
  },
];

/* ───────────────────────── Calculators G–L Specs (PV2-UI4b: lib/pricing/calculators-g-l.ts) ───────────────────────── */
const SPECS_GL = buildCalculatorsGLSpecs({
  SUPPORTED_PRICING_CURRENCIES,
  MONEY_INPUT_UNITS,
  CURRENCY_FIELD,
  stripNulls,
  makeGenericValidator,
  validateCountryField,
  validateUuidField,
  parseIntField,
});

export const CALCULATOR_SPECS: Record<PricingCalculatorCode, CalculatorSpec> = {
  A: {
    code: 'A',
    slug: 'membership',
    title: 'Membership & Plan Comparison',
    shortTitle: 'Plans & Membership',
    description: 'Compare eligible plans from actual usage (seats, stores, products, imports, orders, AI, RFQs); recommends lowest eligible total without auto-upgrading.',
    audience: 'both',
    department: 'SAAS',
    rpcName: PRICING_CALCULATOR_REGISTRY.A.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/account/invoices', '/account/dropship/billing', '/admin/finance/saas'],
    fields: FIELDS_A,
    validateInputs: makeGenericValidator(FIELDS_A),
    buildRpcPayload: (v) =>
      stripNulls({
        service_scope: v.service_scope,
        billing_interval: v.billing_interval,
        currency: v.currency,
        current_plan_code: v.current_plan_code,
        promo_code: v.promo_code,
        actual_usage: {
          seats: v.seats ?? 0,
          stores: v.stores ?? 0,
          live_products: v.live_products ?? 0,
          imports_month: v.imports_month ?? 0,
          orders_month: v.orders_month ?? 0,
          ai_usage: v.ai_usage ?? 0,
          rfqs_month: v.rfqs_month ?? 0,
        },
      }),
    nextActions: [
      {
        id: 'manage-saas',
        label: 'View Plans & Invoices',
        variant: 'primary',
        audience: 'customer',
        buildHref: () => '/account/invoices',
      },
      {
        id: 'ds-billing',
        label: 'Dropship Plan & Billing',
        variant: 'secondary',
        audience: 'customer',
        buildHref: () => '/account/dropship/billing',
      },
      {
        id: 'quote-plan',
        label: 'Request a quote',
        variant: 'primary',
        audience: 'customer',
        whenRequiresQuote: true,
        buildHref: () => '/request/sourcing',
      },
      {
        id: 'staff-saas',
        label: 'Open SaaS Billing',
        variant: 'secondary',
        audience: 'staff',
        buildHref: () => '/admin/finance/saas',
      },
    ],
  },

  B: {
    code: 'B',
    slug: 'rfq-sample',
    title: 'RFQ & Sample Fee Estimator',
    shortTitle: 'RFQ & Sample',
    description: 'Evaluates trial allowances, RFQ credits, priority/complexity surcharges, sample handling, and follow-on order sample credits.',
    audience: 'both',
    department: 'SRC',
    rpcName: PRICING_CALCULATOR_REGISTRY.B.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/request/[type]', '/account/dropship/requests', '/office/rfqs/[id]'],
    fields: FIELDS_B,
    validateInputs: makeGenericValidator(FIELDS_B),
    buildRpcPayload: (v) =>
      stripNulls({
        request_kind: v.request_kind,
        priority_tier: v.priority_tier,
        rfq_complexity: v.rfq_complexity,
        line_count: v.line_count,
        qty: v.qty,
        sample_unit_price_minor: v.sample_unit_price_minor,
        follow_on_order_minor: v.follow_on_order_minor,
        country: v.country,
        plan_code: v.plan_code,
        promo_code: v.promo_code,
        currency: v.currency,
      }),
    nextActions: [
      {
        id: 'submit-rfq',
        label: 'Request a quote',
        variant: 'primary',
        audience: 'customer',
        buildHref: (inputs) => {
          const kind = inputs.request_kind === 'sample' ? 'sample' : inputs.request_kind === 'dropship_request' ? 'dropship' : 'sourcing';
          const base = kind === 'dropship' ? '/account/dropship/requests' : `/request/${kind}`;
          const qs = new URLSearchParams();
          if (inputs.qty) qs.set('qty', String(inputs.qty));
          if (inputs.country) qs.set('country', String(inputs.country));
          const str = qs.toString();
          return str && kind !== 'dropship' ? `${base}?${str}` : base;
        },
      },
      {
        id: 'my-requests',
        label: 'View My Requests',
        variant: 'secondary',
        audience: 'customer',
        buildHref: () => '/account/sourcing',
      },
      {
        id: 'staff-rfqs',
        label: 'Open RFQ Queue',
        variant: 'secondary',
        audience: 'staff',
        buildHref: () => '/office/rfqs',
      },
    ],
  },

  C: {
    code: 'C',
    slug: 'sourcing',
    title: 'Sourcing Commission & Resale',
    shortTitle: 'Sourcing',
    description: 'Evaluates product bulk tiers, purchasing commissions, floors/caps, and resale pricing (staff cost/margin isolated from customers).',
    audience: 'both',
    department: 'SRC',
    rpcName: PRICING_CALCULATOR_REGISTRY.C.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/p/[slug]', '/shop/products/[slug]', '/office/rfqs/[id]'],
    fields: FIELDS_C,
    validateInputs: makeGenericValidator(FIELDS_C),
    buildRpcPayload: (v, opts) =>
      stripNulls({
        mode: v.mode,
        product_id: v.product_id,
        qty: v.qty,
        order_value_minor: v.order_value_minor,
        country: v.country,
        currency: v.currency,
        ...(opts.isStaff
          ? {
              supplier_cost_minor: v.supplier_cost_minor,
              markup_bp: v.markup_bp,
            }
          : {}),
      }),
    nextActions: [
      {
        id: 'request-sourcing-quote',
        label: 'Request a quote',
        variant: 'primary',
        audience: 'customer',
        buildHref: (inputs) => {
          const qs = new URLSearchParams();
          if (inputs.product_id) qs.set('product', String(inputs.product_id));
          if (inputs.qty) qs.set('qty', String(inputs.qty));
          if (inputs.country) qs.set('country', String(inputs.country));
          const s = qs.toString();
          return s ? `/request/sourcing?${s}` : '/request/sourcing';
        },
      },
      {
        id: 'browse-products',
        label: 'Browse Catalogue',
        variant: 'secondary',
        audience: 'customer',
        buildHref: () => '/products',
      },
      {
        id: 'staff-rfqs',
        label: 'Open RFQ Queue',
        variant: 'secondary',
        audience: 'staff',
        buildHref: () => '/office/rfqs',
      },
    ],
  },

  D: {
    code: 'D',
    slug: 'branding',
    title: 'Branding (Package vs Standalone)',
    shortTitle: 'Make My Brand',
    description: 'Calculates branding artwork route, included vs extra proof revisions, physical branding methods, custom packaging, pack labour, and deposit split.',
    audience: 'both',
    department: 'MMB',
    rpcName: PRICING_CALCULATOR_REGISTRY.D.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/account/brand', '/request/brand', '/make-my-brand', '/admin/brand-projects/[id]'],
    fields: FIELDS_D,
    validateInputs: makeGenericValidator(FIELDS_D),
    buildRpcPayload: (v, opts) =>
      stripNulls({
        artwork_route: v.artwork_route,
        qty: v.qty,
        revision_no: v.revision_no ?? 0,
        custom_packaging: Boolean(v.custom_packaging),
        pack_labour: Boolean(v.pack_labour),
        sample_setup: Boolean(v.sample_setup),
        methods: Array.isArray(v.methods) ? v.methods : [],
        product_id: v.product_id,
        country: v.country,
        promo_code: v.promo_code,
        currency: v.currency,
        ...(opts.isStaff ? { cost_minor: v.cost_minor } : {}),
      }),
    nextActions: [
      {
        id: 'start-brand',
        label: 'Request a quote',
        variant: 'primary',
        audience: 'customer',
        buildHref: (inputs) => (inputs.product_id ? `/request/brand?product=${encodeURIComponent(String(inputs.product_id))}` : '/request/brand'),
      },
      {
        id: 'my-brand-projects',
        label: 'My Brand Projects',
        variant: 'secondary',
        audience: 'customer',
        buildHref: () => '/account/brand',
      },
      {
        id: 'staff-brand',
        label: 'Open Brand Projects',
        variant: 'secondary',
        audience: 'staff',
        buildHref: () => '/admin/brand-projects',
      },
    ],
  },

  E: {
    code: 'E',
    slug: 'turnkey',
    title: 'Turnkey & China Visits',
    shortTitle: 'Turnkey & Visits',
    description: 'Estimates turnkey project phases, equipment quotes, layout drawing allowances, AM waiver, Visit China trips, and milestone deposits.',
    audience: 'both',
    department: 'TK',
    rpcName: PRICING_CALCULATOR_REGISTRY.E.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/account/turnkey/[code]', '/turnkey/services', '/admin/turnkey/projects/[code]'],
    fields: FIELDS_E,
    validateInputs: makeGenericValidator(FIELDS_E, (out, errors) => {
      if (out.mode !== 'project' && out.start_on && out.end_on && String(out.end_on) < String(out.start_on)) {
        errors.end_on = 'Trip end date must be on or after the start date.';
      }
    }),
    buildRpcPayload: (v, opts) =>
      stripNulls({
        mode: v.mode,
        service_code: v.service_code,
        drawing_version: v.drawing_version,
        custom_branded: Boolean(v.custom_branded),
        include_coordination: Boolean(v.include_coordination),
        start_on: v.start_on,
        end_on: v.end_on,
        travellers: v.travellers,
        visa_letters: v.visa_letters,
        car_days: v.car_days,
        airport_pickups: v.airport_pickups,
        hotel_help: Boolean(v.hotel_help),
        standalone: Boolean(v.standalone),
        quote_lines: Array.isArray(v.quote_lines) ? v.quote_lines : [],
        person_days: Array.isArray(v.person_days) ? v.person_days : [],
        expenses: Array.isArray(v.expenses) ? v.expenses : [],
        currency: v.currency,
        ...(opts.isStaff ? { proposed_fee_minor: v.proposed_fee_minor } : {}),
      }),
    nextActions: [
      {
        id: 'start-turnkey',
        label: 'Request a quote',
        variant: 'primary',
        audience: 'customer',
        buildHref: () => '/account/turnkey/new',
      },
      {
        id: 'my-turnkey',
        label: 'My Turnkey Projects',
        variant: 'secondary',
        audience: 'customer',
        buildHref: () => '/account/turnkey',
      },
      {
        id: 'staff-turnkey',
        label: 'Open Turnkey Projects',
        variant: 'secondary',
        audience: 'staff',
        buildHref: () => '/admin/turnkey',
      },
    ],
  },

  F: {
    code: 'F',
    slug: 'moq-pool',
    title: 'MOQ Pool Allocation & Settlement',
    shortTitle: 'MOQ Pool',
    description: 'Calculates funded vs reserved pool units, shortage to target, escrow deposit vs balance due, and refund/max-price guards.',
    audience: 'both',
    department: 'POOL',
    rpcName: PRICING_CALCULATOR_REGISTRY.F.rpcName,
    buildStatus: 'built',
    embedRoutes: ['/pool/[code]', '/shop/pools/[id]', '/account/pools', '/admin/pools'],
    fields: FIELDS_F,
    validateInputs: makeGenericValidator(FIELDS_F),
    buildRpcPayload: (v, opts) =>
      stripNulls({
        pool_id: v.pool_id,
        product_id: v.product_id,
        pledge_qty: v.pledge_qty,
        target_qty: v.target_qty,
        funded_qty: v.funded_qty,
        reserved_qty: v.reserved_qty,
        max_unit_price_minor: v.max_unit_price_minor,
        paid_deposit_minor: v.paid_deposit_minor,
        pool_status: v.pool_status,
        country: v.country,
        currency: v.currency,
        ...(opts.isStaff
          ? {
              supplier_unit_cost_minor: v.supplier_unit_cost_minor,
              unit_price_minor: v.unit_price_minor,
            }
          : {}),
      }),
    nextActions: [
      {
        id: 'browse-pools',
        label: 'Browse Open Pools',
        variant: 'secondary',
        audience: 'customer',
        buildHref: () => '/pools',
      },
      {
        id: 'my-pools',
        label: 'My Group Buys',
        variant: 'secondary',
        audience: 'customer',
        buildHref: () => '/account/pools',
      },
      {
        id: 'pool-quote',
        label: 'Request a quote',
        variant: 'primary',
        audience: 'customer',
        whenRequiresQuote: true,
        buildHref: (inputs) => (inputs.product_id ? `/request/sourcing?product=${encodeURIComponent(String(inputs.product_id))}` : '/request/sourcing'),
      },
      {
        id: 'staff-pools',
        label: 'Manage Group Buying',
        variant: 'secondary',
        audience: 'staff',
        buildHref: () => '/admin/pools',
      },
    ],
  },

  G: SPECS_GL.G,
  H: SPECS_GL.H,
  I: SPECS_GL.I,
  J: SPECS_GL.J,
  K: SPECS_GL.K,
  L: SPECS_GL.L,
};

export const CALCULATOR_LIST: readonly CalculatorSpec[] = [
  CALCULATOR_SPECS.A,
  CALCULATOR_SPECS.B,
  CALCULATOR_SPECS.C,
  CALCULATOR_SPECS.D,
  CALCULATOR_SPECS.E,
  CALCULATOR_SPECS.F,
  CALCULATOR_SPECS.G,
  CALCULATOR_SPECS.H,
  CALCULATOR_SPECS.I,
  CALCULATOR_SPECS.J,
  CALCULATOR_SPECS.K,
  CALCULATOR_SPECS.L,
] as const;

export const CUSTOMER_CALCULATOR_LIST: readonly CalculatorSpec[] = CALCULATOR_LIST.filter(
  (c) => c.audience !== 'staff',
);

export function getCalculatorSpec(codeOrSlug: string): CalculatorSpec | null {
  const norm = (codeOrSlug ?? '').trim().toLowerCase();
  if (!norm) return null;
  const upper = norm.toUpperCase() as PricingCalculatorCode;
  if (upper in CALCULATOR_SPECS) return CALCULATOR_SPECS[upper];
  return CALCULATOR_LIST.find((c) => c.slug === norm) ?? null;
}

export function getDefaultInputs(
  spec: CalculatorSpec,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const base: Record<string, unknown> = {};
  for (const f of spec.fields) {
    if (f.defaultValue !== undefined) {
      base[f.name] = Array.isArray(f.defaultValue)
        ? f.defaultValue.map((x) => (x && typeof x === 'object' ? { ...(x as Record<string, unknown>) } : x))
        : f.defaultValue;
    } else if (f.type === 'boolean') {
      base[f.name] = false;
    } else if (f.type === 'repeater') {
      base[f.name] = [];
    } else {
      base[f.name] = '';
    }
    if (f.unitField) {
      base[f.unitField] = f.defaultUnit ?? (f.type === 'money_minor' ? 'minor' : (f.unitOptions?.[0]?.value ?? ''));
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined && v !== null) {
      base[k] = v;
    }
  }
  return base;
}

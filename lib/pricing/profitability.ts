import { money } from '@/lib/format';
import { zonedDateTimeToUtcIso } from '@/lib/pricing/versions';

/**
 * Pure types and fail-closed formatting/validation helpers for Pricing v2 Profitability & Operating Expenses (M334).
 * Rate-free: zero commercial or operating-expense values anywhere.
 */

export const UNKNOWN_COST_LABEL = 'Unknown — cost not entered';

export const OPEX_PERIODS = ['monthly', 'daily'] as const;
export type OpexPeriod = (typeof OPEX_PERIODS)[number];

export const OPEX_DEPARTMENT_SCOPES = [
  'ALL',
  'SRC',
  'MMB',
  'POOL',
  'TK',
  '3PL',
  'SHIP',
  'DS',
  'ADS',
  'SAAS',
  'WALLET',
] as const;

export const OPEX_COST_CENTRES = ['shared', 'dropshipping', 'warehousing', 'shipping'] as const;

export const REPORT_CURRENCIES = ['USD', 'CNY', 'AED', 'SAR', 'EUR', 'GBP', 'HKD', 'KWD', 'BHD', 'OMR', 'JPY'] as const;

export interface OperatingExpenseRow {
  id: string;
  scope_key: string;
  version: number;
  status: string;
  rate_status: string;
  currency: string;
  customer_visible: boolean;
  published: boolean;
  effective_from: string | null;
  effective_to: string | null;
  effective_timezone: string;
  category: string;
  period: OpexPeriod | string;
  period_month: string | null;
  amount_minor: number | null;
  department_scope: string | null;
  cost_centre: string | null;
  note: string | null;
  reject_reason: string | null;
  proposed_by: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  approval_kind: string | null;
  override_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProfitabilitySummary {
  revenue_minor: number;
  goods_cogs_minor: number | null;
  actual_variable_cost_minor: number;
  estimated_variable_cost_minor: number;
  direct_variable_costs_minor: number | null;
  gross_profit_minor: number | null;
  gross_profit_status: 'known' | 'estimated' | 'unknown' | string;
  contribution_minor: number | null;
  contribution_status: 'known' | 'estimated' | 'unknown' | string;
  contribution_margin: number | null;
  contribution_margin_bp: number | null;
  fixed_opex_minor: number | null;
  opex_status: 'known' | 'unknown' | string;
  break_even_sales_minor: number | null;
  break_even_status: 'known' | 'unknown' | 'unreachable' | string;
  remaining_break_even_minor: number | null;
  required_daily_order_volume: number | null;
  required_daily_order_volume_status:
    | 'known'
    | 'unknown'
    | 'achieved'
    | 'unreachable'
    | 'insufficient_order_history'
    | 'no_remaining_days'
    | string;
  projected_month_end_operating_profit_minor: number | null;
  projected_operating_profit_status: 'known' | 'unknown' | string;
  mtd_contribution_minor: number | null;
  elapsed_days: number;
  days_in_month: number;
  remaining_days_in_month: number;
  order_count: number;
  unknown_cost_count: number;
  estimated_cost_count: number;
  actual_cost_count: number;
}

export interface DailyContributionRow {
  date: string;
  revenue_minor: number;
  actual_variable_cost_minor: number;
  estimated_variable_cost_minor: number;
  direct_variable_costs_minor: number | null;
  contribution_minor: number | null;
  profit_status: string;
  cost_source_status: string;
}

export interface MonthlyContributionRow {
  month: string;
  revenue_minor: number;
  actual_variable_cost_minor: number;
  estimated_variable_cost_minor: number;
  direct_variable_costs_minor: number | null;
  contribution_minor: number | null;
  fixed_opex_minor: number | null;
  operating_profit_minor: number | null;
  profit_status: string;
  cost_source_status: string;
}

export interface DepartmentProfitRow {
  department: string;
  revenue_minor: number;
  goods_cogs_minor: number | null;
  actual_variable_cost_minor: number;
  estimated_variable_cost_minor: number;
  direct_variable_costs_minor: number | null;
  gross_profit_minor: number | null;
  contribution_minor: number | null;
  contribution_margin: number | null;
  profit_status: string;
  cost_source_status: string;
}

export interface CostCentreProfitRow {
  centre: string;
  revenue_cents?: number;
  cost_cents?: number;
  direct_variable_costs_minor: number | null;
  contribution_minor: number | null;
  profit_status: string;
  cost_source_status: string;
}

export interface CustomerProfitRow {
  org_id: string;
  org_name: string;
  buyer_code: string | null;
  order_count: number;
  revenue_minor: number;
  actual_variable_cost_minor: number;
  estimated_variable_cost_minor: number;
  direct_variable_costs_minor: number | null;
  contribution_minor: number | null;
  contribution_margin: number | null;
  profit_status: string;
  cost_source_status: string;
}

export interface ProductProfitRow {
  product_kind: string;
  product_id: string;
  product_title: string;
  units_sold: number;
  revenue_minor: number;
  goods_cogs_minor: number | null;
  gross_profit_minor: number | null;
  profit_status: string;
  cost_source_status: string;
}

export interface ShippingLaneProfitRow {
  origin: string;
  destination: string;
  service: string;
  shipment_count: number;
  shipping_revenue_minor: number;
  actual_carrier_cost_minor: number;
  estimated_carrier_cost_minor: number;
  carrier_cost_minor: number | null;
  lane_contribution_minor: number | null;
  profit_status: string;
  cost_source_status: string;
}

export interface MissingCostSourceRow {
  source: string;
  line: string;
  status: string;
  missing_count: number;
}

export interface QuoteLossFlagResult {
  quote_type: string;
  quote_id: string;
  quote_code: string;
  org_id: string | null;
  currency: string;
  flagged: boolean;
  flag_kind: 'ok' | 'loss_making' | 'below_min_margin' | 'unknown_cost' | string;
  profit_status: 'unknown' | 'loss' | 'positive' | string;
  cost_source_status: 'cost source missing' | 'complete' | string;
  margin_bp: number | null;
  approval_policy_hook: string;
  existing_approval_id: string | null;
  existing_approval_status: string | null;
  requires_approval_review: boolean;
  approval_modified: boolean;
}

export interface ProfitabilityReportResult {
  currency: string;
  from: string;
  to: string;
  as_of_date: string;
  scope: Record<string, unknown>;
  profit_status: 'known' | 'estimated' | 'unknown' | string;
  cost_source_status: 'complete' | 'estimated' | 'cost source missing' | string;
  summary: ProfitabilitySummary;
  daily_contribution: DailyContributionRow[];
  monthly_contribution: MonthlyContributionRow[];
  by_department: DepartmentProfitRow[];
  by_cost_centre: CostCentreProfitRow[];
  by_customer: CustomerProfitRow[];
  by_product: ProductProfitRow[];
  by_shipping_lane: ShippingLaneProfitRow[];
  missing_cost_sources: MissingCostSourceRow[];
  loss_making_quotes: QuoteLossFlagResult[];
}

export function currencyExponent(currency: string | null | undefined): number {
  const cur = (currency ?? 'USD').trim().toUpperCase();
  if (['KWD', 'BHD', 'OMR', 'JOD', 'TND'].includes(cur)) return 3;
  if (['JPY', 'KRW', 'VND'].includes(cur)) return 0;
  return 2;
}

export function formatMinorCurrency(minor: number | null | undefined, currency = 'USD'): string {
  if (minor == null || !Number.isFinite(Number(minor))) return UNKNOWN_COST_LABEL;
  const cur = (currency || 'USD').trim().toUpperCase();
  if (cur === 'USD' || cur === 'CNY') return money(Number(minor), cur);
  const exp = currencyExponent(cur);
  const div = Math.pow(10, exp);
  const v = Number(minor) / div;
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  const num = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(abs);
  return `${sign}${cur} ${num}`;
}

/**
 * Fail-closed display helper for profitability metrics.
 * Whenever the RPC returns null, 'unknown', or 'cost source missing', returns 'Unknown — cost not entered'.
 */
export function formatProfitMetric(
  minor: number | null | undefined,
  currency: string,
  status?: string | null,
  costSourceStatus?: string | null,
): string {
  if (
    minor === null ||
    minor === undefined ||
    status === 'unknown' ||
    costSourceStatus === 'cost source missing'
  ) {
    return UNKNOWN_COST_LABEL;
  }
  return formatMinorCurrency(minor, currency);
}

export function formatContributionMargin(
  margin: number | null | undefined,
  marginBp: number | null | undefined,
  status?: string | null,
  costSourceStatus?: string | null,
): string {
  if (
    margin === null ||
    margin === undefined ||
    status === 'unknown' ||
    costSourceStatus === 'cost source missing'
  ) {
    return UNKNOWN_COST_LABEL;
  }
  const pct = (Number(margin) * 100).toFixed(2);
  return marginBp != null ? `${pct}% (${marginBp} bp)` : `${pct}%`;
}

export function formatBreakEvenSales(
  minor: number | null | undefined,
  currency: string,
  breakEvenStatus?: string | null,
): string {
  if (breakEvenStatus === 'unreachable') return 'Unreachable (contribution margin <= 0)';
  if (minor === null || minor === undefined || breakEvenStatus === 'unknown') return UNKNOWN_COST_LABEL;
  return formatMinorCurrency(minor, currency);
}

export function formatRequiredDailyOrders(
  volume: number | null | undefined,
  status: string | null | undefined,
  remainingDays: number,
): string {
  if (status === 'achieved') return '0 orders/day (break-even achieved)';
  if (status === 'unreachable') return 'Unreachable (contribution/order <= 0)';
  if (status === 'no_remaining_days') return '0 remaining days in month';
  if (status === 'insufficient_order_history') return 'Unknown — insufficient order history';
  if (volume === null || volume === undefined || status === 'unknown') return UNKNOWN_COST_LABEL;
  return `${volume} orders/day (${remainingDays} days left)`;
}

export function profitStatusTone(status: string | null | undefined): 'green' | 'amber' | 'red' | 'gray' {
  switch (status) {
    case 'known':
    case 'positive':
    case 'complete':
      return 'green';
    case 'estimated':
      return 'amber';
    case 'loss':
    case 'loss_making':
    case 'below_min_margin':
    case 'unreachable':
      return 'red';
    default:
      return 'amber';
  }
}

export function isUnknownCostStatus(status: string | null | undefined, costSourceStatus?: string | null): boolean {
  return status === 'unknown' || costSourceStatus === 'cost source missing' || status === 'unknown_cost';
}

export interface OpexValidationResult {
  ok: true;
  scopeKey: string;
  note: string | null;
  payload: {
    rate_status: 'INTERNAL_COST';
    customer_visible: false;
    category: string;
    period: OpexPeriod;
    period_month: string | null;
    amount_minor: number | null;
    currency: string;
    department_scope: string | null;
    cost_centre: string | null;
    effective_from: string | null;
    effective_to: string | null;
  };
}

export function parseOpexDraftEntries(
  entries: Record<string, string | null | undefined>,
): OpexValidationResult | { ok: false; error: string } {
  const scopeKey = String(entries.scope_key ?? 'default').trim() || 'default';
  const note = String(entries.note ?? '').trim() || null;

  const category = String(entries.category ?? '').trim();
  if (!category || category.length > 80) {
    return { ok: false, error: 'Category is required (1 to 80 characters).' };
  }

  const period = String(entries.period ?? 'monthly').trim().toLowerCase();
  if (period !== 'daily' && period !== 'monthly') {
    return { ok: false, error: 'Period must be daily or monthly.' };
  }

  const rawAmt = String(entries.amount_minor ?? '').trim();
  let amountMinor: number | null = null;
  if (rawAmt !== '') {
    if (!/^\d+$/.test(rawAmt)) {
      return { ok: false, error: 'Amount (minor units) must be a non-negative whole integer, or leave empty for unknown.' };
    }
    amountMinor = Number(rawAmt);
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
      return { ok: false, error: 'Amount (minor units) is out of valid range.' };
    }
  }

  const currency = String(entries.currency ?? 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return { ok: false, error: 'Currency must be a 3-letter ISO code (e.g. USD, CNY, AED).' };
  }

  const rawMonth = String(entries.period_month ?? '').trim();
  let periodMonth: string | null = null;
  if (rawMonth !== '') {
    if (/^\d{4}-\d{2}$/.test(rawMonth)) {
      periodMonth = `${rawMonth}-01`;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(rawMonth)) {
      periodMonth = rawMonth;
    } else {
      return { ok: false, error: 'Period month must be YYYY-MM or YYYY-MM-DD.' };
    }
  }

  const deptRaw = String(entries.department_scope ?? '').trim().toUpperCase();
  let departmentScope: string | null = null;
  if (deptRaw !== '') {
    if (!(OPEX_DEPARTMENT_SCOPES as readonly string[]).includes(deptRaw)) {
      return { ok: false, error: `Invalid department scope: ${deptRaw}` };
    }
    departmentScope = deptRaw;
  }

  const ccRaw = String(entries.cost_centre ?? '').trim().toLowerCase();
  let costCentre: string | null = null;
  if (ccRaw !== '') {
    if (!(OPEX_COST_CENTRES as readonly string[]).includes(ccRaw)) {
      return { ok: false, error: `Invalid cost centre: ${ccRaw}` };
    }
    costCentre = ccRaw;
  }

  const tz = String(entries.effective_timezone ?? 'UTC').trim() || 'UTC';
  const effFromRaw = String(entries.effective_from_local ?? entries.effective_from ?? '').trim();
  const effToRaw = String(entries.effective_to_local ?? entries.effective_to ?? '').trim();

  let effectiveFrom: string | null = null;
  if (effFromRaw !== '') {
    effectiveFrom = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(effFromRaw)
      ? zonedDateTimeToUtcIso(effFromRaw, tz)
      : effFromRaw;
    if (!effectiveFrom || Number.isNaN(new Date(effectiveFrom).getTime())) {
      return { ok: false, error: 'Enter a valid effective_from date/time.' };
    }
  }

  let effectiveTo: string | null = null;
  if (effToRaw !== '') {
    effectiveTo = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(effToRaw)
      ? zonedDateTimeToUtcIso(effToRaw, tz)
      : effToRaw;
    if (!effectiveTo || Number.isNaN(new Date(effectiveTo).getTime())) {
      return { ok: false, error: 'Enter a valid effective_to date/time.' };
    }
  }

  if (effectiveFrom && effectiveTo && new Date(effectiveTo).getTime() <= new Date(effectiveFrom).getTime()) {
    return { ok: false, error: 'Effective end date must be after effective start date.' };
  }

  return {
    ok: true,
    scopeKey,
    note,
    payload: {
      rate_status: 'INTERNAL_COST',
      customer_visible: false,
      category,
      period,
      period_month: periodMonth,
      amount_minor: amountMinor,
      currency,
      department_scope: departmentScope,
      cost_centre: costCentre,
      effective_from: effectiveFrom,
      effective_to: effectiveTo,
    },
  };
}

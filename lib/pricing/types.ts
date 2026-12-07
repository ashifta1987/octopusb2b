/**
 * Pricing v2 Core Status, Governance, Readiness Registry & Department Switch types.
 * Mirrors migrations 324–326 (metadata & types only — zero commercial values).
 */

export const PRICING_RATE_STATUSES = [
  'UNSET',
  'DISABLED',
  'INCLUDED',
  'QUOTE_REQUIRED',
  'FIXED',
  'USAGE',
  'PERCENTAGE',
  'TIERED',
  'PASS_THROUGH',
  'INTERNAL_COST',
] as const;

export type PricingRateStatus = (typeof PRICING_RATE_STATUSES)[number];

export type PricingDerivedState =
  | 'UNSET'
  | 'FREE'
  | 'CHARGEABLE'
  | 'DISABLED'
  | 'INCLUDED'
  | 'QUOTE_REQUIRED'
  | 'INTERNAL_COST';

export const PRICING_VERSION_STATUSES = [
  'draft',
  'submitted',
  'approved',
  'scheduled',
  'active',
  'superseded',
  'rejected',
  'withdrawn',
  'cancelled',
] as const;

export type PricingVersionStatus = (typeof PRICING_VERSION_STATUSES)[number];

export type PricingApprovalKind = 'second_person' | 'owner_override' | 'rollback_restore';

export const PRICING_DEPARTMENTS = [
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

export type PricingDepartment = (typeof PRICING_DEPARTMENTS)[number];

export interface PricingReadinessCounts {
  department: PricingDepartment | 'ALL';
  total_items: number;
  configured: number;
  unconfigured: number;
  explicitly_free: number;
  quote_required: number;
  disabled: number;
  pending_approval: number;
  active_versions: number;
  missing_db_fields: number;
  missing_calculators: number;
  missing_billing_integrations: number;
  missing_wallet_integrations: number;
  hardcoded_pricing: number;
  ignored_settings: number;
  commercial_launch_blockers: number;
}

export type PricingReadinessFilter =
  | 'all'
  | 'configured'
  | 'unconfigured'
  | 'explicitly_free'
  | 'quote_required'
  | 'disabled'
  | 'pending_approval'
  | 'active_versions'
  | 'missing_db_fields'
  | 'missing_calculators'
  | 'missing_billing_integrations'
  | 'missing_wallet_integrations'
  | 'hardcoded_pricing'
  | 'ignored_settings'
  | 'commercial_launch_blockers';

export interface PricingRegistryRow {
  registry_id: string;
  row_seq: number;
  source_sheet: string;
  coverage_id: string;
  sub_id: string;
  department: PricingDepartment;
  department_raw: string;
  current_status: string;
  live_state: 'configured' | 'unconfigured' | 'explicitly_free' | 'quote_required' | 'disabled';
  has_pending_approval: boolean;
  has_active_version: boolean;
  missing_db_field: boolean;
  missing_calculator: boolean;
  missing_billing_integration: boolean;
  missing_wallet_integration: boolean;
  hardcoded_pricing: boolean;
  ignored_setting: boolean;
  launch_blocker: boolean;
  evidence_ref: string;
  required_fix: string | null;
  test_id: string | null;
  calc_code: string | null;
  source_tables: string[];
}

export interface PricingLaunchFinding {
  code: string;
  severity: 'blocking' | 'warning';
  blocking: boolean;
  count: number;
}

export interface PricingLaunchCheckResult {
  department: PricingDepartment;
  can_enable: boolean;
  blocking_count: number;
  warning_count: number;
  findings: PricingLaunchFinding[];
}

export interface PricingDepartmentSwitch {
  department: PricingDepartment;
  enabled: boolean;
  published: boolean;
  auto_debit_enabled: boolean;
  live_billing_enabled: boolean;
  effective_from: string | null;
  changed_by: string | null;
  changed_at: string | null;
  proposed_by: string | null;
  approved_by: string | null;
  approval_kind: 'second_person' | 'owner_override' | 'rollback' | null;
  override_reason: string | null;
  blocking_override: boolean;
  blocking_override_reason: string | null;
}

export interface PricingVersionImpact {
  table: string;
  version_id: string;
  scope_key: string | null;
  counts: {
    products: number;
    dropship_products: number;
    routes: number;
    plans: number;
    open_quotes: number;
    wh_clients: number;
    subscriptions: number;
    frozen_quotes_unaffected: number;
  };
  affected_ids: {
    product_ids: string[];
    dropship_product_ids: string[];
    route_ids: string[];
    plan_codes: string[];
    open_quote_ids: string[];
    wh_client_org_ids: string[];
    subscription_ids: string[];
    frozen_quote_ids: string[];
  };
}

// ───────── Pricing v2 Core Engine & Calculator A–L Types (Migrations 330–332) ─────────

export const PRICING_CALCULATOR_CODES = [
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
  'K',
  'L',
] as const;

export type PricingCalculatorCode = (typeof PRICING_CALCULATOR_CODES)[number];

export type PricingCalcType =
  | 'event'
  | PricingCalculatorCode
  | 'membership'
  | 'rfq_sample'
  | 'sourcing'
  | 'branding'
  | 'turnkey'
  | 'visit_china'
  | 'moq_pool'
  | 'dropship'
  | 'private_stock'
  | 'warehouse'
  | 'shipping'
  | 'ads_finance'
  | 'profitability'
  | 'consolidated_quote';

export type PricingAudience = 'customer' | 'staff';

export interface PricingEngineLine {
  code: string;
  label?: string;
  rate_status?: PricingRateStatus | string;
  display_state?: PricingDerivedState | string;
  rate_table?: string | null;
  rate_version_id?: string | null;
  scope_level?: number | null;
  formula?: string | null;
  base_minor?: number | null;
  qty?: number | null;
  unit?: string | null;
  unit_rate_minor?: number | null;
  rate_bp?: number | null;
  discount_minor?: number | null;
  surcharge_minor?: number | null;
  tax_minor?: number | null;
  due_now_minor?: number | null;
  due_later_minor?: number | null;
  amount_minor: number | null;
  status?: string;
}

export interface PricingInclusionItem {
  code: string;
  reason?: string;
  overlap_key?: string;
  count?: number;
}

export interface PricingExclusionItem {
  code: string;
  reason?: string;
}

export interface PricingBaseRequest {
  calc_type?: PricingCalcType;
  calc_code?: string;
  org_id?: string | null;
  currency?: string;
  as_of?: string | null;
  persist?: boolean;
  frozen_calc_id?: string | null;
  freeze_target_type?: string | null;
  freeze_target_id?: string | null;
  accept_freeze?: boolean;
  simulate_scheduled?: boolean;
  promo_code?: string | null;
  [key: string]: unknown;
}

export interface PricingCalculationResult {
  ok: boolean;
  calc_code: string;
  calculation_version: number;
  calculation_id?: string | null;
  freeze_id?: string | null;
  frozen?: boolean;
  revision_no?: number;
  requires_reacceptance?: boolean;
  scope_changed?: boolean;
  later_rate_changes_ignored?: boolean;
  audience: PricingAudience;
  currency: string;
  fx_rate_id?: string | null;
  rate_version_ids?: string[];
  rate_version_refs?: Array<Record<string, unknown>>;
  lines: PricingEngineLine[];
  inclusions: PricingInclusionItem[];
  exclusions: PricingExclusionItem[];
  assumptions: string[];
  formula_summary?: string | null;
  subtotal_minor: number | null;
  discount_minor: number;
  surcharge_minor: number;
  tax_minor: number;
  total_due_now_minor: number | null;
  total_due_later_minor: number | null;
  total_minor: number | null;
  requires_quote: boolean;
  blocked_reasons: string[];
  valid_until?: string | null;
  inputs_hash?: string;
  scope_hash?: string;
  hash?: string;
  route?: string;
  proposed_calculation?: PricingCalculationResult;
  staff_only_details?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface PricingFreezeActionResult {
  ok: boolean;
  code?: string;
  freeze_id: string;
  already_frozen?: boolean;
  scope_changed?: boolean;
  requires_reacceptance?: boolean;
  revision_no?: number;
  acceptance_id?: string;
  calculation_id?: string;
  previous_scope_hash?: string | null;
  current_scope_hash?: string | null;
}

export interface PricingCalculatorMeta {
  code: PricingCalculatorCode;
  rpcName: string;
  title: string;
  visibility: 'customer_and_staff' | 'staff_only' | 'customer_safe_staff_extended';
  legacyFallbacks: readonly string[];
}

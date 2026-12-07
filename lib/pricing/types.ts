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

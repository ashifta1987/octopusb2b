import type { PricingDepartment, PricingReadinessCounts, PricingReadinessFilter, PricingRegistryRow } from './types';

/** Metadata and pure UI helpers for Pricing v2 admin screens (ZERO commercial values). */

export const DEPARTMENT_META: Record<
  PricingDepartment,
  { code: PricingDepartment; name: string; summary: string; primaryHref: string; primaryLabel: string }
> = {
  SRC: {
    code: 'SRC',
    name: 'Sourcing & Catalog',
    summary: 'RFQ fees, sourcing commissions, catalog markups, QC, factory audits, media & certification.',
    primaryHref: '/admin/services',
    primaryLabel: 'Services & charges',
  },
  MMB: {
    code: 'MMB',
    name: 'Make My Brand',
    summary: 'Design & revision packages, physical branding methods, packaging & milestones.',
    primaryHref: '/admin/brand-projects',
    primaryLabel: 'Brand projects',
  },
  POOL: {
    code: 'POOL',
    name: 'MOQ Pools',
    summary: 'Group-buy pool pricing, deposits, resale margins, pledge expiry & free storage days.',
    primaryHref: '/admin/pools',
    primaryLabel: 'Group buying',
  },
  TK: {
    code: 'TK',
    name: 'Turnkey',
    summary: 'Consultation, layout drawings, Visit China trips, inspections, AM waiver & client quotes.',
    primaryHref: '/admin/turnkey?tab=services',
    primaryLabel: 'Turnkey services',
  },
  '3PL': {
    code: '3PL',
    name: 'Warehouse (3PL)',
    summary: 'Receiving, storage (pallet/CBM), pick & pack, returns, counting, labels, kitting & disposals.',
    primaryHref: '/office/warehouse/rates',
    primaryLabel: 'Client rates (3PL)',
  },
  SHIP: {
    code: 'SHIP',
    name: 'Shipping & Freight',
    summary: 'Carrier rate cards, fuel/remote/DG/oversize surcharges, B2B freight & insurance.',
    primaryHref: '/office/shipping/rates',
    primaryLabel: 'Shipping rates',
  },
  DS: {
    code: 'DS',
    name: 'Dropshipping',
    summary: 'Processing fees, private stock storage, dropship margins, shipping markups & partner rules.',
    primaryHref: '/office/warehouse/fees',
    primaryLabel: 'Fees and plans',
  },
  ADS: {
    code: 'ADS',
    name: 'Advertising',
    summary: 'Ad placement CPC bounds, daily budget caps & billing controls.',
    primaryHref: '/admin/ads',
    primaryLabel: 'Advertising',
  },
  SAAS: {
    code: 'SAAS',
    name: 'SaaS & Plans',
    summary: 'Platform subscription tiers, dropship plan allowances & recurring billing.',
    primaryHref: '/admin/finance/saas',
    primaryLabel: 'SaaS billing',
  },
  WALLET: {
    code: 'WALLET',
    name: 'Wallet, Credit & FX',
    summary: 'Wallet top-ups, credit terms, late fees, payment providers, FX spreads & platform controls.',
    primaryHref: '/admin/wallet',
    primaryLabel: 'Wallets',
  },
};

export interface ReadinessCountMeta {
  key: Exclude<keyof PricingReadinessCounts, 'department' | 'total_items'>;
  filter: PricingReadinessFilter;
  label: string;
  shortLabel: string;
  description: string;
  tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'blue';
  group: 'state' | 'version' | 'gap';
  highlightBlocker?: boolean;
}

/** Exact 14 live counts returned by pricing_readiness_counts(). */
export const READINESS_COUNT_CARDS: readonly ReadinessCountMeta[] = [
  {
    key: 'configured',
    filter: 'configured',
    label: 'Configured (> 0 / active)',
    shortLabel: 'Configured',
    description: 'Explicit chargeable rate or active pricing rule configured (values omitted here).',
    tone: 'ok',
    group: 'state',
  },
  {
    key: 'unconfigured',
    filter: 'unconfigured',
    label: 'Unconfigured (UNSET / NULL)',
    shortLabel: 'UNSET',
    description: 'NULL / not set. Never treated as 0 or Free; routes to Quote required.',
    tone: 'warn',
    group: 'state',
  },
  {
    key: 'explicitly_free',
    filter: 'explicitly_free',
    label: 'Explicitly FREE (0)',
    shortLabel: 'FREE (0)',
    description: 'Stored 0 on FIXED/USAGE. Customer sees Free; revisable anytime.',
    tone: 'ok',
    group: 'state',
  },
  {
    key: 'quote_required',
    filter: 'quote_required',
    label: 'Quote required',
    shortLabel: 'Quote req.',
    description: 'Explicitly routed to manual Request a quote.',
    tone: 'blue',
    group: 'state',
  },
  {
    key: 'disabled',
    filter: 'disabled',
    label: 'Disabled',
    shortLabel: 'Disabled',
    description: 'Explicitly disabled; blocked from checkout and customer quotes.',
    tone: 'neutral',
    group: 'state',
  },
  {
    key: 'pending_approval',
    filter: 'pending_approval',
    label: 'Pending approval',
    shortLabel: 'Pending',
    description: 'Version records in draft, submitted, approved, or scheduled states.',
    tone: 'blue',
    group: 'version',
  },
  {
    key: 'active_versions',
    filter: 'active_versions',
    label: 'Active versions',
    shortLabel: 'Active vers.',
    description: 'Active rate versions and rate cards currently in effect.',
    tone: 'ok',
    group: 'version',
  },
  {
    key: 'missing_db_fields',
    filter: 'missing_db_fields',
    label: 'Missing DB fields',
    shortLabel: 'Missing DB',
    description: 'Schema fields or typed version tables still needed.',
    tone: 'warn',
    group: 'gap',
  },
  {
    key: 'missing_calculators',
    filter: 'missing_calculators',
    label: 'Missing calculators',
    shortLabel: 'Missing calc',
    description: 'Server-authoritative pricing engine calculator path missing.',
    tone: 'warn',
    group: 'gap',
  },
  {
    key: 'missing_billing_integrations',
    filter: 'missing_billing_integrations',
    label: 'Missing billing',
    shortLabel: 'Missing billing',
    description: 'Invoice, proforma, or checkout billing link missing.',
    tone: 'warn',
    group: 'gap',
  },
  {
    key: 'missing_wallet_integrations',
    filter: 'missing_wallet_integrations',
    label: 'Missing wallet',
    shortLabel: 'Missing wallet',
    description: 'Wallet gateway / idempotency / refund integration missing.',
    tone: 'warn',
    group: 'gap',
  },
  {
    key: 'hardcoded_pricing',
    filter: 'hardcoded_pricing',
    label: 'Hardcoded pricing',
    shortLabel: 'Hardcoded',
    description: 'Fallback or literal pricing in code pending removal.',
    tone: 'bad',
    group: 'gap',
  },
  {
    key: 'ignored_settings',
    filter: 'ignored_settings',
    label: 'Ignored settings',
    shortLabel: 'Ignored',
    description: 'Settings not wired into runtime billing or calculators.',
    tone: 'warn',
    group: 'gap',
  },
  {
    key: 'commercial_launch_blockers',
    filter: 'commercial_launch_blockers',
    label: 'Commercial launch blockers',
    shortLabel: 'Launch blockers',
    description: 'Items blocking safe department commercial activation.',
    tone: 'bad',
    group: 'gap',
    highlightBlocker: true,
  },
] as const;

export const LIVE_STATE_META: Record<
  PricingRegistryRow['live_state'],
  { badge: string; tone: 'green' | 'amber' | 'red' | 'blue' | 'gray'; detail: string }
> = {
  configured: {
    badge: 'CONFIGURED',
    tone: 'green',
    detail: 'Explicit chargeable rule/value active (value hidden).',
  },
  unconfigured: {
    badge: 'UNSET (NULL)',
    tone: 'amber',
    detail: 'Not set (NULL) → routes to QUOTE_REQUIRED; never treated as 0.',
  },
  explicitly_free: {
    badge: 'FREE (0)',
    tone: 'green',
    detail: 'Explicit stored 0; valid and revisable anytime.',
  },
  quote_required: {
    badge: 'QUOTE_REQUIRED',
    tone: 'blue',
    detail: 'Manual quote required; blocks instant checkout.',
  },
  disabled: {
    badge: 'DISABLED',
    tone: 'gray',
    detail: 'Disabled; not offered or billable.',
  },
};

export interface PricingScreenLink {
  id: string;
  label: string;
  href: string;
  description: string;
  category: 'governance' | 'department' | 'secondary';
}

/** Exact existing paths from docs/pricing-v2/baseline/summary-B10-architecture.md + new PV2 governance screens. */
export const PRICING_SCREEN_LINKS: readonly PricingScreenLink[] = [
  {
    id: 'readiness',
    label: 'Readiness dashboard',
    href: '/admin/pricing/readiness',
    description: 'Live 14-metric readiness counts, gaps, UNSET vs FREE vs QUOTE_REQUIRED vs DISABLED.',
    category: 'governance',
  },
  {
    id: 'launch',
    label: 'Launch wizard',
    href: '/admin/pricing/launch',
    description: 'Per-department 6-step launch checks, maker-checker switches & rollback readiness.',
    category: 'governance',
  },
  {
    id: 'versions',
    label: 'Versions (generic)',
    href: '/admin/pricing/versions',
    description: 'Draft, submit, two-person approve, schedule, diff, impact, rollback & CSV export.',
    category: 'governance',
  },
  {
    id: 'rates',
    label: 'Department rate forms',
    href: '/admin/pricing/rates',
    description: 'Schema-driven typed rate editors across all 26 governed tables, tiers, units & bulk CSV/JSON draft import.',
    category: 'governance',
  },
  {
    id: 'leakage',
    label: 'Revenue leakage',
    href: '/admin/pricing/leakage',
    description: 'Read-only 11-detector revenue assurance scanner, checked exclusions, audited dismissal & refund cap audit.',
    category: 'governance',
  },
  {
    id: 'profitability',
    label: 'Profitability & OpEx',
    href: '/admin/pricing/profitability',
    description: 'Contribution, break-even, customer/product/lane margins (unknown-cost safe) & governed operating expenses.',
    category: 'governance',
  },
  {
    id: 'calculators',
    label: 'Calculators (A–L)',
    href: '/admin/pricing/calculators',
    description: 'Authoritative A–L calculator directory, live simulations, saved calculations & printable quotes.',
    category: 'governance',
  },
  // Existing 6 primary department screens (summary-B10-architecture.md §5)
  {
    id: 'services',
    label: 'Services & charges',
    href: '/admin/services',
    description: 'Sourcing & per-request service charges (RFQ, sample, QC, audit, media).',
    category: 'department',
  },
  {
    id: 'fees',
    label: 'Fees and plans',
    href: '/office/warehouse/fees',
    description: 'Dropship pick/pack, packaging, private storage, returns & shipping markup.',
    category: 'department',
  },
  {
    id: 'rates-3pl',
    label: 'Client rates (3PL)',
    href: '/office/warehouse/rates',
    description: '3PL client rate plans, receiving, pallet/CBM storage & handling fees.',
    category: 'department',
  },
  {
    id: 'shipping-rates',
    label: 'Shipping rates',
    href: '/office/shipping/rates',
    description: 'Carrier rate cards, surcharges, price-list imports & test quote.',
    category: 'department',
  },
  {
    id: 'payment-settings',
    label: 'Payment settings',
    href: '/admin/settings/payment',
    description: 'Payment options matrix, providers (fee modes), legal entities & bank accounts.',
    category: 'department',
  },
  {
    id: 'wallets',
    label: 'Wallets',
    href: '/admin/wallet',
    description: 'Customer wallet controls, top-ups, reconciliation & emergency controls.',
    category: 'department',
  },
  // Secondary existing pricing screens
  {
    id: 'currency',
    label: 'Currency & FX',
    href: '/admin/currency',
    description: 'Platform currency & FX rates.',
    category: 'secondary',
  },
  {
    id: 'credit',
    label: 'Credit terms',
    href: '/admin/finance/credit',
    description: 'Customer Pay-later credit terms & Net day limits.',
    category: 'secondary',
  },
  {
    id: 'saas',
    label: 'SaaS billing',
    href: '/admin/finance/saas',
    description: 'Dropship & platform SaaS subscription plans.',
    category: 'secondary',
  },
  {
    id: 'ads',
    label: 'Advertising',
    href: '/admin/ads',
    description: 'Ad placement slots & campaign budgets.',
    category: 'secondary',
  },
  {
    id: 'pools',
    label: 'Group buying (MOQ pools)',
    href: '/admin/pools',
    description: 'MOQ pool configuration & pledges.',
    category: 'secondary',
  },
  {
    id: 'turnkey-services',
    label: 'Turnkey services',
    href: '/admin/turnkey?tab=services',
    description: 'Turnkey consultation, Visit China, drawing & inspection services.',
    category: 'secondary',
  },
];

const SOURCE_TABLE_EDIT_MAP: Record<string, { href: string; label: string }> = {
  service_prices: { href: '/admin/services', label: 'Services & charges' },
  service_rate_versions: { href: '/admin/pricing/versions?table=service_rate_versions', label: 'Service rate versions' },
  commercial_rule_versions: { href: '/admin/pricing/versions?table=commercial_rule_versions', label: 'Commercial rule versions' },
  fee_versions: { href: '/office/warehouse/fees', label: 'Fees and plans' },
  wh_rate_versions: { href: '/office/warehouse/rates', label: 'Client rates (3PL)' },
  wh_rate_plans: { href: '/office/warehouse/rates', label: 'Client rates (3PL)' },
  wh_materials: { href: '/office/warehouse/materials', label: 'Warehouse materials' },
  wh_material_rate_versions: { href: '/admin/pricing/versions?table=wh_material_rate_versions', label: 'Material rate versions' },
  shipping_rate_cards: { href: '/office/shipping/rates', label: 'Shipping rates' },
  payment_option_settings: { href: '/admin/settings/payment', label: 'Payment settings' },
  payment_provider_settings: { href: '/admin/settings/payment', label: 'Payment settings' },
  customer_credit_terms: { href: '/admin/finance/credit', label: 'Credit terms' },
  saas_plans: { href: '/admin/finance/saas', label: 'SaaS billing' },
  dropship_plans: { href: '/admin/finance/saas', label: 'SaaS billing' },
  subscription_plan_versions: { href: '/admin/pricing/versions?table=subscription_plan_versions', label: 'Subscription plan versions' },
  ad_placements: { href: '/admin/ads', label: 'Advertising' },
  ad_placement_versions: { href: '/admin/pricing/versions?table=ad_placement_versions', label: 'Ad placement versions' },
  tk_services: { href: '/admin/turnkey?tab=services', label: 'Turnkey services' },
  tk_stage_fee_rules: { href: '/admin/turnkey/settings', label: 'Turnkey settings' },
  tk_service_versions: { href: '/admin/pricing/versions?table=tk_service_versions', label: 'Turnkey service versions' },
  dropship_products: { href: '/office/dropship', label: 'Dropshipping catalogue' },
  dropship_price_tiers: { href: '/office/dropship', label: 'Dropshipping catalogue' },
  dropship_pricing_rules: { href: '/office/dropship', label: 'Dropshipping catalogue' },
  dropship_partner_rules: { href: '/office/dropship/partners', label: 'Sales partners' },
  partner_rule_versions: { href: '/admin/pricing/versions?table=partner_rule_versions', label: 'Partner rule versions' },
  price_tiers: { href: '/admin/import', label: 'Catalog bulk import' },
  fx_rates: { href: '/admin/currency', label: 'Currency & FX' },
  dropship_fx_rates: { href: '/admin/currency', label: 'Currency & FX' },
  brand_rate_versions: { href: '/admin/pricing/versions?table=brand_rate_versions', label: 'Brand rate versions' },
  insurance_rate_versions: { href: '/admin/pricing/versions?table=insurance_rate_versions', label: 'Insurance rate versions' },
};

/** Maps a readiness row to its existing admin edit screen where one exists (null when schema/UI is pending). */
export function getRegistryEditLink(row: Pick<PricingRegistryRow, 'source_tables' | 'department' | 'sub_id' | 'missing_db_field'>): { href: string; label: string } | null {
  for (const tbl of row.source_tables ?? []) {
    const match = SOURCE_TABLE_EDIT_MAP[tbl];
    if (match) return match;
  }
  if (/currency|fx/i.test(row.sub_id)) {
    return { href: '/admin/currency', label: 'Currency & FX' };
  }
  if (row.missing_db_field) {
    return null;
  }
  switch (row.department) {
    case 'WALLET':
      return { href: '/admin/wallet', label: 'Wallets' };
    case 'POOL':
      return { href: '/admin/pools', label: 'Group buying' };
    case 'MMB':
      return { href: '/admin/brand-projects', label: 'Brand projects' };
    case 'TK':
      return { href: '/admin/turnkey/settings', label: 'Turnkey settings' };
    case '3PL':
      return { href: '/office/warehouse/rates', label: 'Client rates (3PL)' };
    case 'SHIP':
      return { href: '/office/shipping/rates', label: 'Shipping rates' };
    case 'DS':
      return { href: '/office/warehouse/fees', label: 'Fees and plans' };
    case 'ADS':
      return { href: '/admin/ads', label: 'Advertising' };
    case 'SAAS':
      return { href: '/admin/finance/saas', label: 'SaaS billing' };
    case 'SRC':
      return { href: '/admin/services', label: 'Services & charges' };
    default:
      return null;
  }
}

export function isValidReadinessFilter(val: string | null | undefined): val is PricingReadinessFilter {
  if (!val) return false;
  return val === 'all' || READINESS_COUNT_CARDS.some((c) => c.filter === val);
}

export function normalizeDepartment(val: string | null | undefined): PricingDepartment | null {
  const up = (val ?? '').trim().toUpperCase();
  return up in DEPARTMENT_META ? (up as PricingDepartment) : null;
}

export function filterAndPaginateReadiness(
  rows: PricingRegistryRow[],
  opts: { q?: string; page?: number; pageSize?: number },
): { items: PricingRegistryRow[]; total: number; page: number; pageSize: number; totalPages: number } {
  const query = (opts.q ?? '').trim().toLowerCase();
  const filtered = query
    ? rows.filter((r) => {
        const hay = [
          r.coverage_id,
          r.sub_id,
          r.department,
          r.department_raw,
          r.source_sheet,
          r.current_status,
          r.live_state,
          r.calc_code ?? '',
          r.required_fix ?? '',
          ...(r.source_tables ?? []),
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(query);
      })
    : rows;
  const pageSize = Math.max(1, Math.min(opts.pageSize ?? 25, 100));
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(opts.page ?? 1, totalPages));
  const start = (page - 1) * pageSize;
  return {
    items: filtered.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    totalPages,
  };
}

export const LAUNCH_STEPS = [
  { id: 'configure', number: 1, title: 'Configure rates', detail: 'Zero UNSET non-quote items; verify FREE (0) vs chargeable.' },
  { id: 'validate', number: 2, title: 'Validate', detail: 'Run pricing_launch_checks() for registry gaps & active versions.' },
  { id: 'simulate', number: 3, title: 'Simulate', detail: 'Preflight check on transient non-commercial state & frozen quotes.' },
  { id: 'approve', number: 4, title: 'Approve', detail: 'Two-person maker-checker approval + fresh 2FA step-up.' },
  { id: 'effective', number: 5, title: 'Effective date', detail: 'Immediate or scheduled activation timestamp.' },
  { id: 'rollback', number: 6, title: 'Rollback readiness', detail: 'Instant OFF switch without mutating accepted quotes or ledger.' },
] as const;

export const LAUNCH_FINDING_LABELS: Record<string, string> = {
  MISSING_DB_FIELDS: 'Registry items missing typed database columns or tables',
  MISSING_CALCULATORS: 'Registry items missing authoritative server calculator support',
  MISSING_BILLING_INTEGRATIONS: 'Registry items missing invoice/proforma/checkout billing integration',
  MISSING_WALLET_INTEGRATIONS: 'Registry items missing wallet gateway or refund integration',
  HARDCODED_PRICING_LITERALS: 'Hardcoded pricing literals still flagged in codebase',
  REGISTRY_LAUNCH_BLOCKERS: 'Items explicitly flagged as commercial launch blockers',
  UNCONFIGURED_NON_QUOTE_RATES: 'Non-quote-only items still UNSET (NULL)',
  IGNORED_SETTINGS: 'Settings currently ignored at runtime (non-blocking warning)',
  PENDING_PRICING_APPROVALS: 'Pending version approvals exist in scope (warning)',
  DEP_M322_WALLET_GATEWAY_MISSING: 'M322 wallet gateway / billable_events dependency missing',
  DEP_M323_WALLET_MANDATES_MISSING: 'M323 wallet_mandates dependency missing',
  DEP_ACTIVE_FEE_VERSION_MISSING: 'No active fee_versions record',
  DEP_ACTIVE_WH_RATES_MISSING: 'No active wh_rate_versions record',
  DEP_ACTIVE_RATE_CARDS_MISSING: 'No active shipping_rate_cards record',
  DEP_LEGAL_ENTITY_MISSING: 'No active legal_entities record',
  DEP_SECOND_APPROVER_MISSING: 'No second staff approver available (owner override would be required)',
};

/**
 * Pure metadata, types, and UI helpers for Pricing v2 Revenue Leakage Control (M333 & M335).
 * Rate-free: zero commercial amounts anywhere.
 */

export const LEAKAGE_DETECTOR_KINDS = [
  'completed_without_billing',
  'chargeable_delivered_unpaid',
  'missing_invoice_record',
  'duplicate_deduction',
  'duplicate_refund',
  'incorrect_free_classification',
  'unapproved_discount',
  'expired_pricing_config',
  'unbilled_warehouse_activity',
  'carrier_cost_exceeds_shipping_charge',
  'negative_contribution',
] as const;

export type LeakageDetectorKind = (typeof LEAKAGE_DETECTOR_KINDS)[number];

export type LeakageFindingStatus = 'open' | 'review' | 'dismissed';

export type LeakageSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface LeakageDetectorMeta {
  kind: LeakageDetectorKind;
  label: string;
  shortLabel: string;
  description: string;
  defaultSeverity: LeakageSeverity;
  reviewOnlyNote?: string;
}

export const LEAKAGE_DETECTOR_META: Record<LeakageDetectorKind, LeakageDetectorMeta> = {
  completed_without_billing: {
    kind: 'completed_without_billing',
    label: 'Completed without billing',
    shortLabel: 'Unbilled service/order',
    description: 'Progressed or delivered services, RFQs, dropship orders, or B2B orders missing billable_events, invoice, or journal.',
    defaultSeverity: 'high',
  },
  chargeable_delivered_unpaid: {
    kind: 'chargeable_delivered_unpaid',
    label: 'Chargeable delivered unpaid',
    shortLabel: 'Delivered unpaid',
    description: 'Delivered orders or service requests with remaining unpaid balance outside approved credit terms.',
    defaultSeverity: 'critical',
  },
  missing_invoice_record: {
    kind: 'missing_invoice_record',
    label: 'Missing invoice record',
    shortLabel: 'Missing invoice',
    description: 'Captured billable events, paid dropship orders, or invoices lacking invoice_lines or commercial_invoice records.',
    defaultSeverity: 'high',
  },
  duplicate_deduction: {
    kind: 'duplicate_deduction',
    label: 'Duplicate deduction',
    shortLabel: 'Duplicate debit',
    description: 'Multiple captured billable_events or wallet debit journals recorded for a single business reference.',
    defaultSeverity: 'critical',
  },
  duplicate_refund: {
    kind: 'duplicate_refund',
    label: 'Duplicate or over-refund',
    shortLabel: 'Over-refund',
    description: 'Completed + pending refunds or credit notes exceeding the original captured/paid total.',
    defaultSeverity: 'critical',
  },
  incorrect_free_classification: {
    kind: 'incorrect_free_classification',
    label: 'Zero / Free review',
    shortLabel: 'Zero / Free review',
    description: 'Existing zero/free rows where active policy is chargeable without trial, credit, or contractual inclusion (review only).',
    defaultSeverity: 'medium',
    reviewOnlyNote: 'Existing zero rows are reported as review — never auto-converted.',
  },
  unapproved_discount: {
    kind: 'unapproved_discount',
    label: 'Unapproved discount',
    shortLabel: 'Unapproved discount',
    description: 'Order, invoice, or charge below active rate without promotion, contract override, or staff approval.',
    defaultSeverity: 'high',
  },
  expired_pricing_config: {
    kind: 'expired_pricing_config',
    label: 'Expired pricing config',
    shortLabel: 'Expired config',
    description: 'Governed configs, rate cards, or 3PL versions active past effective_to or used past expiry without a quote freeze.',
    defaultSeverity: 'high',
  },
  unbilled_warehouse_activity: {
    kind: 'unbilled_warehouse_activity',
    label: 'Unbilled 3PL activity',
    shortLabel: 'Unbilled 3PL',
    description: 'Received ASNs, inspected returns, non-voided 3PL materials, disposals, billable counts, or ended stays without invoice lines.',
    defaultSeverity: 'medium',
  },
  carrier_cost_exceeds_shipping_charge: {
    kind: 'carrier_cost_exceeds_shipping_charge',
    label: 'Carrier cost > shipping charge',
    shortLabel: 'Carrier loss',
    description: 'Carrier expense (exp:shipping:carrier or shipment rate) exceeds customer shipping charge outside FCA/buyer_collects.',
    defaultSeverity: 'high',
  },
  negative_contribution: {
    kind: 'negative_contribution',
    label: 'Negative contribution',
    shortLabel: 'Neg. contribution',
    description: 'Orders with known direct supplier/goods and carrier costs exceeding net revenue.',
    defaultSeverity: 'critical',
  },
};

export interface LeakageRunRow {
  id: string;
  run_at: string;
  trigger_source: string;
  status: 'clean' | 'findings_found' | string;
  finding_count: number;
  counts_by_kind: Record<string, number>;
  counts_by_department: Record<string, number>;
  window_from: string | null;
  window_to: string | null;
  scoped_org_id: string | null;
  created_at: string;
}

export interface LeakageSummaryResult {
  run_id: string | null;
  run_at?: string | null;
  trigger_source?: string | null;
  status: string;
  total: number;
  by_kind: Record<string, number>;
  by_department: Record<string, number>;
  by_status: Record<string, number>;
}

export interface LeakageFindingRow {
  id: string;
  run_id: string;
  finding_key: string;
  kind: LeakageDetectorKind | string;
  severity: LeakageSeverity | string;
  department: string;
  org_id: string | null;
  org_name?: string | null;
  ref_type: string;
  ref_id: string;
  evidence_refs: Array<Record<string, unknown>>;
  exclusions_checked: string[];
  summary: string;
  occurred_at: string;
  status: LeakageFindingStatus | string;
  dismiss_reason: string | null;
  dismissed_by: string | null;
  dismissed_by_name?: string | null;
  dismissed_at: string | null;
  created_at: string;
}

export interface RefundCapAuditPath {
  path: string;
  uses_refund_event: boolean;
  enforces_completed_plus_pending_cap: boolean;
  bypass_status: string;
}

export type ExclusionCategory = 'legitimately_free' | 'approved_credit' | 'contractual_inclusion' | 'other_exclusion';

export interface ExclusionMeta {
  code: string;
  category: ExclusionCategory;
  categoryLabel: string;
  label: string;
  detail: string;
}

export const EXCLUSION_META: Record<string, ExclusionMeta> = {
  explicit_free_zero: {
    code: 'explicit_free_zero',
    category: 'legitimately_free',
    categoryLabel: 'Legitimately FREE',
    label: 'Explicit FREE (stored 0) rule',
    detail: 'Verified whether active pricing rules or service rates explicitly designate 0 (FREE).',
  },
  trial_or_rfq_credit: {
    code: 'trial_or_rfq_credit',
    category: 'legitimately_free',
    categoryLabel: 'Legitimately FREE',
    label: 'Lifetime trial / allowance / RFQ credit',
    detail: 'Checked lifetime trial allowances, service allowances, and RFQ credit ledger debits.',
  },
  active_credit_terms: {
    code: 'active_credit_terms',
    category: 'approved_credit',
    categoryLabel: 'Approved credit',
    label: 'Active customer credit terms',
    detail: 'Verified approved customer_credit_terms and whether invoice/order remains within net_days.',
  },
  credit_reservation: {
    code: 'credit_reservation',
    category: 'approved_credit',
    categoryLabel: 'Approved credit',
    label: 'Active credit reservation',
    detail: 'Checked active credit_reservations covering the order or service request.',
  },
  contractual_inclusion: {
    code: 'contractual_inclusion',
    category: 'contractual_inclusion',
    categoryLabel: 'Contractual inclusion',
    label: 'Contractual INCLUDED deliverable',
    detail: 'Checked contractual INCLUDED lines, orders.inspection_status = INCLUDED, and pools.qc_included.',
  },
  customer_contract_rates: {
    code: 'customer_contract_rates',
    category: 'contractual_inclusion',
    categoryLabel: 'Contractual inclusion',
    label: 'Customer contract rate override',
    detail: 'Checked active customer_contract_rates overrides or contract waivers for this org/service.',
  },
  fca_buyer_collects: {
    code: 'fca_buyer_collects',
    category: 'other_exclusion',
    categoryLabel: 'Fulfilment / Freeze exclusion',
    label: 'FCA / buyer_collects shipping',
    detail: 'Verified buyer_collects / EXW / FCA orders are excluded from carrier-loss and shipping checks.',
  },
  accepted_quote_freeze: {
    code: 'accepted_quote_freeze',
    category: 'other_exclusion',
    categoryLabel: 'Fulfilment / Freeze exclusion',
    label: 'Frozen accepted quote',
    detail: 'Verified whether a pricing_quote_freezes snapshot locked rates prior to config expiry.',
  },
};

export interface GroupedExclusions {
  legitimatelyFree: ExclusionMeta[];
  approvedCredit: ExclusionMeta[];
  contractualInclusion: ExclusionMeta[];
  otherExclusions: ExclusionMeta[];
}

export function groupCheckedExclusions(codes: string[] | null | undefined): GroupedExclusions {
  const legitimatelyFree: ExclusionMeta[] = [];
  const approvedCredit: ExclusionMeta[] = [];
  const contractualInclusion: ExclusionMeta[] = [];
  const otherExclusions: ExclusionMeta[] = [];

  for (const raw of codes ?? []) {
    const code = String(raw).trim();
    if (!code) continue;
    const meta: ExclusionMeta = EXCLUSION_META[code] ?? {
      code,
      category: 'other_exclusion',
      categoryLabel: 'Other checked exclusion',
      label: code.replace(/_/g, ' '),
      detail: 'Checked during revenue leakage scan.',
    };
    if (meta.category === 'legitimately_free') legitimatelyFree.push(meta);
    else if (meta.category === 'approved_credit') approvedCredit.push(meta);
    else if (meta.category === 'contractual_inclusion') contractualInclusion.push(meta);
    else otherExclusions.push(meta);
  }

  return { legitimatelyFree, approvedCredit, contractualInclusion, otherExclusions };
}

export function leakageSeverityTone(severity: string): 'red' | 'amber' | 'blue' | 'gray' {
  switch (severity) {
    case 'critical':
      return 'red';
    case 'high':
      return 'amber';
    case 'medium':
      return 'blue';
    default:
      return 'gray';
  }
}

export function leakageStatusTone(status: string): 'red' | 'amber' | 'green' | 'gray' {
  switch (status) {
    case 'open':
      return 'red';
    case 'review':
      return 'amber';
    case 'dismissed':
      return 'green';
    default:
      return 'gray';
  }
}

export const LEAKAGE_DEPARTMENTS = [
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
  'PLATFORM',
] as const;

export function evidenceRefLink(ev: Record<string, unknown>): { href: string; label: string } | null {
  const refType = String(ev.ref_type ?? '');
  const refId = String(ev.ref_id ?? '');
  const code = typeof ev.code === 'string' ? ev.code : null;
  if (!refType) return null;
  if (refType === 'order') return { href: `/office/orders`, label: code ? `Orders (${code})` : 'Orders' };
  if (refType === 'store_order') return { href: `/office/dropship`, label: 'Dropshipping orders' };
  if (refType === 'rfq') return { href: `/office/rfqs`, label: code ? `RFQs (${code})` : 'RFQs' };
  if (refType === 'service_request') return { href: `/office/services`, label: code ? `Service requests (${code})` : 'Service requests' };
  if (refType === 'document') return { href: `/office/accounts/invoices`, label: 'Invoices' };
  if (refType === 'billable_event' || refType === 'journal') return { href: `/admin/wallet`, label: 'Wallets & ledger' };
  if (refType === 'shipping_rate_cards') return { href: `/office/shipping/rates`, label: 'Shipping rate cards' };
  if (refType === 'wh_rate_versions') return { href: `/office/warehouse/rates`, label: 'Client rates (3PL)' };
  if (refType.startsWith('wh_')) return { href: `/office/warehouse`, label: 'Warehouse (3PL)' };
  if (refId && /^[a-z0-9_]+$/.test(refType)) {
    return { href: `/admin/pricing/versions?table=${encodeURIComponent(refType)}&id=${encodeURIComponent(refId)}`, label: `${refType} version` };
  }
  return null;
}

export function refundBypassLabel(status: string): { label: string; tone: 'green' | 'blue' | 'amber' } {
  switch (status) {
    case 'none':
      return { label: 'Full refund_event + completed+pending cap', tone: 'green' };
    case 'legacy_pre_322_uses_direct_journal_with_cap':
      return { label: 'refund_event (pre-M322 uses direct capped journal)', tone: 'blue' };
    case 'capped_directly_not_via_refund_event':
      return { label: 'Direct completed+pending cap enforced', tone: 'green' };
    case 'partial_bypass_when_order_id_is_null_or_unpaid_credit_note_ar':
      return { label: 'Documented partial bypass (null order_id / unpaid AR credit note; capped if paid > 0)', tone: 'amber' };
    case 'unpaid_proforma_void_only_refuses_if_paid_cents_gt_0':
      return { label: 'Unpaid proforma void only (refuses if paid_cents > 0)', tone: 'amber' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'blue' };
  }
}

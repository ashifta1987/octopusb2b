import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { can, type Session } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { dropSeeds, seedIds } from '@/components/backoffice/hidden-columns';

export type StaffBillingControls = {
  newDebitsEnabled: boolean;
  walletEnabled: boolean;
  emergencyStopReason: string | null;
  pausedAt: string | null;
  updatedAt: string | null;
};

export type StaffFailedChargeRow = {
  id: string;
  org_id: string;
  org_name: string;
  event_key: string;
  service_code: string;
  currency: string;
  amount_minor: number;
  mode: string;
  ref_type: string | null;
  ref_id: string | null;
  reason_code: string;
  reason_detail: string | null;
  status: string;
  retry_count: number;
  last_retried_at: string | null;
  resolved_at: string | null;
  created_at: string;
};

export type StaffDuplicateDetectionRow = {
  id: string;
  duplicate_kind: string;
  org_id: string | null;
  org_name: string | null;
  service_code: string | null;
  event_key: string | null;
  existing_event_key: string | null;
  ref_type: string | null;
  ref_id: string | null;
  currency: string | null;
  expected_minor: number | null;
  attempted_minor: number | null;
  detail: string;
  status: string;
  detected_at: string;
};

export type StaffReconciliationRunRow = {
  id: string;
  run_at: string;
  trigger_source: string;
  status: string;
  discrepancy_count: number;
  checks_summary: Record<string, number>;
  created_at: string;
};

export type StaffReconciliationFindingRow = {
  id: string;
  run_id: string;
  check_kind: string;
  severity: string;
  org_id: string | null;
  org_name: string | null;
  currency: string | null;
  ref_type: string | null;
  ref_id: string | null;
  expected_minor: number | null;
  actual_minor: number | null;
  detail: string;
  status: string;
  resolved_at: string | null;
  resolved_note: string | null;
  created_at: string;
};

export type StaffWalletAdjustmentRow = {
  id: string;
  code: string;
  org_id: string;
  org_name: string;
  currency: string;
  direction: 'credit' | 'debit';
  amount_minor: number;
  reason: string;
  status: 'requested' | 'approved' | 'rejected' | 'executed';
  requested_by: string;
  requested_by_name: string;
  requested_at: string;
  approved_by: string | null;
  approved_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
  staff_approval_id: string | null;
  journal_id: string | null;
  old_balance_minor: number | null;
  new_balance_minor: number | null;
};

export type StaffPv2WalletData = {
  controls: StaffBillingControls | null;
  canSeeFinanceControls: boolean;
  canRequestAdjustment: boolean;
  canApproveAdjustment: boolean;
  currentUserId: string;
  failedCharges: StaffFailedChargeRow[];
  duplicates: StaffDuplicateDetectionRow[];
  reconciliationRuns: StaffReconciliationRunRow[];
  reconciliationFindings: StaffReconciliationFindingRow[];
  adjustments: StaffWalletAdjustmentRow[];
  orgs: { id: string; name: string; country: string | null }[];
};

export async function getStaffBillingControls(): Promise<StaffBillingControls | null> {
  try {
    const sb = await createClient();
    const { data, error } = await sb.rpc('get_billing_controls');
    if (error || !data) return null;
    const d = data as {
      new_debits_enabled?: boolean;
      wallet_enabled?: boolean;
      emergency_stop_reason?: string | null;
      paused_at?: string | null;
      updated_at?: string | null;
    };
    return {
      newDebitsEnabled: d.new_debits_enabled !== false,
      walletEnabled: Boolean(d.wallet_enabled),
      emergencyStopReason: d.emergency_stop_reason ?? null,
      pausedAt: d.paused_at ?? null,
      updatedAt: d.updated_at ?? null,
    };
  } catch (e) {
    unstable_rethrow(e);
    return null;
  }
}

export async function loadStaffPv2WalletData(s: Session): Promise<StaffPv2WalletData> {
  const sb = await createClient();
  const canFinanceView = s.isAdmin || can(s, 'finance', 'view');
  const canRequestAdjustment =
    s.isAdmin || can(s, 'finance', 'create') || can(s, 'finance', 'edit') || can(s, 'finance', 'approve');
  const canApproveAdjustment = s.isAdmin || can(s, 'finance', 'approve');

  const controls = await getStaffBillingControls();
  if (!canFinanceView) {
    return {
      controls,
      canSeeFinanceControls: false,
      canRequestAdjustment: false,
      canApproveAdjustment: false,
      currentUserId: s.userId,
      failedCharges: [],
      duplicates: [],
      reconciliationRuns: [],
      reconciliationFindings: [],
      adjustments: [],
      orgs: [],
    };
  }

  const orgSeeds = await seedIds('organizations');
  const [fcRes, dupRes, runsRes, findingsRes, adjRes, orgsRaw] = await Promise.all([
    sb.rpc('finance_failed_charges_queue', { p_status: 'all', p_limit: 100 }),
    sb.rpc('finance_duplicate_detections', { p_status: 'all', p_limit: 100 }),
    sb
      .from('wallet_reconciliation_runs')
      .select('id, run_at, trigger_source, status, discrepancy_count, checks_summary, created_at')
      .order('run_at', { ascending: false })
      .limit(20),
    sb
      .from('wallet_reconciliation_findings')
      .select('id, run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail, status, resolved_at, resolved_note, created_at')
      .order('created_at', { ascending: false })
      .limit(200),
    sb
      .from('wallet_adjustments')
      .select('id, code, org_id, currency, direction, amount_minor, reason, status, requested_by, requested_at, approved_by, decided_at, decision_note, staff_approval_id, journal_id, old_balance_minor, new_balance_minor')
      .order('requested_at', { ascending: false })
      .limit(100),
    sb.from('organizations').select('id, name, country').order('name').limit(500 + orgSeeds.size),
  ]);

  const orgs = (dropSeeds(orgsRaw.data, orgSeeds, 500) ?? []) as { id: string; name: string; country: string | null }[];
  const orgNameMap = new Map(orgs.map((o) => [o.id, o.name]));

  const rawAdjustments = (adjRes.data ?? []) as Omit<
    StaffWalletAdjustmentRow,
    'org_name' | 'requested_by_name' | 'approved_by_name'
  >[];

  const actorIds = [
    ...new Set(
      rawAdjustments.flatMap((a) => [a.requested_by, a.approved_by]).filter(Boolean) as string[],
    ),
  ];
  const { data: profiles } = actorIds.length
    ? await sb.from('profiles').select('id, full_name, email').in('id', actorIds)
    : { data: [] as { id: string; full_name: string | null; email: string | null }[] };
  const actorMap = new Map((profiles ?? []).map((p) => [p.id, p.full_name || p.email || 'Staff']));

  return {
    controls,
    canSeeFinanceControls: true,
    canRequestAdjustment,
    canApproveAdjustment,
    currentUserId: s.userId,
    failedCharges: ((fcRes.data ?? []) as StaffFailedChargeRow[]).map((fc) => ({
      ...fc,
      currency: String(fc.currency).trim().toUpperCase(),
      amount_minor: Number(fc.amount_minor ?? 0),
      retry_count: Number(fc.retry_count ?? 0),
    })),
    duplicates: ((dupRes.data ?? []) as Omit<StaffDuplicateDetectionRow, 'org_name'>[]).map((d) => ({
      ...d,
      org_name: d.org_id ? (orgNameMap.get(d.org_id) ?? d.org_id) : null,
      currency: d.currency ? String(d.currency).trim().toUpperCase() : null,
      expected_minor: d.expected_minor == null ? null : Number(d.expected_minor),
      attempted_minor: d.attempted_minor == null ? null : Number(d.attempted_minor),
    })),
    reconciliationRuns: ((runsRes.data ?? []) as StaffReconciliationRunRow[]).map((r) => ({
      ...r,
      discrepancy_count: Number(r.discrepancy_count ?? 0),
      checks_summary: (r.checks_summary ?? {}) as Record<string, number>,
    })),
    reconciliationFindings: ((findingsRes.data ?? []) as Omit<StaffReconciliationFindingRow, 'org_name'>[]).map((f) => ({
      ...f,
      org_name: f.org_id ? (orgNameMap.get(f.org_id) ?? f.org_id) : null,
      currency: f.currency ? String(f.currency).trim().toUpperCase() : null,
      expected_minor: f.expected_minor == null ? null : Number(f.expected_minor),
      actual_minor: f.actual_minor == null ? null : Number(f.actual_minor),
    })),
    adjustments: rawAdjustments.map((a) => ({
      ...a,
      org_name: orgNameMap.get(a.org_id) ?? 'Customer',
      currency: String(a.currency).trim().toUpperCase(),
      amount_minor: Number(a.amount_minor ?? 0),
      old_balance_minor: a.old_balance_minor == null ? null : Number(a.old_balance_minor),
      new_balance_minor: a.new_balance_minor == null ? null : Number(a.new_balance_minor),
      requested_by_name: actorMap.get(a.requested_by) ?? 'Staff',
      approved_by_name: a.approved_by ? (actorMap.get(a.approved_by) ?? 'Staff') : null,
    })),
    orgs,
  };
}

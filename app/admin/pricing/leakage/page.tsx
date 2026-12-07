import { Suspense } from 'react';
import { createClient } from '@/lib/supabase/server';
import { requireLeakageStaff } from '@/lib/pricing/guard';
import {
  LEAKAGE_DETECTOR_KINDS,
  type LeakageFindingRow,
  type LeakageRunRow,
  type LeakageSummaryResult,
  type RefundCapAuditPath,
} from '@/lib/pricing/leakage';
import { PageHeader } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';
import { LeakageClient, type LeakageFiltersState } from '@/components/pricing/leakage-client';

export const metadata = { title: 'Revenue Leakage Control' };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SP = Promise<{
  kind?: string;
  dept?: string;
  status?: string;
  run?: string;
  from?: string;
  to?: string;
}>;

async function LeakageContent({ searchParams }: { searchParams: SP }) {
  const { canDismiss } = await requireLeakageStaff('/admin/pricing/leakage');
  const sp = await searchParams;
  const sb = await createClient();

  const kind = sp.kind && (LEAKAGE_DETECTOR_KINDS as readonly string[]).includes(sp.kind) ? sp.kind : 'all';
  const department = sp.dept && /^[A-Z0-9]{2,12}$/i.test(sp.dept) ? sp.dept.toUpperCase() : 'all';
  const status = sp.status && ['open', 'review', 'dismissed'].includes(sp.status.toLowerCase())
    ? sp.status.toLowerCase()
    : 'all';
  const runParam = (sp.run ?? 'latest').trim();
  const runId = UUID_RE.test(runParam) ? runParam : null;
  const latestOnly = runParam === 'all' ? false : !runId;

  const fromDate = sp.from && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : '';
  const toDate = sp.to && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : '';

  const pFrom = fromDate ? `${fromDate}T00:00:00.000Z` : null;
  let pTo: string | null = null;
  if (toDate) {
    const end = new Date(`${toDate}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    pTo = end.toISOString();
  }

  const [runsRes, summaryRes, findingsRes, auditRes] = await Promise.all([
    sb.rpc('list_revenue_leakage_runs', { p_limit: 25, p_offset: 0 }),
    sb.rpc('revenue_leakage_summary', { p_run_id: runId }),
    sb.rpc('list_revenue_leakage_findings', {
      p_kind: kind === 'all' ? null : kind,
      p_department: department === 'all' ? null : department,
      p_from: pFrom,
      p_to: pTo,
      p_status: status === 'all' ? null : status,
      p_run_id: runId,
      p_limit: 200,
      p_offset: 0,
      p_latest_only: latestOnly,
    }),
    sb.rpc('pricing_refund_cap_audit'),
  ]);

  if (runsRes.error) throw new Error(`Could not load leakage runs: ${runsRes.error.message}`);
  if (summaryRes.error) throw new Error(`Could not load leakage summary: ${summaryRes.error.message}`);
  if (findingsRes.error) throw new Error(`Could not load leakage findings: ${findingsRes.error.message}`);
  if (auditRes.error) throw new Error(`Could not load refund cap audit: ${auditRes.error.message}`);

  const runs = (Array.isArray(runsRes.data) ? runsRes.data : []) as LeakageRunRow[];
  const summary = (summaryRes.data ?? {
    run_id: null,
    status: 'clean',
    total: 0,
    by_kind: {},
    by_department: {},
    by_status: {},
  }) as LeakageSummaryResult;

  const rawFindings = (Array.isArray(findingsRes.data) ? findingsRes.data : []) as LeakageFindingRow[];

  const orgIds = [...new Set(rawFindings.map((f) => f.org_id).filter((x): x is string => Boolean(x)))];
  const actorIds = [...new Set(rawFindings.map((f) => f.dismissed_by).filter((x): x is string => Boolean(x)))];

  const [orgsRes, profsRes] = await Promise.all([
    orgIds.length ? sb.from('organizations').select('id, name').in('id', orgIds) : Promise.resolve({ data: [] }),
    actorIds.length ? sb.from('profiles').select('id, full_name').in('id', actorIds) : Promise.resolve({ data: [] }),
  ]);

  const orgNames = new Map((orgsRes.data ?? []).map((o) => [String(o.id), String(o.name ?? '')]));
  const actorNames = new Map((profsRes.data ?? []).map((p) => [String(p.id), String(p.full_name ?? 'Staff')]));

  const findings: LeakageFindingRow[] = rawFindings.map((f) => ({
    ...f,
    org_name: f.org_id ? orgNames.get(f.org_id) ?? null : null,
    dismissed_by_name: f.dismissed_by ? actorNames.get(f.dismissed_by) ?? 'Staff' : null,
  }));

  const refundPaths = (((auditRes.data ?? {}) as { paths?: RefundCapAuditPath[] }).paths ?? []) as RefundCapAuditPath[];

  const filters: LeakageFiltersState = {
    kind,
    department,
    status,
    run: runId ?? (runParam === 'all' ? 'all' : 'latest'),
    from: fromDate,
    to: toDate,
  };

  return (
    <>
      <PageHeader
        title="Revenue Leakage Control"
        subtitle="Read-only 11-detector revenue assurance scanner, checked exclusions, audited finding dismissal, and refund cap audit."
      />
      <PricingSubNav current="leakage" />
      <LeakageClient
        summary={summary}
        runs={runs}
        findings={findings}
        refundPaths={refundPaths}
        filters={filters}
        canDismiss={canDismiss}
      />
    </>
  );
}

export default function PricingLeakagePage(props: { searchParams: SP }) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Revenue Leakage Control…</div>}>
      <LeakageContent {...props} />
    </Suspense>
  );
}

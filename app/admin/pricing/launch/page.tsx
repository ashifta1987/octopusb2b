import { Suspense } from 'react';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { requirePricingStaff } from '@/lib/pricing/guard';
import { normalizeDepartment } from '@/lib/pricing/metadata';
import {
  type PricingDepartmentSwitch,
  type PricingLaunchCheckResult,
  type PricingReadinessCounts,
} from '@/lib/pricing/types';
import { PageHeader } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';
import { LaunchClient, type SwitchRequestRow } from '@/components/pricing/launch-client';

export const metadata = { title: 'Department Launch Wizard' };

type SP = Promise<{ dept?: string }>;

async function LaunchContent({ searchParams }: { searchParams: SP }) {
  const { session, caps } = await requirePricingStaff('view', '/admin/pricing/launch');
  const sp = await searchParams;
  const initialDept = normalizeDepartment(sp.dept) ?? 'SRC';

  const sb = await createClient();
  const adminSb = createAdminClient();

  const [switchesRes, requestsRes, countsRes, checkRes, othersRes, walletFlagRes] = await Promise.all([
    sb.rpc('pricing_list_department_switches'),
    sb
      .from('pricing_department_switch_requests')
      .select(
        'id, department, target_enabled, target_published, effective_from, status, note, reject_reason, proposed_by, proposed_at, approved_by, approved_at, approval_kind, override_reason, blocking_override, blocking_override_reason',
      )
      .order('created_at', { ascending: false })
      .limit(100),
    sb.rpc('pricing_readiness_counts', { p_department: initialDept }),
    sb.rpc('pricing_launch_checks', { p_department: initialDept }),
    sb.rpc('pricing_other_approvers'),
    adminSb.from('site_settings').select('value').eq('key', 'wallet_enabled').maybeSingle(),
  ]);

  if (switchesRes.error) throw new Error(`Could not load department switches: ${switchesRes.error.message}`);
  if (countsRes.error) throw new Error(`Could not load readiness counts: ${countsRes.error.message}`);
  if (checkRes.error) throw new Error(`Could not load launch checks: ${checkRes.error.message}`);

  const switches = (switchesRes.data ?? []) as PricingDepartmentSwitch[];
  const rawRequests = (requestsRes.data ?? []) as SwitchRequestRow[];

  const actorIds = [
    ...new Set(
      rawRequests.flatMap((r) => [r.proposed_by, r.approved_by].filter(Boolean) as string[]),
    ),
  ];
  const { data: profs } = actorIds.length
    ? await sb.from('profiles').select('id, full_name').in('id', actorIds)
    : { data: [] };
  const actorMap = new Map((profs ?? []).map((p) => [p.id as string, String(p.full_name ?? 'Staff')]));

  const requests: SwitchRequestRow[] = rawRequests.map((r) => ({
    ...r,
    proposer_name: actorMap.get(r.proposed_by) ?? 'Staff',
    approver_name: r.approved_by ? (actorMap.get(r.approved_by) ?? 'Staff') : null,
  }));

  const checksByDept: Record<string, PricingLaunchCheckResult> = {
    [initialDept]: checkRes.data as PricingLaunchCheckResult,
  };
  const readinessByDept: Record<string, PricingReadinessCounts> = {
    [initialDept]: countsRes.data as PricingReadinessCounts,
  };
  const walletEnabledFlag = typeof walletFlagRes.data?.value === 'boolean' ? walletFlagRes.data.value : null;

  return (
    <>
      <PageHeader
        title="Department Launch Wizard"
        subtitle="Independent per-department rollout switches (all OFF by default), launch check validation, maker-checker approvals, and instant rollback."
      />
      <PricingSubNav current="launch" />
      <LaunchClient
        key={initialDept}
        switches={switches}
        requests={requests}
        checksByDept={checksByDept}
        readinessByDept={readinessByDept}
        initialDept={initialDept}
        meId={session.userId}
        isAdmin={session.isAdmin}
        canPropose={caps.canPropose}
        canApprove={caps.canApprove}
        otherApprovers={othersRes.error ? null : Number(othersRes.data)}
        walletEnabledFlag={walletEnabledFlag}
      />
    </>
  );
}

export default function PricingLaunchPage(props: { searchParams: SP }) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Launch Wizard…</div>}>
      <LaunchContent {...props} />
    </Suspense>
  );
}

import { Suspense } from 'react';
import { createClient } from '@/lib/supabase/server';
import { requireProfitabilityStaff } from '@/lib/pricing/guard';
import {
  OPEX_COST_CENTRES,
  OPEX_DEPARTMENT_SCOPES,
  type OperatingExpenseRow,
  type ProfitabilityReportResult,
} from '@/lib/pricing/profitability';
import { PageHeader } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';
import {
  ProfitabilityClient,
  type ProfitabilityScopeFilters,
} from '@/components/pricing/profitability-client';

export const metadata = { title: 'Profitability & Operating Expenses' };

type SP = Promise<{
  from?: string;
  to?: string;
  dept?: string;
  cc?: string;
  currency?: string;
}>;

async function ProfitabilityContent({ searchParams }: { searchParams: SP }) {
  const { session, canEditOpex, canApproveOpex } = await requireProfitabilityStaff('/admin/pricing/profitability');
  const sp = await searchParams;
  const sb = await createClient();

  const now = new Date();
  const defaultTo = now.toISOString().slice(0, 10);
  const defaultFrom = `${defaultTo.slice(0, 8)}01`;

  const from = sp.from && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : defaultFrom;
  const to = sp.to && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : defaultTo;
  const deptRaw = (sp.dept ?? 'ALL').trim().toUpperCase();
  const department =
    (OPEX_DEPARTMENT_SCOPES as readonly string[]).includes(deptRaw) || deptRaw === 'PLATFORM'
      ? deptRaw
      : 'ALL';
  const ccRaw = (sp.cc ?? 'all').trim().toLowerCase();
  const costCentre = (OPEX_COST_CENTRES as readonly string[]).includes(ccRaw) ? ccRaw : 'all';
  const currency = sp.currency && /^[A-Z]{3}$/i.test(sp.currency.trim()) ? sp.currency.trim().toUpperCase() : 'USD';

  const pScope: Record<string, string> = { currency };
  if (department !== 'ALL') pScope.department = department;
  if (costCentre !== 'all') pScope.cost_centre = costCentre;

  const [reportRes, opexRes] = await Promise.all([
    sb.rpc('pricing_profitability_report', {
      p_from: from,
      p_to: to,
      p_scope: pScope,
    }),
    sb.rpc('pricing_list_versions', {
      p_table: 'operating_expenses',
      p_scope_key: null,
      p_status: null,
    }),
  ]);

  if (reportRes.error) throw new Error(`Could not load profitability report: ${reportRes.error.message}`);
  if (opexRes.error) throw new Error(`Could not load operating expenses: ${opexRes.error.message}`);

  const report = reportRes.data as ProfitabilityReportResult;
  const opexRows = (Array.isArray(opexRes.data) ? opexRes.data : []) as OperatingExpenseRow[];

  const actorIds = [
    ...new Set(
      opexRows
        .flatMap((r) => [r.proposed_by, r.approved_by, r.submitted_by])
        .filter((x): x is string => typeof x === 'string' && x.length > 0),
    ),
  ];

  const { data: profs } = actorIds.length
    ? await sb.from('profiles').select('id, full_name').in('id', actorIds)
    : { data: [] };
  const actorNames: Record<string, string> = {};
  for (const p of profs ?? []) {
    actorNames[String(p.id)] = String(p.full_name ?? 'Staff');
  }

  const filters: ProfitabilityScopeFilters = {
    from,
    to,
    department,
    costCentre,
    currency,
  };

  return (
    <>
      <PageHeader
        title="Profitability &amp; Operating Expenses"
        subtitle="Contribution, break-even, customer/product/lane margins (actual vs estimated), fail-closed unknown costs, and governed operating expenses."
      />
      <PricingSubNav current="profitability" />
      <ProfitabilityClient
        report={report}
        opexRows={opexRows}
        actorNames={actorNames}
        filters={filters}
        meId={session.userId}
        isAdmin={session.isAdmin}
        canEditOpex={canEditOpex}
        canApproveOpex={canApproveOpex}
      />
    </>
  );
}

export default function PricingProfitabilityPage(props: { searchParams: SP }) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Profitability &amp; Operating Expenses…</div>}>
      <ProfitabilityContent {...props} />
    </Suspense>
  );
}

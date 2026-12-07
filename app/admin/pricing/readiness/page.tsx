import { Suspense } from 'react';
import { createClient } from '@/lib/supabase/server';
import { requirePricingStaff } from '@/lib/pricing/guard';
import { isValidReadinessFilter, normalizeDepartment } from '@/lib/pricing/metadata';
import type { PricingReadinessCounts, PricingReadinessFilter, PricingRegistryRow } from '@/lib/pricing/types';
import { PageHeader } from '@/components/ui';
import { PricingSubNav } from '@/components/pricing/pricing-nav';
import { ReadinessClient } from '@/components/pricing/readiness-client';

export const metadata = { title: 'Pricing Readiness' };

type SP = Promise<{ dept?: string; filter?: string; q?: string; page?: string }>;

async function ReadinessContent({ searchParams }: { searchParams: SP }) {
  await requirePricingStaff('view', '/admin/pricing/readiness');
  const sp = await searchParams;

  const dept = normalizeDepartment(sp.dept);
  const filter: PricingReadinessFilter = isValidReadinessFilter(sp.filter) ? sp.filter : 'all';
  const q = String(sp.q ?? '');
  const pageNum = Math.max(1, Number.parseInt(String(sp.page ?? '1'), 10) || 1);

  const sb = await createClient();
  const [summaryRes, listRes] = await Promise.all([
    sb.rpc('pricing_readiness_summary'),
    sb.rpc('pricing_readiness_list', {
      p_filter: filter,
      p_department: dept,
      p_limit: 500,
      p_offset: 0,
    }),
  ]);

  if (summaryRes.error) throw new Error(`Could not load readiness summary: ${summaryRes.error.message}`);
  if (listRes.error) throw new Error(`Could not load readiness list: ${listRes.error.message}`);

  const summary = summaryRes.data as {
    overall: PricingReadinessCounts;
    by_department: Record<string, PricingReadinessCounts>;
  };
  const rows = (listRes.data ?? []) as PricingRegistryRow[];

  return (
    <>
      <PageHeader
        title="Pricing Readiness Dashboard"
        subtitle="Live computed counts across all 10 departments and 219 registry items. Click any count to inspect blockers and jump to edit screens."
      />
      <PricingSubNav current="readiness" />
      <ReadinessClient
        key={`${dept ?? 'ALL'}:${filter}:${q}:${pageNum}`}
        overall={summary.overall}
        byDepartment={summary.by_department}
        rows={rows}
        initialDept={dept ?? 'ALL'}
        initialFilter={filter}
        initialQuery={q}
        initialPage={pageNum}
      />
    </>
  );
}

export default function PricingReadinessPage(props: { searchParams: SP }) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading Pricing Readiness…</div>}>
      <ReadinessContent {...props} />
    </Suspense>
  );
}

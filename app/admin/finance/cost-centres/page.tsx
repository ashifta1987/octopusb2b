// Admin › Finance › Cost centres (migration 305): revenue, cost and margin for Dropshipping, Warehousing and Shipping.
import { Suspense } from 'react';
import { can, requireStaff } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { PageHeader } from '@/components/ui';
import { StaffEmergencyStopBanner } from '@/components/wallet/emergency-stop-banner';
import { loadCostCentres, loadStockItems, reportRange } from '@/lib/cost-centres';
import { CostCentresClient } from './cost-centres-client';

export const metadata = { title: 'Cost centres' };

type SP = Promise<Record<string, string | string[] | undefined>>;

async function Content({ searchParams, basePath }: { searchParams: SP; basePath: string }) {
  const s = await requireStaff('finance', 'view', basePath);
  const { from, to } = reportRange(await searchParams);
  const sb = await createClient();
  const canRecord = can(s, 'finance', 'create');
  const [report, items] = await Promise.all([loadCostCentres(sb, from, to), canRecord ? loadStockItems(sb) : Promise.resolve([])]);
  return <><StaffEmergencyStopBanner theme="classic" /><CostCentresClient report={report} from={from} to={to} items={items} canRecord={canRecord} basePath={basePath} /></>;
}

export function CostCentresPage({ searchParams, basePath }: { searchParams: SP; basePath: string }) {
  return (
    <Suspense fallback={<p className="text-muted">Loading…</p>}>
      <Content searchParams={searchParams} basePath={basePath} />
    </Suspense>
  );
}

export default function Page({ searchParams }: { searchParams: SP }) {
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Cost centres" subtitle="Dropshipping (the goods), Warehousing (holding and handling), Shipping (moving it): revenue, cost and margin for each." />
      <CostCentresPage searchParams={searchParams} basePath="/admin/finance/cost-centres" />
    </div>
  );
}

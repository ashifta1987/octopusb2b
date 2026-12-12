// ODS T9 · Warehouse OS Dashboard route in the ODS Back Office frame (Part B).
import { ReceivingTools } from './_components/receiving-tools';
import { ChinaOrigins } from './_components/china-origins';
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WarehouseDashboardView, type Dash } from './_components/dashboard-view';
import { WhOdsHeader } from './_components/wh-header-ods';

export const metadata = { title: 'Warehouse dashboard · Back office' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_dashboard', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load the dashboard: ${error.message}`);
  const d = data as Dash;
  const yunMode = process.env.YUNEXPRESS_MODE === 'live' ? 'Live' : 'Sandbox';
  const scopeLabel = access.current ? access.current.name : 'All warehouses';
  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-dashboard">
      <WhOdsHeader access={access} title="Dashboard" subtitle={`${scopeLabel} · the day at a glance`} />
      {access.isAdmin&&<ChinaOrigins/>}
      <ReceivingTools admin={access.isAdmin} />
      <WarehouseDashboardView accessLabel={scopeLabel} dash={d} yunMode={yunMode} />
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content />
    </Suspense>
  );
}

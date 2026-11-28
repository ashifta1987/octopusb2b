// ODS T9 · Warehouse OS Inbound route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { AsnRow } from '@/lib/warehouse-inbound';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { InboundScreen } from '../_components/inbound-screen';

export const metadata = { title: 'Inbound · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/inbound');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_list_asns', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load stock notices: ${error.message}`);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-inbound-page">
      <WhOdsHeader
        access={access}
        title="Inbound"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · stock notices from clients and Octopus. No notice, no check-in at the dock.`}
      />
      <InboundScreen
        asns={(data ?? []) as AsnRow[]}
        warehouseNames={Object.fromEntries(access.warehouses.map((w) => [w.code, w.name]))}
      />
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

// ODS T9 · Warehouse OS Transfers route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { TransfersBoard } from '@/lib/warehouse-putaway';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { TransfersScreen } from '../_components/transfers-screen';

export const metadata = { title: 'Transfers · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/transfers');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_transfers_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load transfers: ${error.message}`);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-transfers-page">
      <WhOdsHeader
        access={access}
        title="Transfers"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · stock leaves the origin’s bins and stock on dispatch and arrives as new lots, ready to put away, on receipt.`}
      />
      <TransfersScreen
        board={data as TransfersBoard}
        current={access.current?.code ?? null}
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

// ODS T9 · Warehouse OS Materials route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { MaterialsBoard } from '@/lib/warehouse-w3b';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { WhPanel } from '../_components/wh-ods';
import { MaterialsScreen } from '../_components/materials-screen';

export const metadata = { title: 'Materials · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/materials');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_materials_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load materials: ${error.message}`);
  const board = data as MaterialsBoard;

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-materials-page">
      <WhOdsHeader
        access={access}
        title="Materials"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · boxes, mailers, tape and marks as stock, charged to the client by use.`}
      />
      {board.stations.length === 0 ? (
        <div data-testid="wh-materials-none">
          <WhPanel>
            <EmptyState title="No open warehouse" description="Materials are stocked per active warehouse." headingLevel={2} />
          </WhPanel>
        </div>
      ) : (
        board.stations.map((s) => <MaterialsScreen key={s.warehouse_code} station={s} />)
      )}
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

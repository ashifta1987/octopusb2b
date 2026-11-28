// ODS T9 · Warehouse OS Scale check route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { ScaleBoard } from '@/lib/warehouse-w3b';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { WhPanel } from '../_components/wh-ods';
import { ScaleScreen } from '../_components/scale-screen';

export const metadata = { title: 'Scale check · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/scale');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_scale_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load the scale benches: ${error.message}`);
  const board = data as ScaleBoard;

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-scale-page">
      <WhOdsHeader
        access={access}
        title="Scale check"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · weigh a reference weight on each bench. A failed bench is locked until it passes.`}
      />
      {board.stations.length === 0 ? (
        <div data-testid="wh-scale-none">
          <WhPanel>
            <EmptyState title="No open warehouse" description="Scale benches belong to an active warehouse." headingLevel={2} />
          </WhPanel>
        </div>
      ) : (
        board.stations.map((s) => <ScaleScreen key={s.warehouse_code} station={s} />)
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

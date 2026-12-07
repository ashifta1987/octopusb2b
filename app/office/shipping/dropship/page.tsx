// Shipping › Dropshipping queues (migration 306): Self ship (from Collections) and Octopus shipping (from Dispatch) side by
// side, read-only. Same guard as Warehouse › Collections and Shipping › Dispatch (requireWarehouseStaff); the database
// returns only warehouses the person can see. Every row links to the screen that performs the next step.
import { Suspense } from 'react';
import { DsSkeleton } from '@/components/dropship-ui';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { createClient } from '@/lib/supabase/server';
import { loadDropshipQueues } from '@/lib/shipping-queues';
import { WhHeader } from '@/app/office/warehouse/wh-header';
import { DropshipQueuesScreen } from './queues-client';

export const metadata = { title: 'Dropshipping queues · Shipping' };

async function Content() {
  const access = await requireWarehouseStaff('/office/shipping/dropship');
  const sb = await createClient();
  const data = await loadDropshipQueues(sb, access.current?.code ?? null);
  return (
    <div className="flex flex-col gap-5" data-testid="ship-dropship-page">
      <WhHeader access={access} title="Dropshipping queues" icon="truck"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · where every dropship order stands, for both shipping options. The work itself is done on the linked warehouse screens.`} />
      <DropshipQueuesScreen data={data} />
    </div>
  );
}

export default function Page() {
  return <Suspense fallback={<div className="ds-card"><DsSkeleton immediate /></div>}><Content /></Suspense>;
}

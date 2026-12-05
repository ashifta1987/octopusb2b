// ODS T9 · Shipping › Dropshipping queues (migration 306) in the ODS Back Office frame. Same guard and read as the classic
// page (requireWarehouseStaff + ship_dropship_queues); same queue screen.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { loadDropshipQueues } from '@/lib/shipping-queues';
import { WhOdsHeader } from '@/app/ods/office/warehouse/_components/wh-header-ods';
import { DropshipQueuesScreen } from '@/app/office/shipping/dropship/queues-client';

export const metadata = { title: 'Dropshipping queues · Shipping' };

async function Content() {
  const access = await requireWarehouseStaff('/office/shipping/dropship');
  const sb = await createClient();
  const data = await loadDropshipQueues(sb, access.current?.code ?? null);
  return (
    <div className="grid min-w-0 gap-4" data-testid="ship-dropship-page">
      <WhOdsHeader access={access} title="Dropshipping queues"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · where every dropship order stands, for both shipping options. The work itself is done on the linked warehouse screens.`} />
      <DropshipQueuesScreen data={data} />
    </div>
  );
}

export default function Page() {
  return <Suspense fallback={<Skeleton lines={6} label="Loading…" />}><Content /></Suspense>;
}

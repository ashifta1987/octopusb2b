// ODS T9 · /office/dropship/queue (retired → Warehouse OS Orders / Pack). Replaces T8 re-export.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { handOffToWarehouseOs } from '@/lib/warehouse-retire-server';
import { dropshipQueueTarget } from '@/lib/warehouse-retire';
import { MovedToWarehouseOds } from '../_components/ds-ods-ui';

export const metadata = { title: 'Fulfilment queue · Back office' };

async function Guarded({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  await requireDropshipV2Staff(false, '/office/dropship/queue');
  await handOffToWarehouseOs(dropshipQueueTarget(await searchParams));
  return <MovedToWarehouseOds title="Fulfilment queue" what="Picking, packing and shipping of Dropship orders" />;
}

export default function OdsDropshipQueuePage(props: { searchParams: Promise<{ status?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={4} label="Loading…" />}>
      <Guarded searchParams={props.searchParams} />
    </Suspense>
  );
}

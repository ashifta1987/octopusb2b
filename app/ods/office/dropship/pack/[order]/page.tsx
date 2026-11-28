// ODS T9 · /office/dropship/pack/[order] (retired → Warehouse OS order or search). Replaces T8 re-export.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { handOffToWarehouseOs, resolveDropshipPackTarget } from '@/lib/warehouse-retire-server';
import { MovedToWarehouseOds } from '../../_components/ds-ods-ui';

export const metadata = { title: 'Pack station · Back office' };

async function Guarded({ params }: { params: Promise<{ order: string }> }) {
  await requireDropshipV2Staff(false, '/office/dropship/pack');
  const { order } = await params;
  await handOffToWarehouseOs(() => resolveDropshipPackTarget(order));
  return <MovedToWarehouseOds title="Pack station" what="Packing" />;
}

export default function OdsDropshipPackOrderPage(props: { params: Promise<{ order: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={4} label="Loading…" />}>
      <Guarded params={props.params} />
    </Suspense>
  );
}

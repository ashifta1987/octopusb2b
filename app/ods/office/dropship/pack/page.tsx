// ODS T9 · /office/dropship/pack (retired → Warehouse OS Pack station). Replaces T8 re-export.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { handOffToWarehouseOs } from '@/lib/warehouse-retire-server';
import { WH_PACK_PATH } from '@/lib/warehouse-retire';
import { MovedToWarehouseOds } from '../_components/ds-ods-ui';

export const metadata = { title: 'Pack station · Back office' };

async function Guarded() {
  await requireDropshipV2Staff(false, '/office/dropship/pack');
  await handOffToWarehouseOs(WH_PACK_PATH);
  return <MovedToWarehouseOds title="Pack station" what="Packing" />;
}

export default function OdsDropshipPackPage() {
  return (
    <Suspense fallback={<Skeleton lines={4} label="Loading…" />}>
      <Guarded />
    </Suspense>
  );
}

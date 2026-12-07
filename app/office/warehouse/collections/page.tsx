// Warehouse OS · Collections — classic tree (304). Self ship: the customer's own courier collects packed orders from the Octopus
// warehouse (FCA). No label is printed; the hand-over is recorded with the collector's name and a proof file. Same reads, same
// hand-over form and server action as the ODS page (/ods/office/warehouse/collections).
import { Suspense } from 'react';
import { DsSkeleton } from '@/components/dropship-ui';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { loadCollections } from '@/lib/warehouse-collections';
import { CollectionsScreen } from '@/app/ods/office/warehouse/_components/collections-screen';
import { WhHeader } from '../wh-header';

export const metadata = { title: 'Collections · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/collections');
  const sb = await createClient();
  const wh = access.current?.code ?? null;
  const [rows, pointRes] = await Promise.all([
    loadCollections(sb, wh),
    wh ? sb.rpc('ds_collection_point', { p_warehouse: wh }) : Promise.resolve({ data: null }),
  ]);
  const p = pointRes.data as { name?: string; address?: string | null } | null;
  const point = p?.name ? { name: p.name, address: p.address ?? null } : null;
  return (
    <div className="flex flex-col gap-5" data-testid="wh-collections-page">
      <WhHeader
        access={access}
        title="Collections"
        icon="truck"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · Self ship: the customer’s own courier collects packed orders here (FCA). No label is printed.`}
      />
      <CollectionsScreen rows={rows} point={point} />
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<DsSkeleton />}>
      <Content />
    </Suspense>
  );
}

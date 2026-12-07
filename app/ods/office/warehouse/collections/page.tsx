// ODS T9 · Warehouse OS · Collections (self-collect, migration 296): the buyer's own carrier collects packed orders from the Octopus
// warehouse (FCA). No label is printed; the hand-over is recorded with the collector's name and a proof file.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { loadCollections } from '@/lib/warehouse-collections';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { CollectionsScreen } from '../_components/collections-screen';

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
    <div className="grid min-w-0 gap-4" data-testid="wh-collections-page">
      <WhOdsHeader
        access={access}
        title="Collections"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · Self ship: the customer’s own courier collects packed orders here (FCA). No label is printed.`}
      />
      <CollectionsScreen rows={rows} point={point} />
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

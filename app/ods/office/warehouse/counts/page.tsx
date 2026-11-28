// ODS T9 · Warehouse OS Counts and lots route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { CountsScreen, type CountsBoard } from '../_components/counts-screen';

export const metadata = { title: 'Counts and lots · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/counts');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_counts_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load counts: ${error.message}`);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-counts-page">
      <WhOdsHeader
        access={access}
        title="Counts and lots"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · a count that differs is recounted; a lot with a difference stays blocked until a supervisor approves.`}
      />
      <CountsScreen board={data as CountsBoard} />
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

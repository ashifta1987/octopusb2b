// ODS T9 · Warehouse OS Handheld Picking route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { OrderDetail, PickBoard } from '@/lib/warehouse-orders';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { PickScreen } from '../_components/pick-screen';

export const metadata = { title: 'Picking · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/pick');
  const sp = await searchParams;
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_pick_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load picking: ${error.message}`);
  let detail: OrderDetail | null = null;
  const ref = (sp.order ?? '').trim().toUpperCase();
  if (/^WO-\d{6,}$/.test(ref)) {
    const r = await sb.rpc('wh_order_detail', { p_ref: ref });
    if (!r.error) detail = r.data as OrderDetail;
  }
  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-pick-page">
      <WhOdsHeader
        access={access}
        title="Picking"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · scan the bin, then the product. Oldest lot first.`}
      />
      <PickScreen board={data as PickBoard} detail={detail} />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ order?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

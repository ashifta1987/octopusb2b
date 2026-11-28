// ODS T9 · Warehouse OS Packing station route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { signEvidence } from '@/lib/warehouse-evidence';
import type { OrderDetail, PackBoard } from '@/lib/warehouse-orders';
import type { PackExtras } from '@/lib/warehouse-w3b';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { PackScreen } from '../_components/pack-screen';

export const metadata = { title: 'Packing station · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/pack');
  const sp = await searchParams;
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_pack_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load the packing station: ${error.message}`);
  let detail: OrderDetail | null = null;
  let extras: PackExtras | null = null;
  const ref = (sp.order ?? '').trim().toUpperCase();
  if (/^WO-\d{6,}$/.test(ref)) {
    const r = await sb.rpc('wh_order_detail', { p_ref: ref });
    if (!r.error) {
      detail = r.data as OrderDetail;
      const urls = await signEvidence(sb, detail.evidence.map((e) => e.path));
      detail.evidence = detail.evidence.map((e) => ({ ...e, url: urls.get(e.path) ?? null }));
      const x = await sb.rpc('wh_pack_extras', { p_order: detail.order.id });
      if (x.error) throw new Error(`Could not load the station extras: ${x.error.message}`);
      extras = x.data as PackExtras;
    }
  }
  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-pack-page">
      <WhOdsHeader
        access={access}
        title="Packing station"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · scan every item, choose the box, take the photos, weigh, close.`}
      />
      <PackScreen board={data as PackBoard} detail={detail} extras={extras} />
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

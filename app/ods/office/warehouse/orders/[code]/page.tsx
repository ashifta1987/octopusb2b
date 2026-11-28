// ODS T9 · Warehouse OS Order detail route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { signEvidence } from '@/lib/warehouse-evidence';
import type { OrderDetail } from '@/lib/warehouse-orders';
import { WhOdsHeader } from '../../_components/wh-header-ods';
import { OrderDetailScreen } from '../../_components/order-detail-screen';

export const metadata = { title: 'Order · Warehouse' };

async function Content({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const ref = decodeURIComponent(code);
  const access = await requireWarehouseStaff(`/office/warehouse/orders/${encodeURIComponent(ref)}`);
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_order_detail', { p_ref: ref });
  if (error) {
    if (/NOT_FOUND/.test(error.message)) notFound();
    throw new Error(`Could not load the order: ${error.message}`);
  }
  const d = data as OrderDetail;
  const urls = await signEvidence(sb, d.evidence.map((e) => e.path));
  d.evidence = d.evidence.map((e) => ({ ...e, url: urls.get(e.path) ?? null }));
  const wh = access.warehouses.find((w) => w.code === d.order.warehouse_code);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-order-page">
      <WhOdsHeader
        access={access}
        crumbs={[
          { label: 'Warehouse OS', href: '/office/warehouse' },
          { label: 'Orders', href: '/office/warehouse/orders' },
          { label: d.order.code },
        ]}
        title={`Order ${d.order.code}`}
        subtitle={`${d.order.owner} · ${wh?.name ?? d.order.warehouse_code}${
          d.order.store_order ? ` · Dropship ${d.order.store_order}` : d.order.external_ref ? ` · client ref ${d.order.external_ref}` : ''
        }`}
      />
      <OrderDetailScreen detail={d} />
    </div>
  );
}

export default function Page(props: { params: Promise<{ code: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

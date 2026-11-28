// ODS T9 · Warehouse OS Handheld Receiving route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { AsnDetail } from '@/lib/warehouse-inbound';
import { WhOdsHeader } from '../../_components/wh-header-ods';
import { ReceiveScreen } from '../../_components/receive-screen';

export const metadata = { title: 'Receive · Warehouse' };

async function Content({ params }: { params: Promise<{ asn: string }> }) {
  const { asn } = await params;
  const ref = decodeURIComponent(asn);
  const access = await requireWarehouseStaff(`/office/warehouse/receive/${encodeURIComponent(ref)}`);
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_asn_detail', { p_ref: ref });
  if (error) {
    if (/NOT_FOUND/.test(error.message)) notFound();
    throw new Error(`Could not load the stock notice: ${error.message}`);
  }
  const d = data as AsnDetail;
  const wh = access.warehouses.find((w) => w.code === d.asn.warehouse_code);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-receive-page">
      <WhOdsHeader
        access={access}
        crumbs={[
          { label: 'Warehouse OS', href: '/office/warehouse' },
          { label: 'Inbound', href: '/office/warehouse/inbound' },
          { label: `Receive ${d.asn.code}` },
        ]}
        title={`Receive ${d.asn.code}`}
        subtitle={`${d.asn.org_name ?? 'Octopus stock'} · ${wh?.name ?? d.asn.warehouse_code}. Count every line; a difference is recounted by someone else.`}
      />
      <ReceiveScreen detail={d} />
    </div>
  );
}

export default function Page(props: { params: Promise<{ asn: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

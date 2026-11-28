// ODS T9 · Warehouse OS Packing Evidence detail route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { signEvidence } from '@/lib/warehouse-evidence';
import type { OrderDetail } from '@/lib/warehouse-orders';
import { EvidenceDetailView } from '../../_components/evidence-views';
import { WhOdsHeader } from '../../_components/wh-header-ods';

export const metadata = { title: 'Packing evidence · Warehouse' };

async function Content({ params }: { params: Promise<{ code: string }> }) {
  const ref = decodeURIComponent((await params).code);
  const access = await requireWarehouseStaff(`/office/warehouse/evidence/${encodeURIComponent(ref)}`);
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_order_detail', { p_ref: ref });
  if (error) {
    if (/NOT_FOUND/.test(error.message)) notFound();
    throw new Error(`Could not load the evidence: ${error.message}`);
  }
  const d = data as OrderDetail;
  const o = d.order;
  const urls = await signEvidence(sb, d.evidence.map((e) => e.path));
  d.evidence = d.evidence.map((e) => ({ ...e, url: urls.get(e.path) ?? null }));

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-evidence-detail">
      <WhOdsHeader
        access={access}
        crumbs={[
          { label: 'Warehouse OS', href: '/office/warehouse' },
          { label: 'Evidence', href: '/office/warehouse/evidence' },
          { label: o.code },
        ]}
        title={`Evidence ${o.code}`}
        subtitle={`${o.owner}${o.external_ref ? ` · ref ${o.external_ref}` : ''}${o.store_order ? ` · ${o.store_order}` : ''}`}
      />
      <EvidenceDetailView detail={d} />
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

// ODS T9 · Warehouse OS Packing Evidence list route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { EvidenceBoard } from '@/lib/warehouse-orders';
import { EvidenceListView } from '../_components/evidence-views';
import { WhOdsHeader } from '../_components/wh-header-ods';

export const metadata = { title: 'Evidence · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/evidence');
  const q = ((await searchParams).q ?? '').trim().slice(0, 64);
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_evidence_board', { p_warehouse: access.current?.code ?? null, p_q: q || null });
  if (error) throw new Error(`Could not load evidence: ${error.message}`);
  const board = data as EvidenceBoard;

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-evidence-page">
      <WhOdsHeader
        access={access}
        title="Evidence"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · contents, sealed and scale photos, scan log and weights for every packed parcel.`}
      />
      <EvidenceListView board={board} q={q} />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ q?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

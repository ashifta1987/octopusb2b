// ODS T9 · Warehouse OS Label centre route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { signLabels } from '@/lib/warehouse-labels';
import type { LabelBoard } from '@/lib/warehouse-putaway';
import type { ReadyLabel } from '@/lib/warehouse-w4';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { LabelsScreen, type LabelKind } from '../_components/labels-screen';

export const metadata = { title: 'Label centre · Warehouse' };
const KINDS: LabelKind[] = ['carton', 'pallet', 'bin', 'parcel'];

async function Content({ searchParams }: { searchParams: Promise<{ kind?: string; ref?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/labels');
  const sp = await searchParams;
  const kind = KINDS.includes(sp.kind as LabelKind) ? (sp.kind as LabelKind) : 'bin';
  const sb = await createClient();
  const [{ data, error }, parcelRes] = await Promise.all([
    sb.rpc('wh_label_board', { p_warehouse: access.current?.code ?? null }),
    sb.rpc('wh_parcel_label_board', { p_warehouse: access.current?.code ?? null }),
  ]);
  if (error) throw new Error(`Could not load labels: ${error.message}`);
  if (parcelRes.error) throw new Error(`Could not load parcel labels: ${parcelRes.error.message}`);
  const parcelLabels = (parcelRes.data ?? []) as ReadyLabel[];
  const urls = Object.fromEntries(await signLabels(sb, parcelLabels.map((l) => l.label_path)));

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-labels-page">
      <div className="print:hidden">
        <WhOdsHeader
          access={access}
          title="Label centre"
          subtitle={`${access.current ? access.current.name : 'All warehouses'} · every print and reprint is logged.`}
        />
      </div>
      <LabelsScreen
        board={data as LabelBoard}
        initialKind={kind}
        initialRef={typeof sp.ref === 'string' ? sp.ref.toUpperCase() : null}
        current={access.current?.code ?? null}
        warehouseNames={Object.fromEntries(access.warehouses.map((w) => [w.code, w.name]))}
        parcelLabels={parcelLabels}
        parcelUrls={urls}
      />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ kind?: string; ref?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

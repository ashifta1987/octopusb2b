// ODS T9 · Warehouse OS Dispatch and freight route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { signLabels } from '@/lib/warehouse-labels';
import type { DispatchBoard } from '@/lib/warehouse-w4';
import { collectionOrderCodes } from '@/lib/warehouse-collections';
import { WhOdsHeader } from '@/app/ods/office/warehouse/_components/wh-header-ods';
import { DispatchScreen } from '@/app/ods/office/warehouse/_components/dispatch-screen';

export const metadata = { title: 'Dispatch and freight · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/shipping/dispatch');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_dispatch_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load dispatch: ${error.message}`);
  const board = data as DispatchBoard;
  const paths = [
    ...board.orders.flatMap((o) => o.parcels.map((p) => p.label?.label_path).filter((x): x is string => Boolean(x))),
    ...board.ready.map((l) => l.label_path),
  ];
  const [urls, collections] = await Promise.all([
    signLabels(sb, paths).then((u) => Object.fromEntries(u)),
    board.orders.length ? collectionOrderCodes(sb, access.current?.code ?? null) : Promise.resolve([] as string[]),  // 296: no label for these
  ]);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-dispatch-page">
      <div className="print:hidden">
        <WhOdsHeader
          access={access}
          title="Dispatch and freight"
          subtitle={`${access.current ? access.current.name : 'All warehouses'} · label packed parcels, check each label against its order, hand over to the carrier with a manifest, or build a freight pallet.`}
        />
      </div>
      <DispatchScreen
        board={board}
        labelUrls={urls}
        collections={collections}
        warehouseNames={Object.fromEntries(access.warehouses.map((w) => [w.code, w.name]))}
        cities={Object.fromEntries(access.warehouses.map((w) => [w.code, w.city]))}
      />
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

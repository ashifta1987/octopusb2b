// ODS T9 · Warehouse OS Dock appointments route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { DockScreen, type DockBoard } from '../_components/dock-screen';

export const metadata = { title: 'Dock appointments · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/dock');
  const sp = await searchParams;
  const day = sp.day && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : null;
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_dock_board', { p_warehouse: access.current?.code ?? null, p_day: day });
  if (error) throw new Error(`Could not load the dock: ${error.message}`);
  const bookable = access.warehouses
    .filter((w) => w.status === 'active' && ['receiver', 'supervisor', 'admin'].includes(w.role ?? ''))
    .filter((w) => !access.current || w.code === access.current.code);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-dock-page">
      <WhOdsHeader
        access={access}
        title="Dock appointments"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · Booked → Arrived → Unloading → Done. A slot with no stock notice cannot be checked in.`}
      />
      <DockScreen
        board={data as DockBoard}
        bookable={bookable.map((w) => ({ code: w.code, name: w.name }))}
        warehouseNames={Object.fromEntries(access.warehouses.map((w) => [w.code, w.name]))}
      />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ day?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

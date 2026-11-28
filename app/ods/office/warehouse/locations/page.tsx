// ODS T9 · Warehouse OS Locations route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { LocationsScreen, type Location } from '../_components/locations-screen';

export const metadata = { title: 'Locations · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/locations');
  if (!access.isAdmin) redirect('/office/warehouse');
  const sb = await createClient();
  const [locs, stock] = await Promise.all([
    sb
      .from('warehouses')
      .select('code, name, country, province, city, address, email, phone, hours, timezone, status, is_default, updated_at')
      .order('is_default', { ascending: false })
      .order('name'),
    sb.from('warehouse_stock').select('warehouse_id, on_hand_qty'),
  ]);
  if (locs.error) throw new Error(`Could not load locations: ${locs.error.message}`);
  const units = new Map<string, number>();
  for (const r of (stock.data ?? []) as { warehouse_id: string; on_hand_qty: number }[]) {
    units.set(r.warehouse_id, (units.get(r.warehouse_id) ?? 0) + Number(r.on_hand_qty));
  }

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-locations-page">
      <WhOdsHeader
        access={access}
        title="Locations"
        subtitle="Warehouses in China. Every location has the same features; closed locations stay as history."
      />
      <LocationsScreen rows={((locs.data ?? []) as Location[]).map((l) => ({ ...l, units: units.get(l.code) ?? 0 }))} />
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

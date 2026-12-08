// ODS T9 · Warehouse OS Bins route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../../_components/wh-header-ods';
import { BinsScreen, type BinAdminRow } from '../../_components/bins-screen';

export const metadata = { title: 'Bins · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/putaway/bins');
  const sb = await createClient();
  let q = sb.from('wh_bins').select('id, code, warehouse_code, zone, status, block_reason, created_at').order('warehouse_code').order('code').limit(5000);
  if (access.current) q = q.eq('warehouse_code', access.current.code);
  const [{ data: bins, error }, { data: stock, error: e2 }] = await Promise.all([
    q,
    (access.current ? sb.from('wh_bin_stock').select('bin_id, qty').eq('warehouse_code', access.current.code) : sb.from('wh_bin_stock').select('bin_id, qty')).limit(20000),
  ]);
  if (error || e2) throw new Error(`Could not load bins: ${(error ?? e2)!.message}`);
  const units = new Map<string, number>();
  for (const s of (stock ?? []) as { bin_id: string; qty: number }[]) units.set(s.bin_id, (units.get(s.bin_id) ?? 0) + s.qty);
  const rows: BinAdminRow[] = ((bins ?? []) as Omit<BinAdminRow, 'units'>[]).map((b) => ({ ...b, units: units.get(b.id) ?? null }));
  const manageable = access.warehouses
    .filter((w) => ['active', 'paused'].includes(w.status) && ['receiver', 'supervisor', 'admin'].includes(w.role ?? ''))
    .filter((w) => !access.current || w.code === access.current.code)
    .map((w) => ({ code: w.code, name: w.name }));

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-bins-page">
      <WhOdsHeader
        access={access}
        crumbs={[
          { label: 'Warehouse OS', href: '/office/warehouse' },
          { label: 'Putaway and pallets', href: '/office/warehouse/putaway' },
          { label: 'Bins' },
        ]}
        title="Bins"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · every bin is rack-row-bin (A-01-03) and has its own location label.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button href="/office/warehouse/labels?kind=bin" variant="secondary" size="sm" intent="utility" appearance="outline" iconStart={<Printer className="act-i" aria-hidden="true" />}>Bin labels</Button>
            <Button href="/office/warehouse/putaway" variant="secondary" size="sm" intent="secondary" appearance="outline" iconStart={<ArrowLeft className="act-i" aria-hidden="true" />}>Putaway</Button>
          </div>
        }
      />
      <BinsScreen rows={rows} manageable={manageable} warehouseNames={Object.fromEntries(access.warehouses.map((w) => [w.code, w.name]))} />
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

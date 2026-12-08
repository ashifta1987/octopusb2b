// ODS T9 · Warehouse OS Putaway and pallets route in the ODS Back Office frame (Part B comfortable floor).
import { Suspense } from 'react';
import { Settings } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { PutawayBoard } from '@/lib/warehouse-putaway';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { PutawayScreen } from '../_components/putaway-screen';

export const metadata = { title: 'Putaway and pallets · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/putaway');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_putaway_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load putaway: ${error.message}`);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-putaway-page">
      <WhOdsHeader
        access={access}
        title="Putaway and pallets"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · put released lots into a rack, row and bin. Putaway changes where stock is, never how much is on hand.`}
        actions={
          <Button href="/office/warehouse/putaway/bins" variant="secondary" size="sm" intent="secondary" appearance="outline" iconStart={<Settings className="act-i" aria-hidden="true" />} data-testid="wh-manage-bins">
            Manage bins
          </Button>
        }
      />
      <PutawayScreen
        board={data as PutawayBoard}
        warehouseNames={Object.fromEntries(access.warehouses.map((w) => [w.code, w.name]))}
        current={access.current?.code ?? null}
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

// ODS T9 · Warehouse OS Carriers and rules route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { credentialsPresent, testSystemRefused, usesTestEndpoint } from '@/lib/carriers';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import type { CarriersBoard } from '@/lib/warehouse-w4';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { CarriersScreen, type EndpointState } from '../_components/carriers-screen';

export const metadata = { title: 'Carriers and rules · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/carriers');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_carriers_board', { p_warehouse: access.current?.code ?? null });
  if (error) throw new Error(`Could not load carriers: ${error.message}`);
  const board = data as CarriersBoard;
  const credentials: Record<string, boolean> = {};
  // where each live account's credentials point (decided on the server; names only, never a key)
  const endpoints: Record<string, EndpointState> = {};
  for (const st of board.stations) {
    for (const a of st.accounts) {
      const ref = { carrier: a.carrier, mode: a.mode, credentialEnv: a.credential_env };
      credentials[a.id] = credentialsPresent(ref);
      endpoints[a.id] = testSystemRefused(ref) ? 'refused' : usesTestEndpoint(ref) ? 'test' : 'live';
    }
  }

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-carriers-page">
      <WhOdsHeader
        access={access}
        title="Carriers and rules"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · rules pick the YunExpress or 4PX service by country, product type and weight, with a fallback. A second admin approves every change.`}
      />
      <CarriersScreen board={board} credentials={credentials} endpoints={endpoints} />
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

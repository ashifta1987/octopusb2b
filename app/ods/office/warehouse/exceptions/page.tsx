// ODS T9 · Warehouse OS Exceptions route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { EXCEPTION_KINDS, type ExceptionKind, type ExceptionsBoard } from '@/lib/warehouse-w3b';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { ExceptionsScreen } from '../_components/exceptions-screen';

export const metadata = { title: 'Exceptions · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ status?: string; kind?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/exceptions');
  const sp = await searchParams;
  const status = ['open', 'resolved', 'all'].includes(sp.status ?? '') ? sp.status! : 'open';
  const kind = (EXCEPTION_KINDS as readonly string[]).includes(sp.kind ?? '') ? (sp.kind as ExceptionKind) : null;
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_exceptions_board', { p_warehouse: access.current?.code ?? null, p_status: status, p_kind: kind });
  if (error) throw new Error(`Could not load exceptions: ${error.message}`);

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-exceptions-page">
      <WhOdsHeader
        access={access}
        title="Exceptions"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · weight, receiving, label, stock and carrier problems. Assign an owner, record the resolution, release the order.`}
      />
      <ExceptionsScreen board={data as ExceptionsBoard} status={status} kind={kind} />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ status?: string; kind?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

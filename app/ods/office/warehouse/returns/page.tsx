// ODS T9 · Warehouse OS Returns route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { signReturnPhotos } from '@/lib/warehouse-media';
import type { ReturnsBoard } from '@/lib/warehouse-w5';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { ReturnsScreen } from '../_components/returns-screen';

export const metadata = { title: 'Returns · Warehouse' };

async function Content({ searchParams }: { searchParams: Promise<{ status?: string; r?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/returns');
  const sp = await searchParams;
  const status = ['open', 'done', 'all'].includes(sp.status ?? '') ? sp.status! : 'open';
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_returns_board', { p_warehouse: access.current?.code ?? null, p_status: status });
  if (error) throw new Error(`Could not load returns: ${error.message}`);
  const board = data as ReturnsBoard;
  const urls = await signReturnPhotos(sb, board.returns.flatMap((r) => r.photos.map((p) => p.path)));
  board.returns = board.returns.map((r) => ({ ...r, photos: r.photos.map((p) => ({ ...p, url: urls.get(p.path) ?? null })) }));

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-returns-page">
      <WhOdsHeader
        access={access}
        title="Returns"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · register returned parcels, photograph and grade them; the client decides restock, discard or send back.`}
      />
      <ReturnsScreen board={board} status={status} focus={(sp.r ?? '').toUpperCase()} />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ status?: string; r?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

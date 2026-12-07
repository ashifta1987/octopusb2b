import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { requireAccount } from '../_lib/loaders';
import { PageWrap } from '../_services/ui';
import { loadMyPledges } from './_lib/loaders';
import { OdsPoolsView } from './_components/pools-view';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

export const metadata = { title: 'Group buys' };

async function PoolsContent({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const s = await requireAccount('/account/pools');
  const [{ filter }, { rows, error }] = await Promise.all([searchParams, loadMyPledges(s.org!.id)]);
  return (
    <>
      <OdsPoolsView all={rows} filter={filter} error={error} />
      <PageWrap>
        <Suspense fallback={null}>
          <CalculatorEmbedLoader code="F" title="Estimate" />
        </Suspense>
      </PageWrap>
    </>
  );
}

/** ODS `/account/pools` — company group-buy pledges inside the ODS My account frame. */
export default function OdsMyPoolsPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-56" label="Loading group buys" />
          <Skeleton silent className="h-64 rounded-ods-card" />
        </PageWrap>
      }
    >
      <PoolsContent searchParams={searchParams} />
    </Suspense>
  );
}

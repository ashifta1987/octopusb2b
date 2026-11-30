import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { requireAccount } from '../../_lib/loaders';
import { PageWrap } from '../../_services/ui';
import { loadMyPledgeDetail } from '../_lib/loaders';
import { OdsPledgeDetailView } from '../_components/pledge-detail-view';

export const metadata: Metadata = { title: 'Group buy pledge', robots: { index: false, follow: false } };

async function PledgeContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireAccount(`/account/pools/${encodeURIComponent(id)}`);
  const pledge = await loadMyPledgeDetail(decodeURIComponent(id), s.org!.id);
  if (!pledge) notFound();
  return <OdsPledgeDetailView pledge={pledge} />;
}

/** ODS `/account/pools/[id]` — pledge detail inside the ODS My account frame. Enforces ownership via RLS + org_id check. */
export default function OdsPledgeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-56" label="Loading pledge details" />
          <Skeleton silent className="h-64 rounded-ods-card" />
        </PageWrap>
      }
    >
      <PledgeContent params={params} />
    </Suspense>
  );
}

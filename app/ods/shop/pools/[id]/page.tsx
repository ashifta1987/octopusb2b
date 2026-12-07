import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { nowIso } from '@/lib/core/account';
import { Skeleton } from '@octopus/ui/components/states';
import { getShopViewer } from '@/lib/shop/data';
import { isPoolCardEnabled } from '@/lib/pool-card';
import { subscribePoolAlerts } from '@/app/(store)/pools/actions';
import { loadJoinState, loadPool, resolvePoolCode } from '../_lib/loaders';
import { PoolPageView } from '../_components/pool-page-view';
import { cartAdd } from '../../cart/actions';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

export const metadata: Metadata = { title: 'MOQ pool', robots: { index: false, follow: false } };

type Params = Promise<{ id: string }>;

/**
 * ODS T4 · /shop/pools/[id]. `id` = today's pool identifier, the pool code (POOL-0042, as on /pool/[code]); a pool UUID
 * redirects to its code URL. T5a: Join pool adds a cart pool line (cartAdd) and opens the mini-cart; before migration 253
 * it continues on today's join step (see PoolJoinForm).
 */
export default function ShopPoolPage({ params }: { params: Params }) {
  return (
    <div className="mx-auto w-full max-w-ods-content px-ods-pad-page py-6">
      <Suspense fallback={<Skeleton lines={8} label="Loading pool" />}>
        <Content params={params} />
      </Suspense>
    </div>
  );
}

async function Content({ params }: { params: Params }) {
  const [{ id }, viewer] = await Promise.all([params, getShopViewer()]);
  const code = await resolvePoolCode(id);
  if (!code) notFound();
  const pool = await loadPool(code);
  if (!pool) notFound();
  await connection();
  const now = Date.parse(nowIso());
  const [join, cardEnabled] = await Promise.all([
    loadJoinState(pool, { orgId: viewer.org.id, role: viewer.role }, now),
    isPoolCardEnabled(),
  ]);
  return (
    <div className="flex flex-col gap-6">
      <PoolPageView pool={pool} now={now} join={join} email={viewer.session.email ?? null} notifyAction={subscribePoolAlerts} cartAdd={cartAdd} cardEnabled={cardEnabled} />
      <Suspense fallback={null}>
        <CalculatorEmbedLoader
          code="F"
          title="Estimate"
          initialInputs={{
            pool_id: pool.id,
            pledge_qty: pool.minPledge,
            target_qty: pool.targetQty,
            funded_qty: pool.filledQty,
            currency: pool.currency,
          }}
        />
      </Suspense>
    </div>
  );
}

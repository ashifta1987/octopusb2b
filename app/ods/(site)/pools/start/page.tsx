import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { isOptimizableImage } from '@octopus/ui/image-url';
import { buttonClass } from '@octopus/ui/styles';
import { getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { money } from '@/lib/format';
import { factoryLabel } from '@/lib/factory-label';
import { getStoreContent } from '@/components/store/currency';
import { getPoolStartProduct, listOpenPools } from '@/components/store/data';
import { getSettings, getWalletFunds } from '@/components/account/data';
import type { AddressOpt } from '@/components/store/pools/join-form';
import { poolSettings } from '@/components/store/pools/shared';
import { isPoolCardEnabled } from '@/lib/pool-card';
import { Container } from '../../_components/blocks';
import { OdsStartPoolForm } from './_components/start-pool-form';

export const metadata: Metadata = { title: 'Start a group-buying pool', robots: { index: false } };

type SP = Promise<{ product?: string }>;

function unitSingle(unit: string) {
  if (unit === 'pcs') return 'pc';
  return unit.length > 2 && unit.endsWith('s') ? unit.slice(0, -1) : unit;
}

/** `/pools/start` — ODS start a pool page. Keeps exact auth/org checks, wallet funds, and startPool action. */
export default function OdsStartPoolPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense
      fallback={
        <div className="bg-ods-canvas py-8" aria-busy="true">
          <Container className="max-w-[960px]">
            <Skeleton className="h-[520px] rounded-ods-card" />
          </Container>
        </div>
      }
    >
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const { product: productId = '' } = await searchParams;
  const next = `/pools/start${productId ? `?product=${encodeURIComponent(productId)}` : ''}`;
  const s = await getSession();
  if (!s) redirect(`/login?next=${encodeURIComponent(next)}`);

  const [product, { settings }] = await Promise.all([getPoolStartProduct(productId), getStoreContent()]);
  const rules = poolSettings(settings);

  const shell = (children: React.ReactNode) => (
    <div className="bg-ods-canvas py-8" data-testid="pools-start-page">
      <Container className="max-w-[960px] flex flex-col gap-5">
        <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'MOQ pools', href: '/services/pools' }, { label: 'Start a pool' }]} />
        <h1 className="m-0 text-ods-h1 font-bold text-ods-navy">Start a pool</h1>
        {children}
      </Container>
    </div>
  );

  if (!product) {
    return shell(
      <Card>
        <EmptyState
          title="Choose a product first"
          description="Open any product page and use “Start a pool” in the group-buy card."
          action={
            <Link href="/products" className={buttonClass('primary')}>
              Browse products
            </Link>
          }
        />
      </Card>,
    );
  }
  if (!rules.enabled) {
    return shell(
      <Card className="border-ods-warning bg-ods-warning-tint">
        <p className="m-0 text-ods-body text-ods-navy">
          Group buying is paused right now. You can still{' '}
          <Link href={`/request/sourcing?product=${product.id}`} className="font-semibold text-ods-info underline underline-offset-4">
            request a quote
          </Link>
          .
        </p>
      </Card>,
    );
  }
  if (!s.org) {
    return shell(
      s.isStaff ? (
        <Card className="border-ods-info bg-ods-info-tint">
          <p className="m-0 text-ods-body text-ods-navy">Staff accounts cannot start pools. Sign in with a buyer account.</p>
        </Card>
      ) : (
        <Card className="border-ods-warning bg-ods-warning-tint">
          <p className="m-0 text-ods-body text-ods-navy">
            Complete your company profile to start a pool.{' '}
            <Link href={`/welcome/setup?next=${encodeURIComponent(next)}`} className="font-semibold text-ods-info underline underline-offset-4">
              Finish onboarding
            </Link>
          </p>
        </Card>
      ),
    );
  }

  const sb = await createClient();
  const [{ data: addr }, st, balance, open, cardEnabled] = await Promise.all([
    sb.from('addresses').select('id, label, line1, city, country').eq('org_id', s.org.id).order('is_default', { ascending: false }).order('created_at'),
    getSettings(),
    getWalletFunds(product.currency),
    listOpenPools({ productId: product.id, sort: 'filled', limit: 1 }),
    isPoolCardEnabled(sb),
  ]);
  const existing = open.items[0];
  const u = unitSingle(product.unit);

  return shell(
    <div className="flex flex-col gap-6">
      <Card>
        <div className="flex items-center gap-4">
          {product.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- product media buckets
            <img
              src={product.image_url}
              alt={product.title}
              width={80}
              height={80}
              decoding="async"
              className="size-20 shrink-0 rounded-ods-control bg-ods-canvas object-cover"
              data-unopt={String(!isOptimizableImage(product.image_url))}
            />
          ) : null}
          <div className="min-w-0">
            <Link href={`/p/${product.slug}`} className="text-ods-body font-bold text-ods-navy underline underline-offset-4 hover:text-ods-blue">
              {product.title}
            </Link>
            <div className="mt-1 text-ods-small text-ods-slate">
              MOQ {product.moq.toLocaleString('en-US')} {product.unit}
              {product.factory ? <> · {factoryLabel(product.factory)}</> : null}
            </div>
            {product.tiers.length > 0 ? (
              <div className="mt-1 text-ods-small text-ods-text tabular-nums">
                {product.tiers.map((t) => `${t.min_qty.toLocaleString('en-US')}+ ${money(t.unit_price_minor, product.currency)}/${u}`).join(' · ')}
              </div>
            ) : null}
          </div>
        </div>
      </Card>

      {existing ? (
        <Card className="border-ods-info bg-ods-info-tint">
          <p className="m-0 text-ods-table text-ods-navy">
            There is already an open pool for this product:{' '}
            <Link href={`/pool/${existing.code}`} className="font-semibold underline underline-offset-4">
              {existing.code}
            </Link>{' '}
            ({existing.filled_qty.toLocaleString('en-US')} of {existing.target_qty.toLocaleString('en-US')} {product.unit}). Joining it fills faster than starting a new one.
          </p>
        </Card>
      ) : null}

      <OdsStartPoolForm
        product={{ id: product.id, title: product.title, unit: product.unit, unitOne: u, moq: Math.max(1, product.moq), tiers: product.tiers, currency: product.currency }}
        rules={{
          minDays: rules.minDays,
          maxDays: rules.maxDays,
          defaultDays: rules.defaultDays,
          depositPct: rules.depositPct,
          minPledge: product.pool_minimum_pledge ?? rules.minPledgeDefault,
          maxBuyers: rules.maxBuyers,
        }}
        addresses={(addr ?? []) as AddressOpt[]}
        walletEnabled={st.wallet_enabled}
        cardEnabled={cardEnabled}
        walletBalance={balance.available}
        walletCredit={balance.credit}
        company={s.org.name}
      />
    </div>,
  );
}

import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { isOptimizableImage } from '@octopus/ui/image-url';
import { getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { COUNTRY_NAMES, fmtDate, humanize, money } from '@/lib/format';
import { factoryLabel } from '@/lib/factory-label';
import { getCurrencyContext } from '@/lib/currency';
import { getStoreContent } from '@/components/store/currency';
import { getGroupBuyTerms, getPool, toParticipant, type PoolDetail, type PoolParticipant } from '@/components/store/data';
import { breadcrumbLd, JsonLd, SITE_URL } from '@/components/store/seo';
import { getSettings, getWalletFunds } from '@/components/account/data';
import { Countdown } from '@/components/store/pools/countdown';
import type { AddressOpt } from '@/components/store/pools/join-form';
import { pct, poolSettings, priceAt, type PoolSettings } from '@/components/store/pools/shared';
import { isPoolCardEnabled } from '@/lib/pool-card';
import { Container } from '../../_components/blocks';
import { OdsCopyLinkButton, OdsJoinPoolForm, OdsWithdrawButton } from './_components/join-pool-form';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';
import { OG_DEFAULT } from '@/lib/og';

type Params = Promise<{ code: string }>;
const fmt = (n: number) => n.toLocaleString('en-US');
const ACTIVE = ['pending', 'paid', 'confirmed', 'shipped', 'delivered'];

function unitSingle(unit: string) {
  if (unit === 'pcs') return 'pc';
  return unit.length > 2 && unit.endsWith('s') ? unit.slice(0, -1) : unit;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { code } = await params;
  const p = await getPool(code);
  if (!p) return { title: 'Pool not found', robots: { index: false } };
  const title = `Group buy: ${p.product.title} (${p.code})`;
  const description = `Join pool ${p.code}: ${fmt(p.filled_qty)} of ${fmt(p.target_qty)} ${p.product.unit} pledged by ${p.buyers} buyers. Pool price ${money(p.pool_price_minor, p.currency)} per ${unitSingle(p.product.unit)}, ${p.deposit_pct}% deposit held in escrow.`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `/pool/${p.code}` },
    openGraph: { title, description, type: 'website', url: `/pool/${p.code}`, images: p.product.image_url ? [p.product.image_url] : [OG_DEFAULT] },
    robots: p.status === 'open' ? undefined : { index: false },
  };
}

/** `/pool/[code]` — ODS public MOQ pool detail page. White-label safe (never exposes other buyers' Customer IDs/company names). */
export default function OdsPoolPage({ params }: { params: Params }) {
  return (
    <Suspense
      fallback={
        <div className="bg-ods-canvas py-6" aria-busy="true" aria-label="Loading pool">
          <Container>
            <Skeleton className="h-[520px] rounded-ods-card" />
          </Container>
        </div>
      }
    >
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: Params }) {
  const { code } = await params;
  const p = await getPool(code);
  if (!p) notFound();

  const [{ settings, company }, terms] = await Promise.all([getStoreContent(), getGroupBuyTerms()]);
  const rules = poolSettings(settings);
  const u = unitSingle(p.product.unit);
  const need = Math.max(0, p.target_qty - p.filled_qty);
  const crumbs = [
    { name: 'Home', href: '/' },
    { name: 'MOQ pools', href: '/services/pools' },
    { name: p.product.title, href: `/p/${p.product.slug}` },
    { name: `Pool ${p.code}`, href: `/pool/${p.code}` },
  ];

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: `Group buy: ${p.product.title}`,
    sku: p.code,
    url: `${SITE_URL}/pool/${p.code}`,
    image: p.product.image_url ?? undefined,
    brand: { '@type': 'Brand', name: company?.brand ?? 'Octopus B2B' },
    offers:
      p.pool_price_minor != null
        ? {
            '@type': 'Offer',
            priceCurrency: p.currency,
            price: (p.pool_price_minor / 100).toFixed(2),
            url: `${SITE_URL}/pool/${p.code}`,
            availability: p.status === 'open' ? 'https://schema.org/LimitedAvailability' : 'https://schema.org/SoldOut',
            priceValidUntil: p.deadline_at.slice(0, 10),
            eligibleQuantity: { '@type': 'QuantitativeValue', minValue: p.min_pledge, unitText: p.product.unit },
            seller: { '@type': 'Organization', name: company?.brand ?? 'Octopus B2B' },
          }
        : undefined,
  };

  const targetTier = p.tiers.reduce((idx, t, i) => (p.target_qty >= t.min_qty ? i : idx), 0);
  const currentTier = p.tiers.reduce((idx, t, i) => (p.filled_qty >= t.min_qty ? i : idx), 0);

  return (
    <div className="bg-ods-canvas py-6" data-testid="pool-detail-page">
      <JsonLd data={ld} />
      <JsonLd data={breadcrumbLd(crumbs)} />
      <Container className="flex flex-col gap-6">
        <Breadcrumbs items={crumbs.map((c, i, arr) => (i === arr.length - 1 ? { label: c.name } : { label: c.name, href: c.href }))} />

        <div className="grid items-start gap-6 ods-desktop:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-6">
            <Card>
              <div className="flex flex-col gap-5 ods-tablet:flex-row">
                {p.product.image_url ? (
                  // eslint-disable-next-line @next/next/no-img-element -- product media buckets
                  <img
                    src={p.product.image_url}
                    alt={p.product.title}
                    width={128}
                    height={128}
                    decoding="async"
                    data-unopt={String(!isOptimizableImage(p.product.image_url))}
                    className="size-32 shrink-0 rounded-ods-control bg-ods-canvas object-cover"
                  />
                ) : null}
                <div className="min-w-0 flex-1">
                  {p.status === 'open' ? (
                    <StatusPill tone="warning">
                      Pool closes in <Countdown to={p.deadline_at} withMinutes className="tabular-nums" />
                    </StatusPill>
                  ) : (
                    <StatusPill status={p.status}>Pool {humanize(p.status).toLowerCase()}</StatusPill>
                  )}
                  <h1 className="m-0 mt-3 text-ods-h1 font-bold text-ods-navy">Group buy: {p.product.title}</h1>
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-ods-small text-ods-slate">
                    <span className="tabular-nums">{p.code}</span>
                    {p.factory ? <span>{factoryLabel(p.factory)}</span> : null}
                    {p.product.hs_code ? <span>HS {p.product.hs_code}</span> : null}
                    <Link href={`/p/${p.product.slug}`} className="font-semibold text-ods-info underline underline-offset-4">
                      View product
                    </Link>
                  </div>
                  <p className="m-0 mt-3 text-ods-body text-ods-text">
                    Join this pool to buy fewer pieces at the factory tier price. Everyone pays a {p.deposit_pct}% deposit now. When the pool fills, Octopus places one order with the supplier and ships each buyer their part.
                  </p>
                </div>
              </div>
            </Card>

            <Card title="Pool progress" headingLevel={2}>
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex flex-wrap items-baseline gap-3">
                    <span className="text-[32px] leading-none font-bold text-ods-navy tabular-nums">
                      {fmt(p.filled_qty)}{' '}
                      <span className="text-ods-body font-normal text-ods-slate">
                        / {fmt(p.target_qty)} {p.product.unit}
                      </span>
                    </span>
                    {p.week_qty > 0 ? <span className="text-ods-small font-semibold text-ods-success">+{fmt(p.week_qty)} {p.product.unit} this week</span> : null}
                  </div>
                  <span className="text-ods-small text-ods-text">
                    {p.buyers} {p.buyers === 1 ? 'buyer' : 'buyers'} joined{need > 0 ? ` · needs ${fmt(need)} ${p.product.unit} more` : ' · target reached'}
                  </span>
                </div>

                <div
                  className="h-3 w-full overflow-hidden rounded-full bg-ods-line"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={p.target_qty}
                  aria-valuenow={Math.min(p.filled_qty, p.target_qty)}
                  aria-label={`${fmt(p.filled_qty)} of ${fmt(p.target_qty)} ${p.product.unit} pledged`}
                >
                  <div className="h-full rounded-full bg-ods-success" style={{ width: `${pct(p.filled_qty, p.target_qty)}%` }} />
                </div>

                {p.tiers.length > 0 ? (
                  <ul className="m-0 grid list-none gap-3 p-0 ods-tablet:grid-cols-3">
                    {p.tiers.slice(0, 3).map((t, i) => (
                      <li
                        key={t.min_qty}
                        className={`rounded-ods-control border px-4 py-3 ${i === targetTier ? 'border-ods-blue bg-ods-blue-tint' : 'border-ods-line bg-ods-canvas'}`}
                      >
                        <div className="text-ods-small text-ods-slate">
                          At {fmt(t.min_qty)} {p.product.unit}
                        </div>
                        <div className="mt-0.5 text-ods-h2 font-bold text-ods-navy tabular-nums">
                          {money(t.unit_price_minor, p.currency)} / {u}
                        </div>
                        <div className="text-ods-small text-ods-slate">
                          tier {i + 1}
                          {i === currentTier ? ' · current' : ''}
                          {i === targetTier ? ' · if pool fills' : ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </Card>

            <Card
              title="Buyers in this pool"
              description="Other buyers see only country and quantity — never your company or Customer ID."
              headingLevel={2}
              bodyClassName="p-0"
            >
              <Suspense fallback={<BuyersTable pool={p} />}>
                <BuyersWithMe pool={p} />
              </Suspense>
            </Card>

            <Card title="How a MOQ pool works" headingLevel={2}>
              <ol className="m-0 list-decimal space-y-2.5 ps-5 text-ods-table leading-relaxed text-ods-text">
                <li>
                  <b className="text-ods-navy">Pledge your quantity</b> and pay a {p.deposit_pct}% deposit from your wallet or by bank transfer. Your deposit is held in escrow by Octopus.
                </li>
                <li>
                  <b className="text-ods-navy">Wait for the pool to fill.</b> Share the pool link with partners if you want. New buyers&apos; pledges push the price down for everyone.
                </li>
                <li>
                  <b className="text-ods-navy">If the pool fills before the deadline:</b> every buyer gets a proforma invoice for the balance ({100 - p.deposit_pct}%) at the pool price. Pay within {rules.balanceHours} hours.
                </li>
                <li>
                  <b className="text-ods-navy">Octopus places one order</b> with the supplier. QC inspection is shared. Each buyer gets a separate shipment to their address with its own tracking.
                </li>
                <li>
                  <b className="text-ods-navy">If the pool does not fill:</b> all deposits are refunded to each buyer&apos;s wallet. No one is charged.
                </li>
              </ol>
              <ul className="m-0 mt-4 flex list-none flex-wrap gap-x-5 gap-y-1 border-t border-ods-line p-0 pt-3 text-ods-small text-ods-slate">
                <li>· Minimum pledge {fmt(p.min_pledge)} {p.product.unit}</li>
                <li>· Deposit non-refundable if you back out after the pool fills</li>
                <li>
                  · Governed by our{' '}
                  <Link href="/pools/terms" className="font-semibold text-ods-info underline underline-offset-4">
                    Group Buy Terms
                  </Link>
                  {terms ? ` (${terms.version})` : ''}
                </li>
              </ul>
            </Card>

            <Suspense fallback={null}>
              <CalculatorEmbedLoader
                code="F"
                title="Estimate"
                loginHref={`/login?next=${encodeURIComponent(`/pool/${p.code}`)}`}
                initialInputs={{
                  pool_id: p.id,
                  product_id: p.product.id,
                  pledge_qty: p.min_pledge,
                  target_qty: p.target_qty,
                  funded_qty: p.filled_qty,
                  currency: p.currency,
                }}
              />
            </Suspense>
          </div>

          <aside className="flex min-w-0 flex-col gap-5 ods-desktop:sticky ods-desktop:top-20">
            <Card className="border-2 border-ods-blue" title="Join this pool" headingLevel={2}>
              <div className="mb-4 rounded-ods-control bg-ods-blue-tint px-4 py-3 text-ods-small text-ods-navy">
                <b>Current pool price</b> at {fmt(p.filled_qty)} {p.product.unit}:{' '}
                <span className="font-semibold tabular-nums">
                  {money(p.pool_price_minor, p.currency)} / {u}
                </span>
                .
                {p.target_price_minor != null && p.target_price_minor !== p.pool_price_minor ? (
                  <> Reaches <span className="font-semibold tabular-nums">{money(p.target_price_minor, p.currency)}</span> if the pool fills.</>
                ) : null}
              </div>
              <Suspense fallback={<Skeleton className="h-[360px]" />}>
                <JoinPanel pool={p} rules={rules} termsId={terms?.id ?? p.terms_version_id} />
              </Suspense>
            </Card>

            <Card title="Pool starter" headingLevel={2}>
              {p.starter ? (
                <div className="flex items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-ods-navy text-ods-small font-semibold text-white" aria-hidden="true">
                    {p.starter.country ?? '—'}
                  </span>
                  <div>
                    <div className="font-semibold text-ods-navy">Buyer</div>
                    <div className="text-ods-small text-ods-slate">{p.starter.country ? (COUNTRY_NAMES[p.starter.country] ?? p.starter.country) : 'Country not shared'}</div>
                  </div>
                </div>
              ) : (
                <p className="m-0 text-ods-small text-ods-slate">Opened by a verified Octopus buyer.</p>
              )}
              <p className="m-0 mt-3 text-ods-small text-ods-slate">
                Started on {fmtDate(p.created_at)}. Pool starters do not get a special rate; they just open the pool for others to join.
              </p>
              <div className="mt-3">
                <OdsCopyLinkButton url={`${SITE_URL}/pool/${p.code}`} />
              </div>
            </Card>

            <Card title="Safeguards" headingLevel={2}>
              <ul className="m-0 list-disc space-y-1.5 ps-5 text-ods-small text-ods-text">
                <li>Deposits held by Octopus in escrow, not sent to the supplier.</li>
                <li>Shared QC inspection before shipment, report shared with every buyer.</li>
                <li>Separate claim window and refund route for each buyer.</li>
                <li>Pool capped at {p.max_buyers} buyers to keep logistics simple.</li>
              </ul>
            </Card>
          </aside>
        </div>
      </Container>
    </div>
  );
}

function BuyersTable({ pool: p, rows: given, company }: { pool: PoolDetail; rows?: PoolParticipant[]; company?: string }) {
  const rows = [...(given ?? p.participants)].sort((a, b) => Number(b.is_mine) - Number(a.is_mine) || b.joined_at.localeCompare(a.joined_at));
  if (!rows.length) return <p className="m-0 px-ods-pad-card pb-ods-pad-card text-ods-table text-ods-slate">No buyers yet — be the first to pledge.</p>;
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable table">
      <table className="w-full border-collapse text-ods-table">
        <thead>
          <tr className="bg-ods-canvas text-ods-small text-ods-slate">
            <th scope="col" className="px-4 py-2 text-start font-semibold">
              Buyer
            </th>
            <th scope="col" className="px-4 py-2 text-start font-semibold">
              Country
            </th>
            <th scope="col" className="px-4 py-2 text-end font-semibold">
              Pledged
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${i}-${r.joined_at}`} className={r.is_mine ? 'bg-ods-blue-tint' : 'border-t border-ods-line'}>
              <td className="px-4 py-2.5 font-semibold text-ods-navy">
                {r.is_mine ? (
                  <>
                    You{company ? ` · ${company}` : ''}
                    {r.buyer_code ? <span className="font-normal text-ods-slate"> · {r.buyer_code}</span> : null}
                  </>
                ) : (
                  'Buyer'
                )}
              </td>
              <td className="px-4 py-2.5 text-ods-text">{r.country ? (COUNTRY_NAMES[r.country] ?? r.country) : '—'}</td>
              <td className="px-4 py-2.5 text-end tabular-nums text-ods-navy">
                {fmt(r.qty)} {p.product.unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

async function BuyersWithMe({ pool }: { pool: PoolDetail }) {
  const s = await getSession();
  if (!s?.org) return <BuyersTable pool={pool} />;
  const sb = await createClient();
  const { data, error } = await sb.from('pool_public_view').select('country, qty, status, joined_at, is_mine, buyer_code').eq('pool_id', pool.id).order('joined_at');
  if (error || !data) return <BuyersTable pool={pool} />;
  return <BuyersTable pool={pool} rows={data.map(toParticipant)} company={s.org.name} />;
}

type MyPledge = {
  id: string;
  qty: number;
  status: string;
  deposit_minor: number;
  balance_minor: number | null;
  currency: string;
  pay_source: string;
  order_id: string | null;
  order_code: string | null;
  order_total_minor: number | null;
  order_paid_minor: number | null;
  balance_due_at: string | null;
  pool_status: string;
};

async function JoinPanel({ pool: p, rules, termsId }: { pool: PoolDetail; rules: PoolSettings; termsId: string | null }) {
  const s = await getSession();
  const next = `/pool/${p.code}`;
  if (!s) {
    return (
      <div className="flex flex-col gap-3 text-ods-table">
        <p className="m-0 text-ods-text">
          Sign in to pledge. Minimum pledge {fmt(p.min_pledge)} {p.product.unit}, {p.deposit_pct}% deposit held in escrow.
        </p>
        <Link href={`/login?next=${encodeURIComponent(next)}`} className={buttonClass('primary', 'md', true)}>
          Sign in to join
        </Link>
        <Link href={`/signup?next=${encodeURIComponent(next)}`} className={buttonClass('secondary', 'md', true)}>
          Create a buyer account
        </Link>
      </div>
    );
  }
  if (!s.org) {
    return s.isStaff ? (
      <p className="m-0 rounded-ods-control border border-ods-info bg-ods-info-tint p-3 text-ods-small text-ods-navy">
        You are signed in as staff. Manage pools in{' '}
        <Link href="/admin/pools" className="font-semibold underline underline-offset-4">
          Admin › Group buying
        </Link>
        .
      </p>
    ) : (
      <p className="m-0 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3 text-ods-small text-ods-navy">
        Complete your company profile to join.{' '}
        <Link href={`/welcome/setup?next=${encodeURIComponent(next)}`} className="font-semibold underline underline-offset-4">
          Finish onboarding
        </Link>
      </p>
    );
  }

  const sb = await createClient();
  const [{ data: mine }, { data: addr }, settings, balance, ctx, cardEnabled] = await Promise.all([
    sb
      .from('pool_pledge_mine_view')
      .select('id, qty, status, deposit_minor, balance_minor, currency, pay_source, order_id, order_code, order_total_minor, order_paid_minor, balance_due_at, pool_status')
      .eq('pool_id', p.id)
      .eq('org_id', s.org.id)
      .in('status', ACTIVE)
      .order('joined_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    sb.from('addresses').select('id, label, line1, city, country').eq('org_id', s.org.id).order('is_default', { ascending: false }).order('created_at'),
    getSettings(),
    getWalletFunds(p.currency),
    getCurrencyContext(),
    isPoolCardEnabled(sb),
  ]);

  if (mine) return <MyPledgeCard pledge={mine as MyPledge} pool={p} />;
  if (p.status !== 'open') {
    return (
      <p className="m-0 text-ods-table text-ods-slate">
        This pool is {humanize(p.status).toLowerCase()} and no longer takes pledges.{' '}
        <Link href="/services/pools" className="font-semibold text-ods-blue underline underline-offset-4">
          See MOQ pools
        </Link>
        .
      </p>
    );
  }
  if (!rules.enabled) {
    return <p className="m-0 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3 text-ods-small text-ods-navy">Group buying is paused right now. Please check back later.</p>;
  }
  if (ctx.currency !== p.currency) {
    return (
      <p className="m-0 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3 text-ods-small text-ods-navy">
        This pool is priced in {p.currency}, but Octopus now bills in {ctx.currency}, so it cannot take new pledges. Start a new pool on the{' '}
        <Link href={`/p/${p.product.slug}`} className="font-semibold underline underline-offset-4">
          product page
        </Link>
        .
      </p>
    );
  }
  if (p.buyers >= p.max_buyers) {
    return <p className="m-0 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3 text-ods-small text-ods-navy">This pool has reached its {p.max_buyers}-buyer limit.</p>;
  }

  return (
    <OdsJoinPoolForm
      pool={{
        id: p.id,
        code: p.code,
        currency: p.currency,
        min_pledge: p.min_pledge,
        filled_qty: p.filled_qty,
        target_qty: p.target_qty,
        deposit_pct: p.deposit_pct,
        tiers: p.tiers,
        unit: p.product.unit,
        unitOne: unitSingle(p.product.unit),
      }}
      addresses={(addr ?? []) as AddressOpt[]}
      walletEnabled={settings.wallet_enabled}
      cardEnabled={cardEnabled}
      walletBalance={balance.available}
      walletCredit={balance.credit}
      termsId={termsId}
      company={s.org.name}
    />
  );
}

function MyPledgeCard({ pledge: m, pool: p }: { pledge: MyPledge; pool: PoolDetail }) {
  const unpaid = m.order_total_minor != null && m.order_paid_minor != null ? Math.max(0, Number(m.order_total_minor) - Number(m.order_paid_minor)) : null;
  const est = priceAt(p.tiers, Math.max(p.target_qty, p.filled_qty));
  return (
    <div className="flex flex-col gap-3 text-ods-table">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-ods-navy">Your pledge</span>
        <StatusPill status={m.status}>{m.status === 'pending' ? 'Deposit pending' : m.status === 'paid' ? 'Deposit paid' : humanize(m.status)}</StatusPill>
      </div>
      <dl className="m-0 flex flex-col gap-1.5 text-ods-small">
        <div className="flex justify-between gap-2">
          <dt className="text-ods-slate">Quantity</dt>
          <dd className="m-0 font-semibold text-ods-navy tabular-nums">
            {fmt(m.qty)} {p.product.unit}
          </dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-ods-slate">Deposit ({m.pay_source === 'wallet' ? 'wallet' : 'bank transfer'})</dt>
          <dd className="m-0 font-semibold text-ods-navy tabular-nums">{money(m.deposit_minor, m.currency)}</dd>
        </div>
        {m.order_id && unpaid != null ? (
          <div className="flex justify-between gap-2">
            <dt className="text-ods-slate">Balance due</dt>
            <dd className="m-0 font-semibold text-ods-navy tabular-nums">{money(unpaid, m.currency)}</dd>
          </div>
        ) : est != null ? (
          <div className="flex justify-between gap-2">
            <dt className="text-ods-slate">Balance when pool fills (est.)</dt>
            <dd className="m-0 font-semibold text-ods-navy tabular-nums">{money(Math.max(0, est * m.qty - m.deposit_minor), m.currency)}</dd>
          </div>
        ) : null}
      </dl>

      {m.status === 'pending' ? (
        <p className="m-0 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3 text-ods-small text-ods-navy">
          Pay the {money(m.deposit_minor, m.currency)} deposit by bank transfer — your pledge lapses if it is unpaid when the pool fills.
        </p>
      ) : null}

      {m.order_id && unpaid != null && unpaid > 0 ? (
        <div className="rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3 text-ods-small text-ods-navy">
          <div className="font-semibold">
            The pool filled — pay your balance
            {m.balance_due_at ? (
              <>
                {' '}
                within <Countdown to={m.balance_due_at} withMinutes />
              </>
            ) : null}
            .
          </div>
          <p className="m-0 mt-1">If the balance is unpaid by the deadline, the deposit is forfeited (Group Buy Terms §6).</p>
          <Link href={`/account/orders/${m.order_id}`} className={`${buttonClass('primary', 'sm')} mt-3`}>
            Pay balance{m.order_code ? ` · ${m.order_code}` : ''}
          </Link>
        </div>
      ) : null}

      {m.order_id && unpaid === 0 ? (
        <p className="m-0 rounded-ods-control border border-ods-success bg-ods-success-tint p-3 text-ods-small text-ods-navy">
          Balance paid — order{' '}
          <Link href={`/account/orders/${m.order_id}`} className="font-semibold underline underline-offset-4">
            {m.order_code}
          </Link>{' '}
          is confirmed.
        </p>
      ) : null}

      {p.status === 'open' && ['pending', 'paid'].includes(m.status) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ods-line pt-3">
          <span className="text-ods-small text-ods-slate">You can back out until the pool fills.</span>
          <OdsWithdrawButton pledgeId={m.id} code={p.code} />
        </div>
      ) : null}

      <Link href="/account/pools" className="inline-flex min-h-11 items-center font-semibold text-ods-info underline underline-offset-4 ods-tablet:min-h-0">
        All my group buys →
      </Link>
    </div>
  );
}

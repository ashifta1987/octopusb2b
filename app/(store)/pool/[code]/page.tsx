import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { money, fmtDate, COUNTRY_NAMES, humanize } from '@/lib/format';
import { StatusBadge, Notice } from '@/components/ui';
import { getStoreContent } from '@/components/store/currency';
import { getPool, getGroupBuyTerms, toParticipant, type PoolDetail, type PoolParticipant } from '@/components/store/data';
import { factoryLabel } from '@/lib/factory-label';
import { ProductImage, unitOne } from '@/components/store/product-card';
import { Breadcrumbs, JsonLd, breadcrumbLd, SITE_URL } from '@/components/store/seo';
import { BrandMark } from '@/components/site/ui';
import { getSettings, getWalletFunds } from '@/components/account/data';
import { getCurrencyContext } from '@/lib/currency';
import { Countdown } from '@/components/store/pools/countdown';
import { JoinPoolForm, type AddressOpt } from '@/components/store/pools/join-form';
import { WithdrawButton, CopyLinkButton } from '@/components/store/pools/pool-actions';
import { fillTone, pct, poolSettings, priceAt, type PoolSettings } from '@/components/store/pools/shared';
import { isPoolCardEnabled } from '@/lib/pool-card';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

type Params = Promise<{ code: string }>;
const fmt = (n: number) => n.toLocaleString('en-US');
const ACTIVE = ['pending', 'paid', 'confirmed', 'shipped', 'delivered'];

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { code } = await params;
  const p = await getPool(code);
  if (!p) return { title: 'Pool not found', robots: { index: false } };
  const title = `Group buy: ${p.product.title} (${p.code})`;
  const description = `Join pool ${p.code}: ${fmt(p.filled_qty)} of ${fmt(p.target_qty)} ${p.product.unit} pledged by ${p.buyers} buyers. Pool price ${money(p.pool_price_minor, p.currency)} per ${unitOne(p.product.unit)}, ${p.deposit_pct}% deposit held in escrow.`;
  return {
    title: { absolute: title }, description,
    alternates: { canonical: `/pool/${p.code}` },
    openGraph: { title, description, type: 'website', url: `/pool/${p.code}`, images: p.product.image_url ? [p.product.image_url] : undefined },
    robots: p.status === 'open' ? undefined : { index: false },
  };
}

/** Pool.png — pool detail (SPEC §18.4). Public parts are cached ('pools'); the join panel and "You" row stream per user. */
export default function PoolPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<PoolSkeleton />}>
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
  const u = unitOne(p.product.unit);
  const need = Math.max(0, p.target_qty - p.filled_qty);
  const tone = fillTone(p.filled_qty, p.target_qty);
  const crumbs = [
    { name: 'Home', href: '/' }, { name: 'Group buying pools', href: '/pools' },
    { name: p.product.title, href: `/p/${p.product.slug}` }, { name: `Pool ${p.code}`, href: `/pool/${p.code}` },
  ];
  const ld = {
    '@context': 'https://schema.org', '@type': 'Product',
    name: `Group buy: ${p.product.title}`, sku: p.code, url: `${SITE_URL}/pool/${p.code}`,
    image: p.product.image_url ?? undefined,
    brand: { '@type': 'Brand', name: company?.brand ?? 'Octopus B2B' },
    offers: p.pool_price_minor != null ? {
      '@type': 'Offer', priceCurrency: p.currency, price: (p.pool_price_minor / 100).toFixed(2), url: `${SITE_URL}/pool/${p.code}`,
      availability: p.status === 'open' ? 'https://schema.org/LimitedAvailability' : 'https://schema.org/SoldOut',
      priceValidUntil: p.deadline_at.slice(0, 10),
      eligibleQuantity: { '@type': 'QuantitativeValue', minValue: p.min_pledge, unitText: p.product.unit },
      seller: { '@type': 'Organization', name: company?.brand ?? 'Octopus B2B' },
    } : undefined,
  };
  const markers = p.tiers.filter((t, i) => i > 0 && t.min_qty < p.target_qty);
  const targetTier = p.tiers.reduce((idx, t, i) => (p.target_qty >= t.min_qty ? i : idx), 0);
  const currentTier = p.tiers.reduce((idx, t, i) => (p.filled_qty >= t.min_qty ? i : idx), 0);

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-6">
      <JsonLd data={ld} />
      <JsonLd data={breadcrumbLd(crumbs)} />
      {/* Octopus MOQ Pool sub-brand mark (brand guidelines 27 Nov): on Pearl, with clear space */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <Breadcrumbs items={crumbs} />
        <BrandMark brand="pools" />
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_380px] mt-3 items-start">
        <div className="space-y-6 min-w-0">
          {/* Hero */}
          <section className="card p-6 flex flex-col sm:flex-row gap-6">
            <div className="w-[120px] shrink-0 rounded-[12px] overflow-hidden"><ProductImage src={p.product.image_url} alt={p.product.title} className="aspect-square" width={240} height={240} /></div>
            <div className="min-w-0">
              {p.status === 'open'
                ? <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-bg text-warn text-[12px] font-semibold px-2.5 py-1">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2 2" /></svg>
                    Pool closes in <Countdown to={p.deadline_at} withMinutes className="mono" />
                  </span>
                : <StatusBadge status={p.status} label={`Pool ${humanize(p.status).toLowerCase()}`} />}
              <h1 className="text-[26px] sm:text-[32px] font-extrabold leading-tight mt-3">Group buy: {p.product.title}</h1>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-[14px] text-muted mt-2">
                <span className="mono">{p.code}</span>
                {p.factory && <span>{factoryLabel(p.factory)}</span>}
                {p.product.hs_code && <span>HS {p.product.hs_code}</span>}
                <Link href={`/p/${p.product.slug}`} className="text-coral-text font-semibold">View product</Link>
              </div>
              <p className="text-[15px] text-black leading-relaxed mt-3">
                Join this pool to buy fewer pieces at the factory tier price. Everyone pays a {p.deposit_pct}% deposit now. When the pool fills, Octopus places one order with the supplier and ships each buyer their part.
              </p>
            </div>
          </section>

          {/* Progress */}
          <section className="card p-6" aria-labelledby="prog-h">
            <div className="flex flex-wrap justify-between items-center gap-3">
              <h2 id="prog-h" className="text-[20px] font-bold">Pool progress</h2>
              {p.status === 'open' ? <span className={`rounded-full px-2.5 py-1 text-[12px] font-semibold ${tone.cls}`}>{tone.key === 'hot' ? 'Almost full' : tone.key === 'warm' ? 'On track to fill' : 'Needs more buyers'}</span> : <StatusBadge status={p.status} />}
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 mt-3">
              <div className="flex items-baseline gap-4 flex-wrap">
                <span><span className="font-display font-extrabold text-[34px]">{fmt(p.filled_qty)}</span> <span className="text-muted">/ {fmt(p.target_qty)} {p.product.unit}</span></span>
                {p.week_qty > 0 && <span className="font-semibold text-ok">+{fmt(p.week_qty)} {p.product.unit} this week</span>}
              </div>
              <span className="text-[14px] text-black">{p.buyers} {p.buyers === 1 ? 'buyer' : 'buyers'} joined{need > 0 ? ` · needs ${fmt(need)} ${p.product.unit} more` : ' · target reached'}</span>
            </div>
            <div className="relative mt-4">
              <div className="h-3 rounded-full bg-fill overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={p.target_qty} aria-valuenow={p.filled_qty} aria-label={`${fmt(p.filled_qty)} of ${fmt(p.target_qty)} ${p.product.unit} pledged`}>
                <div className="h-full rounded-full bg-[linear-gradient(90deg,var(--coral),var(--coral-text))]" style={{ width: `${pct(p.filled_qty, p.target_qty)}%` }} />
              </div>
              {markers.map((t) => <span key={t.min_qty} aria-hidden className="absolute top-0 h-3 w-0.5 bg-needs" style={{ left: `${(t.min_qty / p.target_qty) * 100}%` }} />)}
            </div>
            <div className="relative h-5 mt-2 text-[12px]">
              <span className="absolute left-0 text-muted">0</span>
              {markers.map((t) => {
                const tierNo = p.tiers.indexOf(t) + 1;
                return <span key={t.min_qty} className="absolute -translate-x-1/2 font-semibold text-needs whitespace-nowrap" style={{ left: `${(t.min_qty / p.target_qty) * 100}%` }}>{fmt(t.min_qty)} · tier {tierNo} unlocks here</span>;
              })}
              <span className="absolute right-0 text-muted">Target {fmt(p.target_qty)}</span>
            </div>
            {p.tiers.length > 0 && (
              <ul className="grid gap-3 sm:grid-cols-3 mt-5">
                {p.tiers.slice(0, 3).map((t, i) => (
                  <li key={t.min_qty} className={`rounded-[12px] border-2 px-4 py-3 ${i === targetTier ? 'border-coral-text bg-tint/30' : 'border-line bg-pearl'}`}>
                    <div className="mono text-[11px] uppercase tracking-wide text-muted">At {fmt(t.min_qty)} {p.product.unit}</div>
                    <div className="font-display font-bold text-[20px]">{money(t.unit_price_minor, p.currency)} / {u}</div>
                    <div className="text-[12px] text-muted">tier {i + 1}{i === currentTier ? ' · current' : ''}{i === targetTier ? ' · if pool fills' : i > targetTier ? ' · next pool' : ''}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Buyers */}
          <section className="card overflow-hidden" aria-labelledby="buyers-h">
            <div className="flex flex-wrap justify-between items-center gap-2 px-6 pt-6 pb-3">
              <h2 id="buyers-h" className="text-[20px] font-bold">Buyers in this pool</h2>
              <p className="text-[13px] text-muted">Other buyers see only country and quantity — never your company or Customer ID.</p>
            </div>
            <Suspense fallback={<BuyersTable pool={p} />}>
              <BuyersWithMe pool={p} />
            </Suspense>
          </section>

          {/* How it works */}
          <section className="card p-6" aria-labelledby="how-h">
            <h2 id="how-h" className="text-[20px] font-bold">How a MOQ pool works</h2>
            <ol className="list-decimal pl-5 space-y-3 mt-4 text-[15px] leading-relaxed text-black">
              <li><b className="text-ink">Pledge your quantity</b> and pay a {p.deposit_pct}% deposit from your wallet or by bank transfer. Your deposit is held in escrow by Octopus.</li>
              <li><b className="text-ink">Wait for the pool to fill.</b> Share the pool link with partners if you want. New buyers&apos; pledges push the price down for everyone.</li>
              <li><b className="text-ink">If the pool fills before the deadline:</b> every buyer gets a proforma invoice for the balance ({100 - p.deposit_pct}%) at the pool price. Pay within {rules.balanceHours} hours.</li>
              <li><b className="text-ink">Octopus places one order</b> with the supplier. QC inspection is shared. Each buyer gets a separate shipment to their address with its own tracking.</li>
              <li><b className="text-ink">If the pool does not fill:</b> all deposits are refunded to each buyer&apos;s wallet. No one is charged.</li>
            </ol>
            <ul className="flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-muted mt-5 border-t border-line pt-3">
              <li>· Minimum pledge {fmt(p.min_pledge)} {p.product.unit}</li>
              <li>· Deposit non-refundable if you back out after the pool fills</li>
              <li>· Governed by our <Link href="/pools/terms" className="text-ink font-semibold underline">Group Buy Terms</Link>{terms && ` (${terms.version})`}</li>
            </ul>
          </section>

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

        {/* Right column */}
        <aside className="space-y-5 min-w-0 lg:sticky lg:top-6">
          <section className="card p-6 border-2 border-coral-text" aria-labelledby="join-h">
            <h2 id="join-h" className="text-[20px] font-bold">Join this pool</h2>
            <div className="rounded-[10px] bg-tint/50 px-4 py-3 text-[13px] mt-4">
              <b>Current pool price</b> at {fmt(p.filled_qty)} {p.product.unit}: <span className="mono font-semibold">{money(p.pool_price_minor, p.currency)} / {u}</span>.
              {p.target_price_minor != null && p.target_price_minor !== p.pool_price_minor && <> Reaches <span className="mono font-semibold">{money(p.target_price_minor, p.currency)}</span> if the pool fills.</>}
            </div>
            <div className="mt-4">
              <Suspense fallback={<div className="h-[420px] rounded-[10px] bg-pearl animate-pulse" aria-label="Loading join form" />}>
                <JoinPanel pool={p} rules={rules} termsId={terms?.id ?? p.terms_version_id} />
              </Suspense>
            </div>
          </section>

          <section className="card p-5" aria-labelledby="starter-h">
            <h2 id="starter-h" className="font-bold">Pool starter</h2>
            {p.starter ? (
              <div className="flex items-center gap-3 mt-3">
                <span className="w-10 h-10 rounded-full bg-ink text-white mono text-[12px] font-semibold flex items-center justify-center" aria-hidden>{p.starter.country ?? '—'}</span>
                <div>
                  <div className="font-semibold">Buyer</div>
                  <div className="text-[12px] text-muted">{p.starter.country ? (COUNTRY_NAMES[p.starter.country] ?? p.starter.country) : 'Country not shared'}</div>
                </div>
              </div>
            ) : <p className="text-[13px] text-muted mt-2">Opened by a verified Octopus buyer.</p>}
            <p className="text-[13px] text-muted mt-3">Started this pool on {fmtDate(p.created_at)}. Pool starters do not get a special rate; they just open the pool for others to join.</p>
            <div className="mt-3"><CopyLinkButton url={`${SITE_URL}/pool/${p.code}`} /></div>
          </section>

          <section className="card p-5" aria-labelledby="safe-h">
            <h2 id="safe-h" className="font-bold">Safeguards</h2>
            <ul className="list-disc pl-5 space-y-1.5 text-[13px] text-black mt-3">
              <li>Deposits held by Octopus in escrow, not sent to the supplier.</li>
              <li>Shared QC inspection before shipment, report shared with every buyer.</li>
              <li>Separate claim window and refund route for each buyer.</li>
              <li>Pool capped at {p.max_buyers} buyers to keep logistics simple.</li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}

/** "Buyer · [country] · [quantity]" — never another buyer's Customer ID; the viewer's own Customer ID only on their own
 *  pledge (`is_mine` from pool_public_view, read with the viewer's session). */
function BuyersTable({ pool: p, rows: given, company }: { pool: PoolDetail; rows?: PoolParticipant[]; company?: string }) {
  const rows = [...(given ?? p.participants)].sort((a, b) => Number(b.is_mine) - Number(a.is_mine) || b.joined_at.localeCompare(a.joined_at));
  if (!rows.length) return <p className="px-6 pb-6 text-sm text-muted">No buyers yet — be the first to pledge.</p>;
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable table">
      <table className="w-full border-collapse">
        <thead><tr>{['Buyer', 'Country', 'Pledged'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${i}-${r.joined_at}`} className={r.is_mine ? 'bg-tint/30' : undefined}>
              <td className="td font-semibold">{r.is_mine ? <>You{company ? ` · ${company}` : ''}{r.buyer_code && <span className="mono font-normal text-muted"> · {r.buyer_code}</span>}</> : 'Buyer'}</td>
              <td className="td">{r.country ? (COUNTRY_NAMES[r.country] ?? r.country) : '—'}</td>
              <td className="td mono">{fmt(r.qty)} {p.product.unit}</td>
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
  // per-user read: pool_public_view marks the viewer's own pledges (is_mine) and only then includes their Customer ID
  const sb = await createClient();
  const { data, error } = await sb.from('pool_public_view').select('country, qty, status, joined_at, is_mine, buyer_code').eq('pool_id', pool.id).order('joined_at');
  if (error || !data) return <BuyersTable pool={pool} />;
  return <BuyersTable pool={pool} rows={data.map(toParticipant)} company={s.org.name} />;
}

type MyPledge = {
  id: string; qty: number; status: string; deposit_minor: number; balance_minor: number | null; currency: string; pay_source: string;
  order_id: string | null; order_code: string | null; order_total_minor: number | null; order_paid_minor: number | null; balance_due_at: string | null; pool_status: string;
};

async function JoinPanel({ pool: p, rules, termsId }: { pool: PoolDetail; rules: PoolSettings; termsId: string | null }) {
  const s = await getSession();
  const next = `/pool/${p.code}`;
  if (!s) {
    return (
      <div className="space-y-3 text-[14px]">
        <p className="text-black">Sign in to pledge. Minimum pledge {fmt(p.min_pledge)} {p.product.unit}, {p.deposit_pct}% deposit held in escrow.</p>
        <Link href={`/login?next=${encodeURIComponent(next)}`} className="btn btn-primary w-full">Sign in to join</Link>
        <Link href={`/signup?next=${encodeURIComponent(next)}`} className="btn btn-ghost w-full">Create a buyer account</Link>
      </div>
    );
  }
  if (!s.org) {
    return s.isStaff
      ? <Notice tone="blue">You are signed in as staff. Manage pools in <Link href="/admin/pools" className="underline font-semibold">Admin › Group buying</Link>.</Notice>
      : <Notice tone="amber">Complete your company profile to join. <Link href={`/onboarding?next=${encodeURIComponent(next)}`} className="underline font-semibold">Finish onboarding</Link></Notice>;
  }
  const sb = await createClient();
  const [{ data: mine }, { data: addr }, settings, balance, ctx, cardEnabled] = await Promise.all([
    sb.from('pool_pledge_mine_view').select('id, qty, status, deposit_minor, balance_minor, currency, pay_source, order_id, order_code, order_total_minor, order_paid_minor, balance_due_at, pool_status')
      .eq('pool_id', p.id).eq('org_id', s.org.id).in('status', ACTIVE).order('joined_at', { ascending: false }).limit(1).maybeSingle(),
    sb.from('addresses').select('id, label, line1, city, country').eq('org_id', s.org.id).order('is_default', { ascending: false }).order('created_at'),
    getSettings(),
    getWalletFunds(p.currency),
    getCurrencyContext(),
    isPoolCardEnabled(sb),
  ]);
  if (mine) return <MyPledgeCard pledge={mine as MyPledge} pool={p} />;
  if (p.status !== 'open') return <p className="text-[14px] text-muted">This pool is {humanize(p.status).toLowerCase()} and no longer takes pledges. <Link href="/pools" className="text-coral-text font-semibold">See open pools</Link>.</p>;
  if (!rules.enabled) return <Notice tone="amber">Group buying is paused right now. Please check back later.</Notice>;
  if (ctx.currency !== p.currency) return <Notice tone="amber">This pool is priced in {p.currency}, but Octopus now bills in {ctx.currency}, so it cannot take new pledges. Start a new pool on the <Link href={`/p/${p.product.slug}`} className="underline font-semibold">product page</Link>.</Notice>;
  if (p.buyers >= p.max_buyers) return <Notice tone="amber">This pool has reached its {p.max_buyers}-buyer limit.</Notice>;
  return (
    <JoinPoolForm
      pool={{ id: p.id, code: p.code, currency: p.currency, min_pledge: p.min_pledge, filled_qty: p.filled_qty, target_qty: p.target_qty, deposit_pct: p.deposit_pct, tiers: p.tiers, unit: p.product.unit, unitOne: unitOne(p.product.unit) }}
      addresses={(addr ?? []) as AddressOpt[]} walletEnabled={settings.wallet_enabled} cardEnabled={cardEnabled} walletBalance={balance.available} walletCredit={balance.credit} termsId={termsId} company={s.org.name}
    />
  );
}

function MyPledgeCard({ pledge: m, pool: p }: { pledge: MyPledge; pool: PoolDetail }) {
  const unpaid = m.order_total_minor != null && m.order_paid_minor != null ? Math.max(0, Number(m.order_total_minor) - Number(m.order_paid_minor)) : null;
  const est = priceAt(p.tiers, Math.max(p.target_qty, p.filled_qty));
  return (
    <div className="space-y-3 text-[14px]">
      <div className="flex justify-between items-center gap-2">
        <span className="font-semibold">Your pledge</span>
        <StatusBadge status={m.status} label={m.status === 'pending' ? 'Deposit pending' : m.status === 'paid' ? 'Deposit paid' : undefined} />
      </div>
      <dl className="space-y-1.5">
        <div className="flex justify-between"><dt className="text-muted">Quantity</dt><dd className="mono font-semibold">{fmt(m.qty)} {p.product.unit}</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Deposit ({m.pay_source === 'wallet' ? 'wallet' : 'card / bank'})</dt><dd className="mono font-semibold">{money(m.deposit_minor, m.currency)}</dd></div>
        {m.order_id && unpaid != null ? (
          <div className="flex justify-between"><dt className="text-muted">Balance due</dt><dd className="mono font-semibold">{money(unpaid, m.currency)}</dd></div>
        ) : est != null && (
          <div className="flex justify-between"><dt className="text-muted">Balance when pool fills (est.)</dt><dd className="mono font-semibold">{money(Math.max(0, est * m.qty - m.deposit_minor), m.currency)}</dd></div>
        )}
      </dl>
      {m.status === 'pending' && <Notice tone="amber">Pay the {money(m.deposit_minor, m.currency)} deposit by bank transfer — your pledge lapses if it is unpaid when the pool fills.</Notice>}
      {m.order_id && unpaid != null && unpaid > 0 && (
        <div className="rounded-[10px] bg-warn-bg text-warn px-4 py-3">
          <div className="font-semibold">The pool filled — pay your balance{m.balance_due_at && <> within <Countdown to={m.balance_due_at} withMinutes /></>}.</div>
          <div className="text-[12px] mt-1">If the balance is unpaid by the deadline, the deposit is forfeited (Group Buy Terms §6).</div>
          <Link href={`/account/orders/${m.order_id}`} className="btn btn-primary btn-sm mt-3">Pay balance{m.order_code && ` · ${m.order_code}`}</Link>
        </div>
      )}
      {m.order_id && unpaid === 0 && <Notice tone="green">Balance paid — order <Link href={`/account/orders/${m.order_id}`} className="underline font-semibold">{m.order_code}</Link> is confirmed.</Notice>}
      {p.status === 'open' && ['pending', 'paid'].includes(m.status) && (
        <div className="flex flex-wrap justify-between items-center gap-2 border-t border-line pt-3">
          <span className="text-[12px] text-muted">You can back out until the pool fills.</span>
          <WithdrawButton pledgeId={m.id} code={p.code} />
        </div>
      )}
      <Link href="/account/pools" className="text-[13px] text-coral-text font-semibold">All my group buys →</Link>
    </div>
  );
}

function PoolSkeleton() {
  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-6" aria-busy="true" aria-label="Loading pool">
      <div className="h-4 w-72 bg-line rounded" />
      <div className="grid gap-6 lg:grid-cols-[1fr_380px] mt-5">
        <div className="space-y-6"><div className="card h-[240px]" /><div className="card h-[300px]" /><div className="card h-[320px]" /></div>
        <div className="card h-[640px]" />
      </div>
    </div>
  );
}

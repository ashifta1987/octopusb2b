import { Suspense } from 'react';
import Link from 'next/link';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { odsControlClass } from '@octopus/ui/form-utils';
import { buttonClass } from '@octopus/ui/styles';
import { createClient } from '@/lib/supabase/server';
import { getSiteContent } from '@/lib/content';
import { asCurrency, CURRENCIES, CURRENCY_PREFIX, fmtDate, money, type Currency } from '@/lib/format';
import { factoryLabel } from '@/lib/factory-label';
import { getAmountsDue } from '@/lib/core/amounts-due';
import { getSettings, latestTermsId, quoteFactoryMap } from '@/components/account/data';
import { balOf, getOrgLedger, ledgerGroups, parseRange } from '@/components/account/ledger-data';
import { ApproveQuoteButton } from '@/components/account/approve-quote';
import { approveQuote } from '@/app/account/rfqs/actions';
import { requireAccount } from '../_lib/loaders';
import { PageHead, PageWrap } from '../_services/ui';
import { OdsLedgerTable } from './_components/ledger-table';
import { CustomerEmergencyStopBanner } from '@/components/wallet/emergency-stop-banner';

export const metadata = { title: 'Ledger and statements' };

function perCurrency<T>(rows: T[], cur: (r: T) => string | null | undefined, amt: (r: T) => number) {
  const out: Partial<Record<Currency, number>> = {};
  rows.forEach((r) => {
    const c = asCurrency(cur(r));
    out[c] = (out[c] ?? 0) + amt(r);
  });
  return out;
}

function MultiMoney({ values, fallback }: { values: Partial<Record<Currency, number>>; fallback: Currency }) {
  const list = CURRENCIES.filter((c) => values[c] != null && values[c] !== 0);
  if (!list.length) return <>{money(0, fallback)}</>;
  return (
    <>
      {list.map((c) => (
        <div key={c} className={list.length > 1 ? 'text-ods-h2' : undefined}>
          {money(values[c]!, c)}
        </div>
      ))}
    </>
  );
}

async function LedgerContent({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; account?: string; currency?: string }> }) {
  const s = await requireAccount('/account/ledger');
  const range = parseRange(await searchParams);
  const sb = await createClient();

  const [ledger, full, due, content, { data: payments }, { data: quote }, settings, terms, { data: platform }] = await Promise.all([
    getOrgLedger(s.org!.id, range),
    range.account === 'all' ? Promise.resolve(null) : getOrgLedger(s.org!.id, { ...range, account: 'all' }),
    getAmountsDue(s.org!.id),
    getSiteContent(),
    sb.from('payments').select('amount_cents, currency, confirmed_at, status').eq('org_id', s.org!.id).eq('status', 'confirmed'),
    sb
      .from('quotes')
      .select('id, code, unit_price_cents, quantity, incoterm, lead_time_days, shipping_cents, currency, valid_until, rfqs!inner(code, title, unit, org_id)')
      .in('status', ['sent', 'viewed'])
      .eq('rfqs.org_id', s.org!.id)
      .gt('valid_until', new Date().toISOString())
      .order('unit_price_cents')
      .limit(1)
      .maybeSingle(),
    getSettings(),
    latestTermsId(),
    sb.rpc('current_platform_currency'),
  ]);

  const platformCur = asCurrency(platform as string | null);
  const curFilter = (c: string | null | undefined) => range.currency === 'all' || asCurrency(c) === range.currency;
  const fromTs = range.from ? new Date(range.from) : null;
  const toTs = range.to ? new Date(range.to + 'T23:59:59Z') : null;
  const periodPayments = (payments ?? []).filter((p) => {
    const t = new Date(p.confirmed_at as string);
    return (!fromTs || t >= fromTs) && (!toTs || t <= toTs) && curFilter(p.currency as string);
  });
  const paidPeriod = perCurrency(periodPayments, (p) => p.currency as string, (p) => Number(p.amount_cents));
  const all = full ?? ledger;
  const balanceDue = Object.fromEntries(all.currencies.map((c) => [c, balOf(all.closing, c).receivable])) as Partial<Record<Currency, number>>;
  const walletBal = Object.fromEntries(all.currencies.map((c) => [c, balOf(all.closing, c).wallet])) as Partial<Record<Currency, number>>;
  const dueNowSum = Object.fromEntries(Object.entries(due.byCurrency).filter(([c]) => curFilter(c))) as Partial<Record<Currency, number>>;
  const anyDue = Object.values(dueNowSum).some((v) => !!v);
  const qFactory = quote ? (await quoteFactoryMap([quote.id as string])).get(quote.id as string) : undefined;
  const qRfq = quote?.rfqs as unknown as { code: string; title: string; unit: string } | undefined;
  const qTotal = quote ? Number(quote.unit_price_cents) * Number(quote.quantity) + Number(quote.shipping_cents) : 0;
  const qCur = asCurrency(quote?.currency as string | undefined);
  const hasRows = ledger.rows.length > 0;
  const qs = new URLSearchParams(
    Object.entries({
      from: range.from,
      to: range.to,
      account: range.account === 'all' ? undefined : range.account,
      currency: range.currency === 'all' ? undefined : range.currency,
    }).filter(([, v]) => v) as [string, string][],
  ).toString();
  const sections = ledger.currencies.length ? ledger.currencies : [range.currency === 'all' ? platformCur : range.currency];

  return (
    <PageWrap testId="ledger-page">
      <PageHead
        title={
          <>
            Ledger and statements{' '}
            <span className="block text-ods-body font-semibold text-ods-slate ods-tablet:inline" data-testid="ledger-period">
              · {fmtDate(range.from)} – {fmtDate(range.to)}
            </span>
          </>
        }
        description={
          <>
            Your account with {content.company?.legal_name ?? 'Octopus B2B'}: every charge, payment and credit, with a running balance per currency. Invoices and receipts are on{' '}
            <Link href="/account/invoices" className="font-semibold text-ods-blue underline underline-offset-4">
              Invoices and receipts
            </Link>
            .
          </>
        }
      />
      <CustomerEmergencyStopBanner theme="ods" />

      <Card>
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter ledger">
          <div>
            <label htmlFor="from" className="mb-1 block text-ods-label font-semibold text-ods-navy">
              From
            </label>
            <input id="from" name="from" type="date" className={odsControlClass('h-ods-control')} defaultValue={range.from} />
          </div>
          <div>
            <label htmlFor="to" className="mb-1 block text-ods-label font-semibold text-ods-navy">
              To
            </label>
            <input id="to" name="to" type="date" className={odsControlClass('h-ods-control')} defaultValue={range.to} />
          </div>
          <div>
            <label htmlFor="account" className="mb-1 block text-ods-label font-semibold text-ods-navy">
              Account
            </label>
            <select id="account" name="account" className={odsControlClass('h-ods-control')} defaultValue={range.account}>
              <option value="all">All accounts</option>
              <option value="receivable">Orders</option>
              <option value="wallet">Wallet</option>
              <option value="hold">Customer funds on hold</option>
            </select>
          </div>
          <div>
            <label htmlFor="currency" className="mb-1 block text-ods-label font-semibold text-ods-navy">
              Currency
            </label>
            <select id="currency" name="currency" className={odsControlClass('h-ods-control')} defaultValue={range.currency}>
              <option value="all">All currencies</option>
              {(ledger.available.length ? ledger.available : [platformCur]).map((c) => (
                <option key={c} value={c}>
                  {c} ({CURRENCY_PREFIX[c]})
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" variant="primary">
            Apply
          </Button>
          {hasRows ? (
            <>
              <a className={buttonClass('secondary')} href={`/account/ledger/statement/print${qs ? `?${qs}` : ''}`} target="_blank" rel="noopener noreferrer" data-testid="export-pdf">
                Statement PDF
              </a>
              <a className={buttonClass('secondary')} href={`/account/ledger/statement${qs ? `?${qs}` : ''}`} data-testid="export-csv">
                Download CSV
              </a>
            </>
          ) : (
            <>
              <Button variant="secondary" disabled disabledReason="No entries in this period" data-testid="export-pdf">
                Statement PDF
              </Button>
              <Button variant="secondary" disabled data-testid="export-csv">
                Download CSV
              </Button>
            </>
          )}
        </form>
      </Card>

      <div className="grid grid-cols-1 gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4">
        <Card data-testid="balance-due">
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Balance due</p>
          <div className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy tabular-nums">
            <MultiMoney values={balanceDue} fallback={platformCur} />
          </div>
          <p className="m-0 mt-0.5 text-ods-small text-ods-slate">Invoiced and not yet paid</p>
        </Card>
        <Card data-testid="due-now">
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Due now</p>
          <div className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy tabular-nums">
            <MultiMoney values={dueNowSum} fallback={platformCur} />
          </div>
          <p className={`m-0 mt-0.5 text-ods-small ${anyDue ? 'font-semibold text-ods-warning' : 'text-ods-slate'}`}>
            Deposits, balances and proformas awaiting payment
          </p>
        </Card>
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Wallet balance</p>
          <div className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy tabular-nums">
            <MultiMoney values={walletBal} fallback={platformCur} />
          </div>
          <p className="m-0 mt-0.5 text-ods-small">
            <Link href="/account/wallet" className="inline-flex min-h-11 items-center font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
              Open wallet
            </Link>
          </p>
        </Card>
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">{range.from || range.to ? 'Paid this period' : 'Paid to date'}</p>
          <div className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy tabular-nums">
            <MultiMoney values={paidPeriod} fallback={platformCur} />
          </div>
          <p className="m-0 mt-0.5 text-ods-small text-ods-slate">{periodPayments.length} order payments · wallet top-ups are in the ledger below</p>
        </Card>
      </div>

      {quote && qRfq ? (
        <Card
          title="Quotation waiting for your approval"
          headingLevel={2}
          actions={<StatusPill tone="warning">Awaiting your approval</StatusPill>}
        >
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-ods-control border border-ods-line p-4">
            <div>
              <div className="text-ods-small text-ods-slate">
                {quote.code} · from {qRfq.code} · valid until {fmtDate(quote.valid_until as string)}
                {qFactory ? ` · ${factoryLabel(qFactory)}` : ''}
              </div>
              <div className="mt-1 font-semibold text-ods-navy">
                {Number(quote.quantity).toLocaleString('en-US')} {qRfq.unit} · {qRfq.title}
              </div>
              <div className="text-ods-small text-ods-slate">
                {money(Number(quote.unit_price_cents), qCur)} per unit · {quote.incoterm}
                {quote.lead_time_days ? ` · ${quote.lead_time_days} days lead time` : ''}
              </div>
            </div>
            <div className="text-end">
              <div className="text-ods-small text-ods-slate">Total</div>
              <div className="text-ods-h2 font-bold text-ods-navy tabular-nums">{money(qTotal, qCur)}</div>
              <div className="text-ods-small text-ods-slate">
                {settings.deposit_pct}% deposit {money(Math.round((qTotal * settings.deposit_pct) / 100), qCur)}
              </div>
            </div>
            <div className="flex w-full flex-wrap gap-2 ods-tablet:w-auto">
              <Link href="/account/requests" className={buttonClass('secondary')}>
                View quotations
              </Link>
              <ApproveQuoteButton
                quoteId={quote.id as string}
                quoteCode={quote.code as string}
                totalCents={qTotal}
                currency={qCur}
                depositPct={settings.deposit_pct}
                termsVersion={terms?.version}
                action={approveQuote}
                label="Approve quote and create proforma invoice"
                className={buttonClass('primary')}
              />
            </div>
          </div>
        </Card>
      ) : null}

      {sections.map((cur) => (
        <Card
          key={cur}
          title={`Account ledger · ${cur} (${CURRENCY_PREFIX[cur]})`}
          headingLevel={2}
          description="Each account has its own opening, running and closing balance."
          bodyClassName="p-0"
        >
          {ledgerGroups(ledger, cur).length === 0 ? (
            <EmptyState
              title={`No ${cur} ledger entries for this period`}
              description="Entries appear when an invoice is issued, a payment or transfer is confirmed, or money is held for work."
            />
          ) : (
            <OdsLedgerTable groups={ledgerGroups(ledger, cur)} cur={cur} from={range.from} totals={ledger.totals[cur] ?? { debit: 0, credit: 0 }} />
          )}
        </Card>
      ))}
    </PageWrap>
  );
}

/** ODS `/account/ledger` — full double-entry statement and ledger inside the ODS My account frame. */
export default function OdsLedgerPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; account?: string; currency?: string }> }) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-72" label="Loading ledger" />
          <Skeleton silent className="h-[480px] rounded-ods-card" />
        </PageWrap>
      }
    >
      <LedgerContent searchParams={searchParams} />
    </Suspense>
  );
}

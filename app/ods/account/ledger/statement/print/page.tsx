import { Suspense } from 'react';
import { Logo } from '@octopus/ui/logo';
import { Skeleton } from '@octopus/ui/components/states';
import { getSiteContent } from '@/lib/content';
import { CURRENCY_PREFIX, fmtDate, money } from '@/lib/format';
import { CLOSING_LABEL, getOrgLedger, ledgerGroups, parseRange } from '@/components/account/ledger-data';
import { PrintButton } from '@/components/account/print-button';
import { requireAccount } from '../../../_lib/loaders';
import { PageWrap } from '../../../_services/ui';
import { OdsLedgerTable } from '../../_components/ledger-table';

export const metadata = { title: 'Account statement' };

async function StatementContent({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; account?: string; currency?: string; print?: string }> }) {
  const s = await requireAccount('/account/ledger/statement/print');
  const sp = await searchParams;
  const range = parseRange(sp);
  const [ledger, content] = await Promise.all([getOrgLedger(s.org!.id, range), getSiteContent()]);
  const { currencies, totals } = ledger;
  const c = content.company;

  return (
    <PageWrap>
      <div className="statement mx-auto w-full max-w-[210mm] rounded-ods-card border border-ods-line bg-ods-surface p-8 text-ods-table text-ods-text shadow-ods-card print:border-0 print:shadow-none">
        <style>{`
          @page { size: A4; margin: 12mm; }
          @media print {
            body { background: #fff !important; }
            body header, body nav, body aside, .no-print { display: none !important; }
            body main { padding: 0 !important; }
            .statement { padding: 0 !important; max-width: none !important; }
          }
        `}</style>
        <div className="no-print mb-6 flex justify-end gap-2">
          <PrintButton autoPrint={sp.print === '1'} />
        </div>
        <div className="flex flex-wrap justify-between gap-6">
          <div>
            <Logo variant="mark" area="account" height={32} />
            <h1 className="m-0 mt-4 text-ods-h1 font-bold text-ods-navy">ACCOUNT STATEMENT</h1>
            <p className="m-0 mt-1 text-ods-small text-ods-slate">
              {fmtDate(range.from)} – {fmtDate(range.to)} · {range.currency === 'all' ? (currencies.length ? currencies.join(' + ') : 'No entries') : range.currency} · amounts in each account&apos;s own currency
            </p>
          </div>
          <div className="max-w-[300px] text-ods-small leading-relaxed text-ods-slate">
            <div className="font-semibold text-ods-navy">{c?.legal_name}</div>
            <div>{c?.address}</div>
            <div>{[c?.phone, c?.email].filter(Boolean).join(' · ')}</div>
          </div>
        </div>
        <div className="mt-6 grid grid-cols-1 gap-4 rounded-ods-control bg-ods-canvas p-4 ods-tablet:grid-cols-2">
          <div>
            <div className="text-[11px] font-semibold tracking-wider text-ods-slate uppercase">Account holder</div>
            <div className="font-semibold text-ods-navy">{s.org!.name}</div>
            <div className="text-ods-small text-ods-slate">{[s.org!.city, s.org!.country].filter(Boolean).join(', ')}</div>
          </div>
          <div className="ods-tablet:text-end">
            <div className="text-[11px] font-semibold tracking-wider text-ods-slate uppercase">Closing balances</div>
            {currencies.map((cur) =>
              ledgerGroups(ledger, cur).map((g) => (
                <div key={cur + g.kind} className="text-ods-small">
                  {CLOSING_LABEL[g.kind]} ({cur}) <strong className="font-mono text-ods-navy">{money(g.closing, cur)}</strong>
                </div>
              )),
            )}
          </div>
        </div>
        {currencies.length === 0 ? <p className="my-6 border-y border-ods-line py-6 text-center text-ods-slate">No entries in this period.</p> : null}
        {currencies.map((cur) => (
          <section key={cur} className="mt-6">
            <h2 className="m-0 mb-2 text-ods-body font-bold text-ods-navy">
              {cur} ({CURRENCY_PREFIX[cur]}) accounts
            </h2>
            <OdsLedgerTable groups={ledgerGroups(ledger, cur)} cur={cur} from={range.from} totals={totals[cur] ?? { debit: 0, credit: 0 }} />
          </section>
        ))}
        <p className="m-0 mt-6 text-ods-small text-ods-slate">
          Orders balance = invoices issued minus payments received. On hold = money held for work in progress. Wallet balance = top-ups and refunds minus service fees and wallet payments. Balances in different currencies are never added together. Generated {fmtDate(new Date(), true)} for {s.email ?? s.org!.name}.
        </p>
      </div>
    </PageWrap>
  );
}

/** ODS `/account/ledger/statement/print` — printable account statement inside ODS. */
export default function OdsStatementPrintPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; account?: string; currency?: string; print?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-[520px] rounded-ods-card" label="Loading printable statement" />
        </PageWrap>
      }
    >
      <StatementContent searchParams={searchParams} />
    </Suspense>
  );
}

'use client';

import { useMemo, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Download } from 'lucide-react';
import { MenuButton } from '@octopus/ui/components/menu-button';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { DataTable, type DataTableColumn } from '@octopus/ui/components/data-table';
import { DateInput } from '@octopus/ui/components/date-input';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Money } from '@octopus/ui/components/money';
import { Select } from '@octopus/ui/components/input';
import { Tabs } from '@octopus/ui/components/tabs';
import { cx } from '@octopus/ui/cx';
import { currencyPrefix } from '../../_shared/accounts-core';
import { TabLink } from '../../_shared/accounts-list-screen';
import { useOfficeWorkspace } from '@/app/ods/office/_components/office-context';
import {
  REPORT_TABS,
  balanceSheet,
  cashFlow,
  currenciesIn,
  profitAndLoss,
  reportCsv,
  reportFileName,
  trialBalance,
  type LedgerFact,
  type ReportQuery,
  type ReportTab,
} from '../_lib/reports-core';

export const REPORTS_PATH = '/office/accounts/reports';

export type ReportsResult = { kind: 'ok'; facts: LedgerFact[]; truncated: boolean } | { kind: 'error'; error: string } | { kind: 'loading' } | { kind: 'forbidden' };

export type ReportsScreenProps = {
  basePath?: string;
  query: ReportQuery;
  result: ReportsResult;
  canExport?: boolean;
};

const Amount = ({ minor, currency }: { minor: number; currency: string }) => <Money amount={minor / 100} currency={currencyPrefix(currency)} />;

function Total({ label, minor, currency, strong, tone }: { label: string; minor: number; currency: string; strong?: boolean; tone?: 'good' | 'bad' }) {
  return (
    <div className={cx('flex items-baseline justify-between gap-3 border-t border-ods-line py-2', strong && 'border-ods-line-strong')}>
      <span className={cx('text-ods-small', strong ? 'font-bold text-ods-navy' : 'text-ods-slate')}>{label}</span>
      <span className={cx('font-mono', strong ? 'text-ods-body font-bold' : 'text-ods-small font-semibold', tone === 'good' ? 'text-ods-success' : tone === 'bad' ? 'text-ods-danger' : 'text-ods-navy')}>
        <Amount minor={minor} currency={currency} />
      </span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-ods-card border border-ods-line bg-ods-surface p-4">
      <h3 className="m-0 mb-2 text-ods-body font-bold text-ods-navy">{title}</h3>
      {children}
    </section>
  );
}

/**
 * ODS T9 · Back Office › Accounts › Reports. Four statements off the same ledger lines: trial balance, profit &
 * loss, balance sheet and cash movements. Nothing is stored — every figure is read from ledger_entries at request
 * time, so a report can never drift from the ledger it describes.
 */
export function ReportsScreen({ basePath = REPORTS_PATH, query, result, canExport }: ReportsScreenProps) {
  const router = useRouter();
  const ws = useOfficeWorkspace();
  const [navigating, startNav] = useTransition();
  const [from, setFrom] = useState(query.from);
  const [to, setTo] = useState(query.to);

  const facts = useMemo(() => (result.kind === 'ok' ? result.facts : []), [result]);
  const data = useMemo(
    () => ({
      trial: trialBalance(facts, query),
      pl: profitAndLoss(facts, query),
      bs: balanceSheet(facts, query),
      cash: cashFlow(facts, query),
    }),
    [facts, query],
  );
  const currencies = useMemo(() => {
    const found = currenciesIn(facts);
    return found.length ? found : ['USD'];
  }, [facts]);

  const go = (patch: Partial<ReportQuery>) => {
    const next = { ...query, ...patch };
    const sp = new URLSearchParams({ tab: next.tab, from: next.from, to: next.to, currency: next.currency });
    startNav(() => router.push(`${basePath}?${sp.toString()}`, { scroll: false }));
  };

  const download = () => {
    const csv = reportCsv(query.tab, data, query);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = reportFileName(query.tab, query);
    a.click();
    URL.revokeObjectURL(url);
  };

  if (result.kind === 'forbidden') {
    return (
      <div data-testid="reports-page" className="flex flex-col gap-4">
        <div className="rounded-ods-card border border-ods-line bg-ods-surface">
          <EmptyState headingLevel={2} title="You don’t have permission to see the accounts reports" description="This needs the Finance view permission. Ask an admin if you need it." />
        </div>
      </div>
    );
  }

  const cur = query.currency;
  const loading = result.kind === 'loading' || navigating;

  // Drill-down: the account's own lines in the Ledger, over the same dates, where each row opens its posted journal.
  const ledgerHref = (accountId: string) => `/office/accounts/ledger?account=${accountId}&from=${query.from}&to=${query.to}`;

  const trialColumns: DataTableColumn<(typeof data.trial.rows)[number]>[] = [
    {
      id: 'code',
      header: 'Account',
      primary: true,
      cell: (r) => (
        <TabLink href={ledgerHref(r.accountId)} title={r.code} onOpen={(href, title) => ws.openTab(href, { title })}>
          <span className="font-mono text-ods-small">{r.code}</span>
        </TabLink>
      ),
    },
    { id: 'name', header: 'Name', cell: (r) => r.name },
    { id: 'kind', header: 'Kind', cell: (r) => <span className="capitalize">{r.kind}</span>, hideOnPhone: true },
    { id: 'opening', header: 'Opening', numeric: true, cell: (r) => (r.opening ? <Amount minor={r.opening} currency={cur} /> : <span className="text-ods-slate">—</span>) },
    { id: 'debit', header: 'Debit', numeric: true, cell: (r) => (r.debit ? <Amount minor={r.debit} currency={cur} /> : <span className="text-ods-slate">—</span>) },
    { id: 'credit', header: 'Credit', numeric: true, cell: (r) => (r.credit ? <Amount minor={r.credit} currency={cur} /> : <span className="text-ods-slate">—</span>) },
    { id: 'closing', header: 'Closing', numeric: true, cell: (r) => <Amount minor={r.closing} currency={cur} /> },
  ];

  const lineColumns = (header: string): DataTableColumn<{ accountId: string; code: string; name: string; amount: number }>[] => [
    { id: 'code', header, primary: true, cell: (r) => <span className="font-mono text-ods-small">{r.code}</span> },
    { id: 'name', header: 'Name', cell: (r) => r.name },
    { id: 'amount', header: 'Amount', numeric: true, cell: (r) => <Amount minor={r.amount} currency={cur} /> },
  ];

  const panels: Record<ReportTab, ReactNode> = {
    trial: (
      <div className="flex flex-col gap-3 pt-3">
        <DataTable
          caption={`Trial balance, ${cur}`}
          captionHidden
          columns={trialColumns}
          rows={data.trial.rows}
          getRowId={(r) => r.accountId}
          loading={loading}
          emptyTitle="No ledger movement in this period"
        />
        {!loading && data.trial.rows.length ? (
          <Section title="Totals">
            <Total label="Period debits" minor={data.trial.totalDebit} currency={cur} />
            <Total label="Period credits" minor={data.trial.totalCredit} currency={cur} />
            <Total label={`Closing difference (should be zero at ${query.to})`} minor={data.trial.closingDifference} currency={cur} tone={data.trial.closingBalanced ? 'good' : 'bad'} />
            <div className={cx('mt-2 rounded-ods-control border px-3 py-2 text-ods-small font-medium', data.trial.balanced ? 'border-ods-success/30 bg-ods-success-tint text-ods-success' : 'border-ods-danger/30 bg-ods-danger-tint text-ods-danger')}>
              {data.trial.balanced ? 'Debits equal credits — the ledger balances for this period.' : 'Debits and credits do not match. That should be impossible; send this to whoever maintains the ledger.'}
            </div>
          </Section>
        ) : null}
      </div>
    ),
    pl: (
      <div className="flex flex-col gap-3 pt-3">
        <Section title="Revenue">
          <DataTable caption="Revenue" captionHidden columns={lineColumns('Revenue account')} rows={data.pl.revenue} getRowId={(r) => r.accountId} loading={loading} emptyTitle="No revenue in this period" />
          <Total label="Total revenue" minor={data.pl.totalRevenue} currency={cur} strong />
        </Section>
        <Section title="Expenses">
          <DataTable caption="Expenses" captionHidden columns={lineColumns('Expense account')} rows={data.pl.expense} getRowId={(r) => r.accountId} loading={loading} emptyTitle="No expenses in this period" />
          <Total label="Total expenses" minor={data.pl.totalExpense} currency={cur} strong />
        </Section>
        <Section title="Result">
          <Total label={data.pl.net >= 0 ? 'Net profit' : 'Net loss'} minor={data.pl.net} currency={cur} strong tone={data.pl.net >= 0 ? 'good' : 'bad'} />
        </Section>
      </div>
    ),
    bs: (
      <div className="flex flex-col gap-3 pt-3">
        <p className="m-0 text-ods-small text-ods-slate">Position as at {query.to}. A balance sheet is cumulative, so the start date does not apply to it.</p>
        <Section title="Assets">
          <DataTable caption="Assets" captionHidden columns={lineColumns('Asset account')} rows={data.bs.assets} getRowId={(r) => r.accountId} loading={loading} emptyTitle="No assets" />
          <Total label="Total assets" minor={data.bs.totalAssets} currency={cur} strong />
        </Section>
        <Section title="Liabilities">
          <DataTable caption="Liabilities" captionHidden columns={lineColumns('Liability account')} rows={data.bs.liabilities} getRowId={(r) => r.accountId} loading={loading} emptyTitle="No liabilities" />
          <Total label="Total liabilities" minor={data.bs.totalLiabilities} currency={cur} strong />
        </Section>
        <Section title="Equity">
          {data.bs.equity.length ? (
            <DataTable caption="Equity" captionHidden columns={lineColumns('Equity account')} rows={data.bs.equity} getRowId={(r) => r.accountId} loading={loading} emptyTitle="No equity accounts" />
          ) : null}
          <Total label="Retained earnings (revenue less expenses to date)" minor={data.bs.retainedEarnings} currency={cur} />
          <Total label="Total equity" minor={data.bs.totalEquity} currency={cur} strong />
          <p className="m-0 mt-2 text-ods-small text-ods-slate">Equity includes posted capital and opening equity plus cumulative earnings.</p>
        </Section>
        <Section title="Check">
          <Total label="Assets − (liabilities + equity)" minor={data.bs.difference} currency={cur} strong tone={data.bs.balanced ? 'good' : 'bad'} />
          <p className="m-0 mt-1 text-ods-small text-ods-slate">{data.bs.balanced ? 'The balance sheet balances.' : 'This should be zero. A difference means ledger lines exist that these account kinds do not cover.'}</p>
        </Section>
      </div>
    ),
    cash: (
      <div className="flex flex-col gap-3 pt-3">
        <Section title="Cash accounts">
          <DataTable
            caption="Cash accounts"
            captionHidden
            columns={[
              { id: 'code', header: 'Account', primary: true, cell: (r) => <span className="font-mono text-ods-small">{r.code}</span> },
              { id: 'opening', header: 'Opening', numeric: true, cell: (r) => <Amount minor={r.opening} currency={cur} /> },
              { id: 'in', header: 'In', numeric: true, cell: (r) => <Amount minor={r.in} currency={cur} /> },
              { id: 'out', header: 'Out', numeric: true, cell: (r) => <Amount minor={r.out} currency={cur} /> },
              { id: 'closing', header: 'Closing', numeric: true, cell: (r) => <Amount minor={r.closing} currency={cur} /> },
            ]}
            rows={data.cash.accounts}
            getRowId={(r) => r.accountId}
            loading={loading}
            emptyTitle="No cash accounts have moved"
          />
          <Total label="Opening balance" minor={data.cash.opening} currency={cur} />
          <Total label="In" minor={data.cash.in} currency={cur} />
          <Total label="Out" minor={data.cash.out} currency={cur} />
          <Total label="Closing balance" minor={data.cash.closing} currency={cur} strong />
        </Section>
        <Section title="By stream">
          <DataTable
            caption="Cash by stream"
            captionHidden
            columns={[
              { id: 'stream', header: 'Stream', primary: true, cell: (r) => <span className="capitalize">{r.stream.replace(/_/g, ' ')}</span> },
              { id: 'in', header: 'In', numeric: true, cell: (r) => <Amount minor={r.in} currency={cur} /> },
              { id: 'out', header: 'Out', numeric: true, cell: (r) => <Amount minor={r.out} currency={cur} /> },
              { id: 'net', header: 'Net', numeric: true, cell: (r) => <Amount minor={r.net} currency={cur} /> },
            ]}
            rows={data.cash.streams}
            getRowId={(r) => r.stream}
            loading={loading}
            emptyTitle="No cash moved in this period"
          />
        </Section>
        <Section title="Cash flow by activity">
          {data.cash.activities.map(a => <Total key={a.stream} label={a.stream} minor={a.net} currency={cur} />)}
          <Total label="Net change in cash" minor={data.cash.closing-data.cash.opening} currency={cur} strong />
          <p className="text-ods-small text-ods-slate">Transfers are excluded. Review unclassified journals in Finance controls before finalising.</p>
        </Section>
      </div>
    ),
  };

  return (
    <div data-testid="reports-page" className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <Breadcrumbs items={[{ label: 'Accounts', href: '/admin/finance' }, { label: 'Reports' }]} />
          <h1 className="mt-1 text-ods-h1 font-bold text-ods-navy">Reports</h1>
          <p className="m-0 text-ods-small text-ods-slate">Read live from the ledger every time — nothing here is stored or cached.</p>
        </div>
        {canExport ? (
          <MenuButton
            label={
              <span className="inline-flex items-center gap-1.5">
                <Download aria-hidden className="size-4" /> Export
              </span>
            }
            triggerAriaLabel="Export this statement"
            align="end"
            triggerClassName="inline-flex h-ods-control items-center gap-1 rounded-ods-control border border-ods-line-strong bg-ods-surface px-3 text-ods-body font-semibold text-ods-navy hover:border-ods-navy disabled:opacity-50"
            items={[
              {
                id: 'xlsx',
                label: 'Excel (.xlsx)',
                href: `${basePath}/export?tab=${query.tab}&from=${query.from}&to=${query.to}&currency=${query.currency}`,
                description: 'Formatted, with the period and currency on the sheet',
              },
              { id: 'csv', label: 'CSV', onSelect: download, description: 'Plain text, same figures' },
            ]}
          />
        ) : null}
      </header>

      <div className="flex flex-wrap items-end gap-3">
        <Field label="From" className="w-40">
          <DateInput value={from} max={to} onChange={(e) => setFrom(e.target.value)} onBlur={() => from !== query.from && go({ from })} />
        </Field>
        <Field label="To" className="w-40">
          <DateInput value={to} min={from} onChange={(e) => setTo(e.target.value)} onBlur={() => to !== query.to && go({ to })} />
        </Field>
        <Field label="Currency" className="w-32">
          <Select value={cur} onChange={(e) => go({ currency: e.target.value })}>
            {currencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {result.kind === 'error' ? (
        <div className="rounded-ods-control border border-ods-danger/30 bg-ods-danger-tint px-3 py-2 text-ods-small font-medium text-ods-danger">{result.error}</div>
      ) : null}
      {result.kind === 'ok' && result.truncated ? (
        <div className="rounded-ods-control border border-ods-warning/30 bg-ods-warning-tint px-3 py-2 text-ods-small font-medium text-ods-warning">
          This ledger has more lines than one report can add up safely, so these figures cover only the earliest 50,000. Narrow the dates, or ask for the totals to be moved into the database.
        </div>
      ) : null}

      <Tabs
        data-testid="reports-tabs"
        label="Statement"
        value={query.tab}
        onChange={(t) => go({ tab: t as ReportTab })}
        items={REPORT_TABS.map(([t, label]) => ({ id: t, label, testId: `reports-tab-${t}`, panel: () => (t === query.tab ? panels[t] : null) }))}
      />
    </div>
  );
}

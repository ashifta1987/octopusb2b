'use client';

import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { DataTable, type DataTableColumn } from '@octopus/ui/components/data-table';
import { EmptyState } from '@octopus/ui/components/states';
import { Money } from '@octopus/ui/components/money';
import { useOfficeWorkspace } from '@/app/ods/office/_components/office-context';
import { currencyPrefix } from '../../_shared/accounts-core';
import { TabLink } from '../../_shared/accounts-list-screen';

export const CHART_PATH = '/office/accounts/chart';

export type ChartRow = { id: string; code: string; name: string; kind: string; currency: string; scoped: boolean; balance: number; lines: number };
export type ChartResult = { kind: 'ok'; rows: ChartRow[]; asAt: string } | { kind: 'error'; error: string } | { kind: 'loading' } | { kind: 'forbidden' };

const KIND_ORDER = ['asset', 'liability', 'equity', 'revenue', 'expense'];

/**
 * ODS T9 · Accounts › Chart of accounts. Read-only on purpose: adding a ledger account changes what every posting
 * rule can target, and nothing may write to ledger_accounts from a session — it has no RPC. A new account is a
 * migration, reviewed like any other.
 */
export function ChartScreen({ result }: { result: ChartResult }) {
  const ws = useOfficeWorkspace();
  const rows = result.kind === 'ok' ? result.rows : [];

  const columns: DataTableColumn<ChartRow>[] = [
    {
      id: 'code',
      header: 'Code',
      primary: true,
      cell: (r) => (
        <TabLink href={`/office/accounts/ledger?account=${r.id}`} title={r.code} onOpen={(href, title) => ws.openTab(href, { title })}>
          <span className="font-mono text-ods-small">{r.code}</span>
        </TabLink>
      ),
    },
    { id: 'name', header: 'Name', cell: (r) => r.name },
    { id: 'kind', header: 'Kind', cell: (r) => <span className="capitalize">{r.kind}</span> },
    { id: 'currency', header: 'Currency', cell: (r) => <span className="font-mono text-ods-small">{r.currency}</span> },
    { id: 'scope', header: 'Scope', cell: (r) => (r.scoped ? <span className="text-ods-small text-ods-slate">Per customer</span> : <span className="text-ods-small text-ods-slate">Company-wide</span>), hideOnPhone: true },
    { id: 'lines', header: 'Lines', numeric: true, cell: (r) => (r.lines ? r.lines.toLocaleString('en-US') : <span className="text-ods-slate">—</span>) },
    { id: 'balance', header: 'Balance', numeric: true, cell: (r) => <Money amount={r.balance / 100} currency={currencyPrefix(r.currency)} /> },
  ];

  if (result.kind === 'forbidden') {
    return (
      <div data-testid="chart-page" className="rounded-ods-card border border-ods-line bg-ods-surface">
        <EmptyState headingLevel={2} title="You don’t have permission to see the chart of accounts" description="This needs the Finance view permission." />
      </div>
    );
  }

  return (
    <div data-testid="chart-page" className="flex min-w-0 flex-col gap-4">
      <header>
        <Breadcrumbs items={[{ label: 'Accounts', href: '/admin/finance' }, { label: 'Chart of accounts' }]} />
        <h1 className="mt-1 text-ods-h1 font-bold text-ods-navy">Chart of accounts</h1>
        <p className="m-0 text-ods-small text-ods-slate">
          Every account the ledger can post to{result.kind === 'ok' ? `, with its balance as at ${result.asAt}` : ''}. Balances are signed on each account’s normal side.
        </p>
      </header>

      {result.kind === 'error' ? <div className="rounded-ods-control border border-ods-danger/30 bg-ods-danger-tint px-3 py-2 text-ods-small font-medium text-ods-danger">{result.error}</div> : null}

      {KIND_ORDER.filter((k) => rows.some((r) => r.kind === k)).map((k) => (
        <section key={k} className="rounded-ods-card border border-ods-line bg-ods-surface p-4">
          <h2 className="m-0 mb-2 text-ods-body font-bold capitalize text-ods-navy">{k === 'asset' ? 'Assets' : k === 'liability' ? 'Liabilities' : k === 'equity' ? 'Equity' : k === 'revenue' ? 'Revenue' : 'Expenses'}</h2>
          <DataTable caption={k} captionHidden columns={columns} rows={rows.filter((r) => r.kind === k)} getRowId={(r) => r.id} emptyTitle="None" />
        </section>
      ))}

      {result.kind === 'loading' ? <DataTable caption="Chart of accounts" captionHidden columns={columns} rows={[]} getRowId={(r) => r.id} loading emptyTitle="Loading" /> : null}
      {result.kind === 'ok' && rows.length === 0 ? (
        <div className="rounded-ods-card border border-ods-line bg-ods-surface">
          <EmptyState headingLevel={2} title="No ledger accounts" description="Accounts are created by migration, so an empty chart means the finance migrations have not run." />
        </div>
      ) : null}

      <p className="m-0 text-ods-small text-ods-slate">
        Read-only: nothing may write to <code className="font-mono">ledger_accounts</code> from a session, and adding an account changes what every posting rule can target. A new account is a migration.
      </p>
    </div>
  );
}

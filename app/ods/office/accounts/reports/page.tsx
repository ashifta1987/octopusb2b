// ODS T9 · Back Office › Accounts › Reports. Trial balance, profit & loss, balance sheet and cash movements, all
// read from ledger_entries at request time behind today's Finance guard (finance:view). No new table, no stored
// report: a statement can never drift from the ledger it describes.
import { Suspense } from 'react';
import { requireStaff, can } from '@/lib/auth';
import { nowMs as getNowMs } from '@/components/account/order-utils';
import { ReportsScreen, REPORTS_PATH } from './_components/reports-screen';
import { loadLedgerFacts } from './_lib/data';
import { LOADING_QUERY, parseReportQuery } from './_lib/reports-core';

export const metadata = { title: 'Reports' };

type SP = Promise<Record<string, string | string[] | undefined>>;

async function Content({ searchParams }: { searchParams: SP }) {
  const s = await requireStaff('finance', 'view', REPORTS_PATH);
  const nowMs = getNowMs();
  const query = parseReportQuery(await searchParams, nowMs);
  const result = await loadLedgerFacts(query.to);
  return <ReportsScreen query={query} result={result} canExport={can(s, 'finance', 'export')} />;
}

export default function OfficeAccountsReportsPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<ReportsScreen query={LOADING_QUERY} result={{ kind: 'loading' }} />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

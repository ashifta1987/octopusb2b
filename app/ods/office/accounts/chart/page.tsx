// ODS T9 · Back Office › Accounts › Chart of accounts. Read-only view of every ledger account with its balance,
// built from the same ledger read the Reports page uses, behind today's Finance guard (finance:view).
import { Suspense } from 'react';
import { requireStaff } from '@/lib/auth';
import { nowMs as getNowMs } from '@/components/account/order-utils';
import { ChartScreen, CHART_PATH, type ChartResult } from './_components/chart-screen';
import { loadLedgerFacts } from '../reports/_lib/data';
import { defaultRange } from '../reports/_lib/reports-core';
import { createClient } from '@/lib/supabase/server';
import { debitNormal } from '../_shared/accounts-core';

export const metadata = { title: 'Chart of accounts' };

async function load(): Promise<ChartResult> {
  const asAt = defaultRange(getNowMs()).to;
  const sb = await createClient();
  const [{ data: accounts, error }, facts] = await Promise.all([
    sb.from('ledger_accounts').select('id, code, name, kind, currency, org_id').order('code').limit(1000),
    loadLedgerFacts(asAt),
  ]);
  if (error) return { kind: 'error', error: 'We couldn’t load the chart of accounts.' };
  if (facts.kind === 'forbidden') return { kind: 'forbidden' };
  if (facts.kind === 'error') return facts;
  if (facts.truncated) {
    return { kind: 'error', error: 'Account balances are unavailable because the ledger exceeded the report limit.' };
  }

  const movement = new Map<string, { balance: number; lines: number }>();
  for (const f of facts.facts) {
    const m = movement.get(f.accountId) ?? { balance: 0, lines: 0 };
    m.balance += debitNormal(f.kind) ? f.debit - f.credit : f.credit - f.debit;
    m.lines += 1;
    movement.set(f.accountId, m);
  }

  return {
    kind: 'ok',
    asAt,
    rows: (accounts ?? []).map((a) => {
      const m = movement.get(a.id as string);
      return {
        id: a.id as string,
        code: (a.code as string) ?? '—',
        name: (a.name as string) ?? '—',
        kind: (a.kind as string) ?? 'asset',
        currency: String(a.currency ?? 'USD').trim() || 'USD',
        scoped: Boolean(a.org_id),
        balance: m?.balance ?? 0,
        lines: m?.lines ?? 0,
      };
    }),
  };
}

async function Content() {
  await requireStaff('finance', 'view', CHART_PATH);
  return <ChartScreen result={await load()} />;
}

export default function OfficeChartOfAccountsPage() {
  return (
    <Suspense fallback={<ChartScreen result={{ kind: 'loading' }} />}>
      <Content />
    </Suspense>
  );
}

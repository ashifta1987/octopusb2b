import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  balanceSheet,
  cashFlow,
  currenciesIn,
  defaultRange,
  isCashAccount,
  parseReportQuery,
  profitAndLoss,
  reportCsv,
  reportFileName,
  trialBalance,
  type LedgerFact,
  type ReportQuery,
} from '../../app/ods/office/accounts/reports/_lib/reports-core';

const fact = (over: Partial<LedgerFact> & Pick<LedgerFact, 'code' | 'kind'>): LedgerFact => ({
  accountId: over.accountId ?? over.code,
  name: over.name ?? over.code,
  currency: 'USD',
  debit: 0,
  credit: 0,
  at: '2026-06-01T00:00:00.000Z',
  stream: null,
  ...over,
});

// A whole, balanced little ledger: a 1,000 sale collected in cash, and 300 of costs paid out.
const LEDGER: LedgerFact[] = [
  fact({ code: 'cash:bank', kind: 'asset', debit: 100_000, at: '2026-03-01T00:00:00.000Z', stream: 'dropship' }),
  fact({ code: 'rev:orders', kind: 'revenue', credit: 100_000, at: '2026-03-01T00:00:00.000Z', stream: 'dropship' }),
  fact({ code: 'exp:shipping:carrier', kind: 'expense', debit: 30_000, at: '2026-04-01T00:00:00.000Z', stream: 'dropship' }),
  fact({ code: 'cash:bank', kind: 'asset', credit: 30_000, at: '2026-04-01T00:00:00.000Z', stream: 'dropship' }),
];

const q = (over: Partial<ReportQuery> = {}): ReportQuery => ({ tab: 'trial', from: '2026-01-01', to: '2026-12-31', currency: 'USD', ...over });

describe('query parsing', () => {
  it('defaults to this year to date', () => {
    expect(defaultRange(Date.parse('2026-06-15T10:00:00Z'))).toEqual({ from: '2026-01-01', to: '2026-06-15' });
  });

  it('swaps a backwards range rather than showing nothing', () => {
    const p = parseReportQuery({ from: '2026-09-01', to: '2026-03-01' }, Date.parse('2026-12-01T00:00:00Z'));
    expect(p).toMatchObject({ from: '2026-03-01', to: '2026-09-01' });
  });

  it('ignores junk in the URL', () => {
    const p = parseReportQuery({ tab: 'nonsense', from: 'yesterday', currency: 'dollars' }, Date.parse('2026-06-15T00:00:00Z'));
    expect(p).toMatchObject({ tab: 'trial', from: '2026-01-01', currency: 'USD' });
  });
});

describe('trial balance', () => {
  it('totals debits and credits per account and they match', () => {
    const t = trialBalance(LEDGER, q());
    expect(t.totalDebit).toBe(130_000);
    expect(t.totalCredit).toBe(130_000);
    expect(t.balanced).toBe(true);
  });

  it('signs each balance on the account’s normal side', () => {
    const t = trialBalance(LEDGER, q());
    const cash = t.rows.find((r) => r.code === 'cash:bank')!;
    const rev = t.rows.find((r) => r.code === 'rev:orders')!;
    expect(cash.balance).toBe(70_000); // asset: debits less credits
    expect(rev.balance).toBe(100_000); // revenue: credits less debits
  });

  it('includes the last day of the range', () => {
    expect(trialBalance(LEDGER, q({ from: '2026-04-01', to: '2026-04-01' })).totalDebit).toBe(30_000);
  });

  it('keeps currencies apart', () => {
    const mixed = [...LEDGER, fact({ code: 'cash:cny', kind: 'asset', currency: 'CNY', debit: 777 })];
    expect(trialBalance(mixed, q({ currency: 'USD' })).rows.some((r) => r.code === 'cash:cny')).toBe(false);
    expect(trialBalance(mixed, q({ currency: 'CNY' })).totalDebit).toBe(777);
    expect(currenciesIn(mixed)).toEqual(['CNY', 'USD']);
  });
});

describe('profit & loss', () => {
  it('nets revenue against expenses for the period', () => {
    const pl = profitAndLoss(LEDGER, q());
    expect(pl.totalRevenue).toBe(100_000);
    expect(pl.totalExpense).toBe(30_000);
    expect(pl.net).toBe(70_000);
  });

  it('is period-bound: a range before the expense shows the full margin', () => {
    const pl = profitAndLoss(LEDGER, q({ from: '2026-03-01', to: '2026-03-31' }));
    expect(pl.net).toBe(100_000);
  });

  it('reports a loss as a negative net', () => {
    const pl = profitAndLoss(LEDGER, q({ from: '2026-04-01', to: '2026-04-30' }));
    expect(pl.net).toBe(-30_000);
  });
});

describe('balance sheet', () => {
  it('balances through retained earnings when there are no equity accounts', () => {
    const bs = balanceSheet(LEDGER, q());
    expect(bs.totalAssets).toBe(70_000);
    expect(bs.totalLiabilities).toBe(0);
    expect(bs.retainedEarnings).toBe(70_000);
    expect(bs.difference).toBe(0);
    expect(bs.balanced).toBe(true);
  });

  it('is cumulative: the start date does not move it', () => {
    expect(balanceSheet(LEDGER, q({ from: '2026-12-01' })).totalAssets).toBe(balanceSheet(LEDGER, q({ from: '2026-01-01' })).totalAssets);
  });

  it('stops at the as-at date', () => {
    const bs = balanceSheet(LEDGER, q({ to: '2026-03-31' }));
    expect(bs.totalAssets).toBe(100_000); // the April payment has not happened yet
    expect(bs.balanced).toBe(true);
  });

  it('still balances with a liability in play', () => {
    const withWallet = [...LEDGER, fact({ code: 'cash:bank', kind: 'asset', debit: 50_000 }), fact({ code: 'wallet:acme', kind: 'liability', credit: 50_000 })];
    const bs = balanceSheet(withWallet, q());
    expect(bs.totalAssets).toBe(120_000);
    expect(bs.totalLiabilities).toBe(50_000);
    expect(bs.difference).toBe(0);
  });
});

describe('cash movements', () => {
  it('knows which accounts are cash', () => {
    expect(isCashAccount({ kind: 'asset', code: 'cash:bank' })).toBe(true);
    expect(isCashAccount({ kind: 'revenue', code: 'cash:bank' })).toBe(false);
    expect(isCashAccount({ kind: 'asset', code: 'inv:dropship:stock' })).toBe(false);
  });

  it('opens, moves and closes', () => {
    const c = cashFlow(LEDGER, q({ from: '2026-04-01', to: '2026-12-31' }));
    expect(c.opening).toBe(100_000); // the March receipt is before the window
    expect(c.out).toBe(30_000);
    expect(c.in).toBe(0);
    expect(c.closing).toBe(70_000);
  });

  it('breaks the period down by journal stream', () => {
    const c = cashFlow(LEDGER, q());
    expect(c.streams).toEqual([{ stream: 'dropship', in: 100_000, out: 30_000, net: 70_000 }]);
  });

  it('closing cash equals the balance sheet’s cash', () => {
    const c = cashFlow(LEDGER, q());
    const bsCash = balanceSheet(LEDGER, q()).assets.find((a) => a.code === 'cash:bank')!.amount;
    expect(c.closing).toBe(bsCash);
  });
});

describe('CSV', () => {
  const data = { trial: trialBalance(LEDGER, q()), pl: profitAndLoss(LEDGER, q()), bs: balanceSheet(LEDGER, q()), cash: cashFlow(LEDGER, q()) };

  it('writes major units so a spreadsheet adds them up', () => {
    expect(reportCsv('trial', data, q())).toContain('1000.00');
  });

  it('carries the period and currency in the header', () => {
    expect(reportCsv('pl', data, q({ tab: 'pl' }))).toContain('USD · 2026-01-01 to 2026-12-31');
  });

  it('escapes a comma in an account name', () => {
    const odd = [fact({ code: 'x', kind: 'asset', name: 'Bank, main', debit: 100 }), fact({ code: 'y', kind: 'revenue', credit: 100 })];
    expect(reportCsv('trial', { ...data, trial: trialBalance(odd, q()) }, q())).toContain('"Bank, main"');
  });

  it('names the file after the statement and period', () => {
    expect(reportFileName('bs', q())).toBe('balance-sheet-USD-2026-01-01-to-2026-12-31.csv');
  });
});

describe('ledger query guards', () => {
  const src = readFileSync(join(__dirname, '..', '..', 'app/ods/office/accounts/reports/_lib/data.ts'), 'utf8');

  it('never asks for columns the session role cannot read', () => {
    // is_seed and trace_id are revoked from `authenticated`; selecting either fails the whole query with
    // "permission denied for column", which previously surfaced as a bogus "you don't have permission" page.
    expect(src).not.toMatch(/is_seed/.source ? /\.eq\('is_seed'/ : /$^/);
    expect(src).not.toMatch(/select\([^)]*\bis_seed\b/);
    expect(src).not.toMatch(/select\([^)]*\btrace_id\b/);
  });

  it('does not report a column fault as a missing permission', () => {
    expect(src).toContain('permission denied for table');
    expect(src).toContain('permission denied for column');
  });
});

describe('trial balance · opening, movement, closing', () => {
  it('splits what happened before the period from what happened inside it', () => {
    // LEDGER: 1,000 received in March, 300 paid out in April. Ask only about April.
    const t = trialBalance(LEDGER, q({ from: '2026-04-01', to: '2026-04-30' }));
    const cash = t.rows.find((r) => r.code === 'cash:bank')!;
    expect(cash.opening).toBe(100_000); // March receipt
    expect(cash.debit).toBe(0);
    expect(cash.credit).toBe(30_000); // April payment
    expect(cash.closing).toBe(70_000);
  });

  it('still lists an account that only carries an opening balance', () => {
    // revenue moved in March only; asking about April must keep it, or closing stops reconciling
    const t = trialBalance(LEDGER, q({ from: '2026-04-01', to: '2026-04-30' }));
    const rev = t.rows.find((r) => r.code === 'rev:orders')!;
    expect(rev.opening).toBe(100_000);
    expect(rev.debit + rev.credit).toBe(0);
    expect(rev.closing).toBe(100_000);
  });

  it('keeps period debits equal to period credits', () => {
    const t = trialBalance(LEDGER, q());
    expect(t.totalDebit).toBe(t.totalCredit);
    expect(t.balanced).toBe(true);
  });

  it('reports a whole ledger as closing-balanced', () => {
    const t = trialBalance(LEDGER, q());
    expect(t.closingDifference).toBe(0);
    expect(t.closingBalanced).toBe(true);
  });

  it('closing agrees with the balance sheet for the same date', () => {
    const t = trialBalance(LEDGER, q({ from: '2026-04-01', to: '2026-12-31' }));
    const bs = balanceSheet(LEDGER, q({ to: '2026-12-31' }));
    for (const line of bs.assets) {
      expect(t.rows.find((r) => r.code === line.code)!.closing, line.code).toBe(line.amount);
    }
  });

  it('does not let an opening balance leak into the profit & loss', () => {
    // April only: the March sale is opening, so April's P&L is the 300 expense alone
    const pl = profitAndLoss(LEDGER, q({ from: '2026-04-01', to: '2026-04-30' }));
    expect(pl.totalRevenue).toBe(0);
    expect(pl.net).toBe(-30_000);
  });

  it('carries opening and closing into the CSV', () => {
    const data = { trial: trialBalance(LEDGER, q()), pl: profitAndLoss(LEDGER, q()), bs: balanceSheet(LEDGER, q()), cash: cashFlow(LEDGER, q()) };
    const csv = reportCsv('trial', data, q());
    expect(csv.split('\n')[1]).toBe('Account code,Account,Kind,Opening,Debit,Credit,Closing');
  });
});

describe('Cash activity statement', () => {
  it('isolates transfers, preserves missing classifications and reconciles to cash', () => {
    const rows = [
      fact({ code: 'cash:bank', kind: 'asset', debit: 1200, activity: 'Financing' }),
      fact({ code: 'cash:bank', kind: 'asset', credit: 600, activity: 'Investing' }),
      fact({ code: 'cash:bank', kind: 'asset', credit: 200, activity: 'Transfer' }),
      fact({ code: 'cash:petty', kind: 'asset', debit: 200, activity: 'Transfer' }),
      fact({ code: 'cash:petty', kind: 'asset', credit: 50 }),
    ];
    const c = cashFlow(rows, q());
    expect(c.activities.map(a => a.net)).toEqual([0,-600,1200,-50]);
    expect(c.activities.reduce((n,a)=>n+a.net,0)).toBe(c.closing-c.opening);
    expect(c.activities.reduce((n,a)=>n+a.in,0)).toBe(1200);
  });
  it('keeps capital separate from earnings',()=>{
    const b=balanceSheet([...LEDGER, fact({code:'equity:capital',kind:'equity',credit:100}),
      fact({code:'cash:bank',kind:'asset',debit:100})],q());
    expect(b.balanced).toBe(true);
    expect(b.totalNamedEquity).toBe(100);
    expect(b.retainedEarnings).toBe(70000);
  });
});

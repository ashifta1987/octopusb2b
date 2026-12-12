// ODS T9 · Back Office › Accounts › Reports — trial balance, profit & loss, balance sheet and cash movements.
// Pure helpers only (no I/O), so every figure is testable without a database. Nothing here invents data: each
// statement is a different arrangement of the same ledger lines, and the ledger is already double-entry, so the
// trial balance is the check on all of it.
//
// Account kinds come from ledger_accounts.kind (asset / liability / revenue / expense / equity). Named
// equity balances are combined with accumulated revenue less
// expense — which is what makes assets = liabilities + equity hold.

import { debitNormal } from '../../_shared/accounts-core';

export type LedgerFact = {
  accountId: string;
  code: string;
  name: string;
  kind: string;
  currency: string;
  /** minor units */
  debit: number;
  credit: number;
  /** ISO timestamp */
  at: string;
  /** journals.stream, e.g. dropship / turnkey / manual */
  stream: string | null;
  activity?: string | null;
};

export const REPORT_TABS = [
  ['trial', 'Trial balance'],
  ['pl', 'Profit & loss'],
  ['bs', 'Balance sheet'],
  ['cash', 'Cash movements'],
] as const;
export type ReportTab = (typeof REPORT_TABS)[number][0];
export const isReportTab = (v: string): v is ReportTab => REPORT_TABS.some(([t]) => t === v);

export type ReportQuery = { tab: ReportTab; from: string; to: string; currency: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Start of the current year and today, in UTC, as YYYY-MM-DD. */
export function defaultRange(nowMs: number): { from: string; to: string } {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  return { from: `${y}-01-01`, to: d.toISOString().slice(0, 10) };
}

export function parseReportQuery(sp: Record<string, string | string[] | undefined>, nowMs: number): ReportQuery {
  const one = (k: string) => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const d = defaultRange(nowMs);
  const tab = one('tab');
  const from = DATE_RE.test(one('from')) ? one('from') : d.from;
  const to = DATE_RE.test(one('to')) ? one('to') : d.to;
  return {
    tab: isReportTab(tab) ? tab : 'trial',
    // a backwards range would silently show nothing; swap it instead
    from: from <= to ? from : to,
    to: from <= to ? to : from,
    currency: /^[A-Z]{3}$/.test(one('currency')) ? one('currency') : 'USD',
  };
}

/** The day in `to` is inclusive, so the cut-off is the start of the next day. */
/** Placeholder for the Suspense fallback: it renders no figures, so it must not read the clock during render. */
export const LOADING_QUERY: ReportQuery = { tab: 'trial', from: '1970-01-01', to: '1970-01-01', currency: 'USD' };

export const endExclusive = (to: string) => new Date(`${to}T00:00:00.000Z`).getTime() + 86_400_000;
const inRange = (f: LedgerFact, from: string, to: string) => {
  const t = Date.parse(f.at);
  return t >= Date.parse(`${from}T00:00:00.000Z`) && t < endExclusive(to);
};
const upTo = (f: LedgerFact, to: string) => Date.parse(f.at) < endExclusive(to);

export const currenciesIn = (facts: LedgerFact[]) => [...new Set(facts.map((f) => f.currency))].sort();

// ───────────────────────── trial balance ─────────────────────────

export type TrialRow = {
  accountId: string;
  code: string;
  name: string;
  kind: string;
  /** signed on the account's normal side, everything before `from` */
  opening: number;
  /** movement inside the period */
  debit: number;
  credit: number;
  /** opening + the period's movement, on the normal side */
  closing: number;
  /** kept as an alias of the period movement so the P&L and balance sheet read the same field as before */
  balance: number;
};
export type TrialBalance = {
  rows: TrialRow[];
  totalDebit: number;
  totalCredit: number;
  /** the trial balance's own test: period debits must equal period credits */
  balanced: boolean;
  /** raw debits less credits for everything up to `to`; zero when the ledger is whole */
  closingDifference: number;
  closingBalanced: boolean;
};

/**
 * Opening balance, the period's debits and credits, and the closing balance, per account — the shape a trial
 * balance is expected to take. Opening and closing are signed on the account's normal side (assets and expenses
 * grow with debits); the debit and credit columns are raw movement, which is what has to agree.
 *
 * An account that did not move in the period is still listed when it carries an opening balance: leaving it out
 * would make the closing column stop reconciling to the balance sheet.
 */
export function trialBalance(facts: LedgerFact[], q: Pick<ReportQuery, 'from' | 'to' | 'currency'>): TrialBalance {
  const by = new Map<string, TrialRow>();
  const blank = (f: LedgerFact): TrialRow => ({ accountId: f.accountId, code: f.code, name: f.name, kind: f.kind, opening: 0, debit: 0, credit: 0, closing: 0, balance: 0 });
  const fromMs = Date.parse(`${q.from}T00:00:00.000Z`);
  let rawClosing = 0;

  for (const f of facts) {
    if (f.currency !== q.currency || !upTo(f, q.to)) continue;
    const row = by.get(f.accountId) ?? blank(f);
    const t = Date.parse(f.at);
    if (t < fromMs) row.opening += debitNormal(f.kind) ? f.debit - f.credit : f.credit - f.debit;
    else {
      row.debit += f.debit;
      row.credit += f.credit;
    }
    by.set(f.accountId, row);
    rawClosing += f.debit - f.credit;
  }

  const rows = [...by.values()]
    .map((r) => {
      const movement = debitNormal(r.kind) ? r.debit - r.credit : r.credit - r.debit;
      return { ...r, balance: movement, closing: r.opening + movement };
    })
    .sort((a, b) => a.code.localeCompare(b.code));
  const totalDebit = rows.reduce((n, r) => n + r.debit, 0);
  const totalCredit = rows.reduce((n, r) => n + r.credit, 0);
  return {
    rows,
    totalDebit,
    totalCredit,
    balanced: totalDebit === totalCredit,
    closingDifference: rawClosing,
    closingBalanced: rawClosing === 0,
  };
}

// ───────────────────────── profit & loss ─────────────────────────

export type PlLine = { accountId: string; code: string; name: string; amount: number };
export type ProfitAndLoss = { revenue: PlLine[]; expense: PlLine[]; totalRevenue: number; totalExpense: number; net: number };

/** Revenue and expense movements in the period. Net above zero is a profit. */
export function profitAndLoss(facts: LedgerFact[], q: Pick<ReportQuery, 'from' | 'to' | 'currency'>): ProfitAndLoss {
  const t = trialBalance(facts, q);
  // `balance` is the period movement, which is what a P&L reports — never the closing figure.
  const pick = (kind: string) =>
    t.rows.filter((r) => r.kind === kind).map((r) => ({ accountId: r.accountId, code: r.code, name: r.name, amount: r.balance })).filter((l) => l.amount !== 0);
  const revenue = pick('revenue');
  const expense = pick('expense');
  const totalRevenue = revenue.reduce((n, l) => n + l.amount, 0);
  const totalExpense = expense.reduce((n, l) => n + l.amount, 0);
  return { revenue, expense, totalRevenue, totalExpense, net: totalRevenue - totalExpense };
}

// ───────────────────────── balance sheet ─────────────────────────

export type BsLine = { accountId: string; code: string; name: string; amount: number };
export type BalanceSheet = {
  assets: BsLine[];
  liabilities: BsLine[];
  equity: BsLine[];
  totalAssets: number;
  totalLiabilities: number;
  /** named equity accounts only */
  totalNamedEquity: number;
  /** accumulated revenue less expense up to the date */
  retainedEarnings: number;
  totalEquity: number;
  /** assets − (liabilities + equity); zero when the ledger is whole */
  difference: number;
  balanced: boolean;
};

/**
 * Position as at `to` — cumulative, so it ignores `from`. Equity is whatever equity accounts exist plus retained
 * earnings (all revenue less all expense up to the date), which is what closes assets = liabilities + equity for a
 * ledger that has never had a year-end close posted.
 */
export function balanceSheet(facts: LedgerFact[], q: Pick<ReportQuery, 'to' | 'currency'>): BalanceSheet {
  const by = new Map<string, BsLine & { kind: string }>();
  for (const f of facts) {
    if (f.currency !== q.currency || !upTo(f, q.to)) continue;
    const row = by.get(f.accountId) ?? { accountId: f.accountId, code: f.code, name: f.name, kind: f.kind, amount: 0 };
    row.amount += debitNormal(f.kind) ? f.debit - f.credit : f.credit - f.debit;
    by.set(f.accountId, row);
  }
  const all = [...by.values()].sort((a, b) => a.code.localeCompare(b.code));
  const strip = ({ accountId, code, name, amount }: BsLine & { kind: string }): BsLine => ({ accountId, code, name, amount });
  const of = (kind: string) => all.filter((r) => r.kind === kind && r.amount !== 0).map(strip);

  const assets = of('asset');
  const liabilities = of('liability');
  const equity = of('equity');
  const totalAssets = assets.reduce((n, l) => n + l.amount, 0);
  const totalLiabilities = liabilities.reduce((n, l) => n + l.amount, 0);
  const totalNamedEquity = equity.reduce((n, l) => n + l.amount, 0);
  const retainedEarnings = all.filter((r) => r.kind === 'revenue').reduce((n, r) => n + r.amount, 0) - all.filter((r) => r.kind === 'expense').reduce((n, r) => n + r.amount, 0);
  const totalEquity = totalNamedEquity + retainedEarnings;
  const difference = totalAssets - (totalLiabilities + totalEquity);
  return { assets, liabilities, equity, totalAssets, totalLiabilities, totalNamedEquity, retainedEarnings, totalEquity, difference, balanced: difference === 0 };
}

// ───────────────────────── cash movements ─────────────────────────

export type CashStreamRow = { stream: string; in: number; out: number; net: number };
export type CashFlow = {
  accounts: { accountId: string; code: string; name: string; opening: number; in: number; out: number; closing: number }[];
  streams: CashStreamRow[];
  activities: CashStreamRow[];
  opening: number;
  in: number;
  out: number;
  closing: number;
};

/** Cash accounts are the asset accounts whose code starts `cash:` (today: cash:bank). */
export const isCashAccount = (f: { kind: string; code: string }) => f.kind === 'asset' && f.code.startsWith('cash:');

/**
 * Direct method on the cash accounts: what went in, what went out, and the balance either side of the period,
 * broken down by the journal stream that moved it. Only explicit classifications are used.
 * Transfers are excluded from activity totals but retained in individual bank movements.
 */
export function cashFlow(facts: LedgerFact[], q: Pick<ReportQuery, 'from' | 'to' | 'currency'>): CashFlow {
  const cash = facts.filter((f) => f.currency === q.currency && isCashAccount(f));
  const acc = new Map<string, { accountId: string; code: string; name: string; opening: number; in: number; out: number; closing: number }>();
  const activities = ['Operating','Investing','Financing','Unclassified'].map(stream => ({stream,in:0,out:0,net:0}));
  const streams = new Map<string, CashStreamRow>();

  for (const f of cash) {
    const row = acc.get(f.accountId) ?? { accountId: f.accountId, code: f.code, name: f.name, opening: 0, in: 0, out: 0, closing: 0 };
    const before = Date.parse(f.at) < Date.parse(`${q.from}T00:00:00.000Z`);
    if (before) row.opening += f.debit - f.credit;
    else if (inRange(f, q.from, q.to)) {
      row.in += f.debit;
      row.out += f.credit;
      if (f.activity !== 'Transfer') {
        const line = activities.find(a=>a.stream===f.activity) ?? activities[3];
        line.in += f.debit;
        line.out += f.credit;
        line.net += f.debit-f.credit;
      }
      const key = f.stream ?? 'other';
      const s = streams.get(key) ?? { stream: key, in: 0, out: 0, net: 0 };
      s.in += f.debit;
      s.out += f.credit;
      streams.set(key, s);
    }
    acc.set(f.accountId, row);
  }

  const accounts = [...acc.values()].map((r) => ({ ...r, closing: r.opening + r.in - r.out })).sort((a, b) => a.code.localeCompare(b.code));
  const sum = (k: 'opening' | 'in' | 'out' | 'closing') => accounts.reduce((n, r) => n + r[k], 0);
  return {
    accounts,
    activities,
    streams: [...streams.values()].map((s) => ({ ...s, net: s.in - s.out })).sort((a, b) => b.in - b.out - (a.in - a.out)),
    opening: sum('opening'),
    in: sum('in'),
    out: sum('out'),
    closing: sum('closing'),
  };
}

// ───────────────────────── CSV ─────────────────────────

const cell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const money = (minor: number) => (minor / 100).toFixed(2);

/** One CSV per statement, figures in major units so a spreadsheet adds them up without help. */
export function reportCsv(tab: ReportTab, data: { trial: TrialBalance; pl: ProfitAndLoss; bs: BalanceSheet; cash: CashFlow }, q: ReportQuery): string {
  const head = (cols: string[]) => cols.join(',');
  const lines: string[] = [];
  if (tab === 'trial') {
    lines.push(head(['Account code', 'Account', 'Kind', 'Opening', 'Debit', 'Credit', 'Closing']));
    for (const r of data.trial.rows) lines.push([cell(r.code), cell(r.name), cell(r.kind), money(r.opening), money(r.debit), money(r.credit), money(r.closing)].join(','));
    lines.push([cell('TOTAL'), '', '', '', money(data.trial.totalDebit), money(data.trial.totalCredit), ''].join(','));
  } else if (tab === 'pl') {
    lines.push(head(['Section', 'Account code', 'Account', 'Amount']));
    for (const l of data.pl.revenue) lines.push(['Revenue', cell(l.code), cell(l.name), money(l.amount)].join(','));
    lines.push(['Revenue', cell('TOTAL REVENUE'), '', money(data.pl.totalRevenue)].join(','));
    for (const l of data.pl.expense) lines.push(['Expense', cell(l.code), cell(l.name), money(l.amount)].join(','));
    lines.push(['Expense', cell('TOTAL EXPENSE'), '', money(data.pl.totalExpense)].join(','));
    lines.push(['Result', cell('NET'), '', money(data.pl.net)].join(','));
  } else if (tab === 'bs') {
    lines.push(head(['Section', 'Account code', 'Account', 'Amount']));
    for (const l of data.bs.assets) lines.push(['Assets', cell(l.code), cell(l.name), money(l.amount)].join(','));
    lines.push(['Assets', cell('TOTAL ASSETS'), '', money(data.bs.totalAssets)].join(','));
    for (const l of data.bs.liabilities) lines.push(['Liabilities', cell(l.code), cell(l.name), money(l.amount)].join(','));
    lines.push(['Liabilities', cell('TOTAL LIABILITIES'), '', money(data.bs.totalLiabilities)].join(','));
    for (const l of data.bs.equity) lines.push(['Equity', cell(l.code), cell(l.name), money(l.amount)].join(','));
    lines.push(['Equity', cell('Retained earnings'), '', money(data.bs.retainedEarnings)].join(','));
    lines.push(['Equity', cell('TOTAL EQUITY'), '', money(data.bs.totalEquity)].join(','));
    lines.push(['Check', cell('ASSETS − (LIABILITIES + EQUITY)'), '', money(data.bs.difference)].join(','));
  } else {
    lines.push(head(['Account code', 'Account', 'Opening', 'In', 'Out', 'Closing']));
    for (const r of data.cash.accounts) lines.push([cell(r.code), cell(r.name), money(r.opening), money(r.in), money(r.out), money(r.closing)].join(','));
    lines.push([cell('TOTAL'), '', money(data.cash.opening), money(data.cash.in), money(data.cash.out), money(data.cash.closing)].join(','));
    lines.push('');
    lines.push(head(['Activity', 'In', 'Out', 'Net']));
    for (const a of data.cash.activities) lines.push([cell(a.stream),money(a.in),money(a.out),money(a.net)].join(','));
    lines.push('', head(['Stream', 'In', 'Out', 'Net']));
    for (const s of data.cash.streams) lines.push([cell(s.stream), money(s.in), money(s.out), money(s.net)].join(','));
  }
  return `# ${REPORT_TABS.find(([t]) => t === tab)?.[1]} · ${q.currency} · ${q.from} to ${q.to}\n${lines.join('\n')}\n`;
}

export const reportFileName = (tab: ReportTab, q: ReportQuery) => `${tab === 'pl' ? 'profit-and-loss' : tab === 'bs' ? 'balance-sheet' : tab === 'cash' ? 'cash-movements' : 'trial-balance'}-${q.currency}-${q.from}-to-${q.to}.csv`;

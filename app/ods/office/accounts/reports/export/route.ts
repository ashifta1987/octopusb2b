// Excel export for Accounts › Reports: /office/accounts/reports/export?tab=trial|pl|bs|cash&from=&to=&currency=
// Same guard and the same figures as the screen — both read the ledger through loadLedgerFacts, so a workbook can
// never disagree with the page that offered it.
import ExcelJS from 'exceljs';
import { getSession, can } from '@/lib/auth';
import { nowMs as getNowMs } from '@/components/account/order-utils';
import { loadLedgerFacts } from '../_lib/data';
import { balanceSheet, cashFlow, parseReportQuery, profitAndLoss, trialBalance, REPORT_TABS } from '../_lib/reports-core';

// No `export const runtime` here: this repo runs with nextConfig.cacheComponents, which rejects a route-segment
// runtime export and fails the build. Route handlers already run on Node, which is all exceljs needs.

const MONEY = '#,##0.00;[Red]-#,##0.00';

export async function GET(req: Request) {
  const s = await getSession();
  if (!s) return new Response('Unauthorized', { status: 401 });
  if (!s.isStaff || !can(s, 'finance', 'export')) return new Response('Forbidden', { status: 403 });

  const url = new URL(req.url);
  const query = parseReportQuery(Object.fromEntries(url.searchParams.entries()), getNowMs());
  const facts = await loadLedgerFacts(query.to);
  if (facts.kind === 'forbidden') return new Response('Forbidden', { status: 403 });
  if (facts.kind === 'error') return new Response(facts.error, { status: 400 });

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Octopus B2B';
  wb.created = new Date();
  const title = REPORT_TABS.find(([t]) => t === query.tab)?.[1] ?? 'Report';
  const ws = wb.addWorksheet(title.slice(0, 31));

  // Every sheet says what it is, in what currency and over what dates — a figure without its period is a liability.
  ws.addRow([title]).font = { bold: true, size: 14 };
  ws.addRow([`${query.currency} · ${query.tab === 'bs' ? `as at ${query.to}` : `${query.from} to ${query.to}`}`]).font = { italic: true };
  if (facts.truncated) ws.addRow(['INCOMPLETE: only the earliest 50,000 ledger lines are included.']).font = { bold: true };
  ws.addRow([]);

  const header = (cols: string[]) => {
    const r = ws.addRow(cols);
    r.font = { bold: true };
    r.eachCell((c) => {
      c.border = { bottom: { style: 'thin' } };
    });
  };
  const money = (row: ExcelJS.Row, from: number) => {
    for (let i = from; i <= row.cellCount; i++) row.getCell(i).numFmt = MONEY;
  };
  const total = (cells: (string | number)[], firstMoneyCol: number) => {
    const r = ws.addRow(cells);
    r.font = { bold: true };
    r.eachCell((c) => {
      c.border = { top: { style: 'thin' } };
    });
    money(r, firstMoneyCol);
  };

  if (query.tab === 'trial') {
    const t = trialBalance(facts.facts, query);
    header(['Account code', 'Account', 'Kind', 'Opening', 'Debit', 'Credit', 'Closing']);
    for (const r of t.rows) money(ws.addRow([r.code, r.name, r.kind, r.opening / 100, r.debit / 100, r.credit / 100, r.closing / 100]), 4);
    total(['TOTAL', '', '', '', t.totalDebit / 100, t.totalCredit / 100, ''], 5);
    ws.addRow([]);
    ws.addRow([t.balanced ? 'Debits equal credits for this period.' : 'DEBITS AND CREDITS DO NOT MATCH.']);
    ws.columns = [{ width: 26 }, { width: 38 }, { width: 12 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }];
  } else if (query.tab === 'pl') {
    const pl = profitAndLoss(facts.facts, query);
    header(['Section', 'Account code', 'Account', 'Amount']);
    for (const l of pl.revenue) money(ws.addRow(['Revenue', l.code, l.name, l.amount / 100]), 4);
    total(['', 'Total revenue', '', pl.totalRevenue / 100], 4);
    for (const l of pl.expense) money(ws.addRow(['Expense', l.code, l.name, l.amount / 100]), 4);
    total(['', 'Total expenses', '', pl.totalExpense / 100], 4);
    total(['', pl.net >= 0 ? 'NET PROFIT' : 'NET LOSS', '', pl.net / 100], 4);
    ws.columns = [{ width: 14 }, { width: 26 }, { width: 38 }, { width: 18 }];
  } else if (query.tab === 'bs') {
    const bs = balanceSheet(facts.facts, query);
    header(['Section', 'Account code', 'Account', 'Amount']);
    for (const l of bs.assets) money(ws.addRow(['Assets', l.code, l.name, l.amount / 100]), 4);
    total(['', 'Total assets', '', bs.totalAssets / 100], 4);
    for (const l of bs.liabilities) money(ws.addRow(['Liabilities', l.code, l.name, l.amount / 100]), 4);
    total(['', 'Total liabilities', '', bs.totalLiabilities / 100], 4);
    for (const l of bs.equity) money(ws.addRow(['Equity', l.code, l.name, l.amount / 100]), 4);
    money(ws.addRow(['Equity', '', 'Retained earnings (revenue less expenses to date)', bs.retainedEarnings / 100]), 4);
    total(['', 'Total equity', '', bs.totalEquity / 100], 4);
    total(['', 'Assets − (liabilities + equity)', '', bs.difference / 100], 4);
    ws.addRow([]);
    ws.addRow([bs.balanced ? 'The balance sheet balances.' : 'THIS SHOULD BE ZERO — the account kinds do not cover every ledger line.']);
    ws.columns = [{ width: 14 }, { width: 26 }, { width: 46 }, { width: 18 }];
  } else {
    const c = cashFlow(facts.facts, query);
    header(['Account code', 'Account', 'Opening', 'In', 'Out', 'Closing']);
    for (const r of c.accounts) money(ws.addRow([r.code, r.name, r.opening / 100, r.in / 100, r.out / 100, r.closing / 100]), 3);
    total(['TOTAL', '', c.opening / 100, c.in / 100, c.out / 100, c.closing / 100], 3);
    ws.addRow([]);
    header(['Stream', 'In', 'Out', 'Net']);
    for (const r of c.streams) money(ws.addRow([r.stream, r.in / 100, r.out / 100, r.net / 100]), 2);
    ws.addRow([]);
    ws.addRow(['Direct method on the cash accounts. Not split into operating, investing and financing: the ledger carries no marker for that.']);
    ws.columns = [{ width: 26 }, { width: 38 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }];
  }

  const buf = await wb.xlsx.writeBuffer();
  const name = `${query.tab === 'pl' ? 'profit-and-loss' : query.tab === 'bs' ? 'balance-sheet' : query.tab === 'cash' ? 'cash-movements' : 'trial-balance'}-${query.currency}-${query.from}-to-${query.to}.xlsx`;
  return new Response(buf as ArrayBuffer, {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  });
}

import { NextResponse, type NextRequest } from 'next/server';
import { getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  formatWalletCsv,
  STATEMENT_ENTRY_TYPES,
  type WalletStatementRow,
  type WalletStatementSummaryRow,
} from '@/lib/core/wallet-helpers';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** GET /account/wallet/statement?currency=&from=&to=&type= → customer-safe CSV statement via my_wallet_statement(+summary). */
export async function GET(req: NextRequest) {
  const s = await getSession();
  if (!s) return NextResponse.redirect(new URL('/login?next=/account/wallet', req.url));
  if (!s.org || s.isStaff) return new NextResponse('No organisation', { status: 403 });

  const sp = req.nextUrl.searchParams;
  const rawCur = sp.get('currency')?.trim().toUpperCase() ?? null;
  const currency = rawCur === 'USD' || rawCur === 'CNY' ? rawCur : null;
  const rawFrom = sp.get('from');
  const rawTo = sp.get('to');
  const from = rawFrom && ISO_DATE.test(rawFrom) ? rawFrom : null;
  const to = rawTo && ISO_DATE.test(rawTo) ? rawTo : null;
  const rawType = sp.get('type')?.trim().toLowerCase() ?? 'all';
  const entryType = (STATEMENT_ENTRY_TYPES as readonly string[]).includes(rawType) && rawType !== 'all' ? rawType : null;

  const fromIso = from ? `${from}T00:00:00.000Z` : null;
  const toIso = to ? `${to}T23:59:59.999Z` : null;

  const sb = await createClient();
  const [stmtRes, sumRes] = await Promise.all([
    sb.rpc('my_wallet_statement', {
      p_currency: currency,
      p_from: fromIso,
      p_to: toIso,
      p_type: entryType,
      p_limit: 1000,
      p_offset: 0,
    }),
    sb.rpc('my_wallet_statement_summary', {
      p_currency: currency,
      p_from: fromIso,
      p_to: toIso,
    }),
  ]);

  if (stmtRes.error || sumRes.error) {
    return new NextResponse('Statement unavailable', { status: 500 });
  }

  const rows = ((stmtRes.data ?? []) as WalletStatementRow[]).map((r) => ({
    ...r,
    currency: String(r.currency).trim().toUpperCase(),
    debit_minor: Number(r.debit_minor ?? 0),
    credit_minor: Number(r.credit_minor ?? 0),
    running_balance_minor: Number(r.running_balance_minor ?? 0),
  }));
  const summaryRows = ((sumRes.data ?? []) as WalletStatementSummaryRow[]).map((r) => ({
    ...r,
    currency: String(r.currency).trim().toUpperCase(),
    opening_balance_minor: Number(r.opening_balance_minor ?? 0),
    debits_minor: Number(r.debits_minor ?? 0),
    credits_minor: Number(r.credits_minor ?? 0),
    closing_balance_minor: Number(r.closing_balance_minor ?? 0),
    entry_count: Number(r.entry_count ?? 0),
  }));

  const csv = formatWalletCsv({
    orgName: s.org.name,
    currency,
    from,
    to,
    entryType,
    summaryRows,
    rows,
  });

  const slugCur = currency ? `${currency.toLowerCase()}-` : '';
  const slugRange = `${from ?? 'all'}-${to ?? 'today'}`;
  const filename = `octopus-wallet-statement-${slugCur}${slugRange}.csv`;

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}

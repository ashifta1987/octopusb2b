import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireStaff, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { nowMs } from '@/components/account/order-utils';

const path = '/office/accounts/controls';
type Row = Record<string, string | number | boolean | null>;
type Data = Record<string, Row[] | null>;
type Params = Promise<{ month?: string; status?: string; section?: string }>;
const sections = ['Accounts', 'Journals', 'Approvals', 'Bank', 'Assets', 'Budget', 'Profit', 'Ageing', 'Group', 'FX'];
async function guard() {
  const user = await requireStaff('finance', 'approve', path);
  if (!user.isAdmin || !can(user, 'finance', 'approve') || user.aal !== 'aal2') redirect('/forbidden');
  return createClient();
}
async function save(form: FormData) {
  'use server';
  const db = await guard();
  const op = String(form.get('op'));
  const params = new URLSearchParams({ section: String(form.get('section')), month: String(form.get('period')) });
  const f: Record<string, string> = {};
  for (const key of [
    'request',
    'dr',
    'cr',
    'code',
    'name',
    'kind',
    'parent',
    'currency',
    'account',
    'journal',
    'activity',
    'reason',
    'line',
    'date',
    'reference',
    'months',
    'month',
    'amount',
    'residual',
  ]) {
    const v = String(form.get(key) ?? '').trim();
    if (!v) continue;
    if (key === 'amount' || key === 'residual') {
      if (!/^-?\d{1,12}(\.\d{1,2})?$/.test(v)) redirect(path + '?' + params + '&status=amount');
      const [units, fraction = ''] = v.replace('-', '').split('.');
      f[key === 'amount' ? 'cents' : key] = String(
        (v.startsWith('-') ? -1 : 1) * (Number(units) * 100 + Number(fraction.padEnd(2, '0'))),
      );
    } else f[key] = key === 'month' ? v + '-01' : v;
  }
  const review = ['approve', 'reject', 'eliminate', 'revalue'].includes(op);
  if (review) f.month = String(form.get('period')) + '-01';
  const { error } = await db.rpc(review ? 'finance_review' : 'finance_controls', { op, f });
  const known = [
    'APPROVED_RATE_REQUIRED',
    'NO_ADJUSTMENT',
    'CURRENT_USD_PERIOD_REQUIRED',
    'ALREADY_REVALUED',
    'REASON_REQUIRED',
    'INVALID_PARENT',
    'INVALID_ACCOUNT',
    'STATEMENT_MISMATCH',
    'CHECK_DEPRECIATION_PERIOD',
    'INVALID_ASSET',
    'LINKED_ENTRY',
    'PERIOD_CLOSED',
    'INVALID_CASH_ACTIVITY',
    'ALREADY_REVERSED',
  ];
  params.set('status', error ? (known.find((k) => error.message.includes(k)) ?? 'failed') : 'saved');
  if (!error) revalidatePath('/office/accounts', 'layout');
  redirect(path + '?' + params);
}

function Table({ rows }: { rows: Row[] | null }) {
  if (!rows?.length) return <p className="py-4 text-sm">No records for this view.</p>;
  const cols = Object.keys(rows[0]).filter((k) => k !== 'id');
  return (
    <div className="overflow-auto max-h-[55vh]">
      <table className="w-full text-left text-sm tabular-nums">
        <thead className="sticky top-0 bg-slate-100">
          <tr>
            {cols.map((k) => (
              <th className="px-3 py-2 capitalize" key={k}>
                {k.replaceAll('_', ' ')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-slate-200">
              {cols.map((k) => (
                <td key={k} className="px-3 py-2">
                  {r[k] == null
                    ? '—'
                    : typeof r[k] === 'number'
                      ? Number(r[k]).toLocaleString('en-US', {
                          minimumFractionDigits: k === 'months' || k === 'overdue_days' ? 0 : 2,
                          maximumFractionDigits: 2,
                        })
                      : String(r[k])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
async function Workspace({ params }: { params: Params }) {
  const db = await guard();
  const p = await params;
  const month = /^\d{4}-(0[1-9]|1[012])$/.test(p.month ?? '')
    ? String(p.month)
    : new Date(nowMs()).toISOString().slice(0, 7);
  const section = sections.find((x) => x === p.section) ?? 'Accounts';
  const { data, error } = await db.rpc('finance_controls', { op: 'read', f: { month: month + '-01' } });
  if (error || !data)
    return (
      <p className="p-6">Finance controls unavailable. Check your administrator session and database migrations.</p>
    );
  const review = ['Approvals', 'Group', 'FX'].includes(section)
    ? await db.rpc('finance_review', { op: 'review', f: { month: month + '-01' } })
    : null;
  if (review?.error) return <p className="p-6">Could not load financial review. Refresh your administrator session.</p>;
  const d = { ...data, ...review?.data } as Data;
  const pending = d.pending ?? [];
  const pairs = d.lines ?? [];
  const input = 'block rounded border border-slate-300 bg-white p-2 text-sm w-full max-w-72';
  const button = 'rounded bg-blue-700 text-white px-4 py-2 text-sm';
  const field = (name: string, label: string, type = 'text', value = '') => (
    <label className="min-w-0 max-w-full">
      {label}
      <input required className={input} name={name} type={type} defaultValue={value} />
    </label>
  );
  const choose = (name: string, label: string, items: (Row | string)[], optional = false) => (
    <label className="min-w-0 max-w-full">
      {label}
      <select required={!optional} name={name} className={input}>
        <option value="">{optional ? 'No parent' : 'Select'}</option>
        {items.map((r) =>
          typeof r === 'string' ? (
            <option key={r}>{r}</option>
          ) : (
            <option key={String(r.id ?? r.line)} value={String(r.id ?? r.line)}>
              {[r.company, r.number, r.code, r.line, r.name, r.amount, r.currency].filter((v) => v != null).join(' · ')}
            </option>
          ),
        )}
      </select>
    </label>
  );
  const form = (op: string, label: string, fields: React.ReactNode) => (
    <form action={save} className="flex flex-wrap gap-3 items-end border border-slate-200 rounded p-4 text-sm">
      <input type="hidden" name="op" value={op} />
      <input type="hidden" name="period" value={month} />
      <input type="hidden" name="section" value={section} />
      {fields}
      <button className={button}>{label}</button>
    </form>
  );
  const accounts = d.accounts ?? [],
    journals = d.journals ?? [],
    entries = d.entries ?? [];
  const cash = entries.filter((r) => String(r.code).startsWith('cash:'));
  const age = (rows: Row[] | null) =>
    rows?.map((r) => ({
      ...r,
      bucket:
        r.overdue_days == null
          ? 'No due date'
          : !r.overdue_days
            ? 'Current'
            : Number(r.overdue_days) <= 30
              ? '1–30'
              : Number(r.overdue_days) <= 60
                ? '31–60'
                : Number(r.overdue_days) <= 90
                  ? '61–90'
                  : '91+',
    })) ?? null;
  return (
    <section aria-label="Finance controls" className="@container min-w-0 space-y-4 rounded-ods-card border border-ods-line bg-ods-surface p-3 text-ods-navy ods-tablet:p-4">
      <form className="flex gap-4 flex-wrap items-end">
        <h1 className="text-xl font-semibold mr-auto">Finance controls</h1>
        <input type="hidden" name="section" value={section} />
        {field('month', 'Reporting month · UTC', 'month', month)}
        <button className={button}>Apply</button>
      </form>
      <nav aria-label="Finance sections" className="grid grid-cols-2 gap-1 rounded-ods-control bg-slate-100 p-1 @min-[510px]:grid-cols-5 @min-[1040px]:grid-cols-10">
        {sections.map((x) => (
          <a
            key={x}
            href={path + '?section=' + x + '&month=' + month}
            aria-current={section === x ? 'page' : undefined}
            className={`flex min-h-9 min-w-0 items-center justify-center rounded px-1 py-1.5 text-center text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 ${section === x ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-white'}`}
          >
            {x}
          </a>
        ))}
      </nav>
      {p.status && (
        <p role="status" className="bg-slate-100 p-3">
          {p.status === 'saved'
            ? 'Saved.'
            : p.status === 'amount'
              ? 'Use a decimal amount with up to two places.'
              : 'Could not save. Check the selection, amount and period. ' + String(p.status).replaceAll('_', ' ')}
        </p>
      )}
      {section === 'Accounts' && (
        <>
          {form(
            'account',
            'Create account',
            <>
              {field('code', 'Code · lowercase letters, digits, underscores')}
              {field('name', 'Account name')}
              {choose('kind', 'Type', ['asset', 'liability', 'equity', 'revenue', 'expense'])}
              {choose('currency', 'Currency', ['USD', 'CNY'])}
              {choose('parent', 'Parent · same type and currency', accounts, true)}
            </>,
          )}
          <Table rows={accounts} />
        </>
      )}
      {section === 'Journals' && (
        <>
          {form(
            'activity',
            'Classify cash',
            <>
              {choose(
                'journal',
                'Cash journal',
                journals.filter((x) => x.cash),
              )}
              {choose('activity', 'Activity', ['Operating', 'Investing', 'Financing', 'Transfer'])}
            </>,
          )}
          {form(
            'reverse',
            'Post reversal',
            <>
              {choose(
                'journal',
                'Manual journal',
                journals.filter((x) => x.ref_type === 'manual_journal'),
              )}
              {field('reason', 'Reason · at least five characters')}
              <label>
                <input required type="checkbox" /> Confirm reversal
              </label>
            </>,
          )}
          <Table rows={journals} />
        </>
      )}
      {section === 'Bank' && (
        <>
          <p>Match a posted cash line to a statement. Enter withdrawals as negative amounts in the account currency.</p>
          {form(
            'match',
            'Match line',
            <>
              {choose(
                'line',
                'Unmatched line',
                cash.filter((r) => !r.reference),
              )}
              {field('reference', 'Statement reference')}
              {field('date', 'Cleared', 'date')}
              {field('amount', 'Signed amount')}
            </>,
          )}
          <h2>Month-end balances including prior months</h2>
          <Table rows={d.reconciliation} />
          <h2>Cash lines posted in the selected month</h2>
          <Table rows={cash} />
          {form(
            'unmatch',
            'Remove match',
            <>
              {choose(
                'line',
                'Matched line',
                cash.filter((r) => r.reference),
              )}
              {field('reason', 'Reason · at least five characters')}
            </>,
          )}
        </>
      )}
      {section === 'Assets' && (
        <>
          <p>
            Register a posted equipment debit. Straight-line depreciation posts for the current UTC month only. The
            register shows current values.
          </p>
          {form(
            'asset',
            'Register asset',
            <>
              {choose(
                'line',
                'Equipment debit',
                entries.filter((r) => String(r.code).startsWith('fixed:equipment') && Number(r.amount) > 0),
              )}
              {field('name', 'Asset')}
              {field('month', 'Start', 'month', month)}
              {field('months', 'Life in months', 'number')}
              {field('residual', 'Residual value', 'text', '0')}
            </>,
          )}
          {form('depreciate', 'Post this month', choose('line', 'Asset', d.assets ?? []))}
          <Table rows={d.assets} />
        </>
      )}
      {section === 'Budget' && (
        <>
          {form(
            'budget',
            'Set monthly budget',
            <>
              {choose(
                'account',
                'Account',
                accounts.filter((r) => r.kind === 'revenue' || r.kind === 'expense'),
              )}
              {field('month', 'Month', 'month', month)}
              {field('amount', 'Budget amount')}
            </>,
          )}
          <Table
            rows={
              d.budget?.map((r) => ({
                ...r,
                actual_less_budget: r.budget == null ? null : Number(r.actual) - Number(r.budget),
              })) ?? null
            }
          />
        </>
      )}
      {section === 'Profit' && (
        <>
          <p>
            Monthly revenue less expenses by entity, division, cost centre and currency. Missing dimensions remain
            unallocated.
          </p>
          <Table rows={d.profit} />
        </>
      )}
      {section === 'Approvals' && (
        <>
          <h2>Satellite journals awaiting approval</h2>
          <p>Line amounts are in minor units. Approval posts the submitted lines immediately.</p>
          <Table rows={pending} />
          {pending.map((r) => (
            <div key={String(r.id)} className="space-y-2 rounded border p-3">
              <strong>
                {String(r.code)} · {String(r.name)} · {String(r.division)}
              </strong>
              <p>{String(r.lines_minor)}</p>
              {form(
                'approve',
                'Approve and post',
                <>
                  <input type="hidden" name="request" value={String(r.id)} />
                  <label>
                    <input type="checkbox" required /> I reviewed these lines
                  </label>
                </>,
              )}
              {form(
                'reject',
                'Reject',
                <>
                  <input type="hidden" name="request" value={String(r.id)} />
                  {field('reason', 'Reason · five characters minimum')}
                </>,
              )}
            </div>
          ))}
        </>
      )}
      {section === 'Group' && (
        <>
          <p>
            Combined trial balance by currency, followed by entity detail. Debit balances are positive. These figures
            precede currency translation and intercompany eliminations.
          </p>
          <Table rows={d.group_balances} />
          <h2>Intercompany eliminations</h2>
          <p>
            Pair equal amounts in the same month and currency across different entities. This changes the group report
            only.
          </p>
          {form(
            'eliminate',
            'Eliminate pair',
            <>
              {choose(
                'dr',
                'Debit',
                pairs.filter((r) => !r.reason && Number(r.amount) > 0),
              )}
              {choose(
                'cr',
                'Credit',
                pairs.filter((r) => !r.reason && Number(r.amount) < 0),
              )}
              {field('reason', 'Supporting reference')}
              <label>
                <input type="checkbox" required /> Confirm intercompany match
              </label>
            </>,
          )}
          <Table rows={pairs} />
          <h2>Consolidated trial balance by currency · cumulative</h2>
          <Table rows={d.statement} />
        </>
      )}
      {section === 'FX' && (
        <>
          <p>
            Indicative CNY monetary balances translated into USD using administrator-entered rates. Missing rates leave
            figures blank. Review the exposure before any journal entry.
          </p>
          <Table rows={d.fx} />
          <h2>USD adjustment after previous postings</h2>
          <Table rows={d.exposure} />
          <p>
            Run once after finalising current-month CNY activity and rates. The system calculates the adjustment and
            posts it to the valuation and FX gain or loss accounts.
          </p>
          {form(
            'revalue',
            'Calculate and post FX adjustment',
            <label>
              <input type="checkbox" required /> Confirm current month and rates
            </label>,
          )}
        </>
      )}
      {section === 'Ageing' && (
        <>
          <h2>Open order balances · today, all entities</h2>
          <Table rows={age(d.receivables)} />
          <h2>Supplier invoices · today, all entities</h2>
          {d.payables === null ? (
            <p>Supplier invoices are unavailable on this database.</p>
          ) : (
            <Table rows={age(d.payables)} />
          )}
        </>
      )}
    </section>
  );
}
export default function Page({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<p>Loading finance controls…</p>}>
      <Workspace params={searchParams} />
    </Suspense>
  );
}

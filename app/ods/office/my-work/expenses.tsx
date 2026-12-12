'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Claim = {
  id: string; employee: string; name: string; ref: string; day: string;
  reason: string; currency: string; amount: number; status: string; note: string | null; review: boolean;
};
const field = 'block w-full rounded border p-2';
const button = 'rounded bg-ods-navy px-3 py-2 text-white disabled:opacity-50';

export function Expenses() {
  const [rows, setRows] = useState<Claim[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, show] = useState('');
  async function run(op = 'list', args: Record<string, unknown> = {}) {
    if (busy) return;
    setBusy(true);
    show('');
    setRows([]);
    try {
      const db = createClient();
      if (op !== 'list') {
        const result = await db.rpc('hr_expense', { op, args });
        if (result.error) {
          show(result.error.message === 'REFERENCE_CONFLICT' ? 'This receipt reference already has different details.' :
            'Check your sign-in, assignment, manager, expense date and amount. Refresh before retrying.');
          return;
        }
      }
      const result = await db.rpc('hr_expense', { op: 'list' });
      if (result.error) throw result.error;
      setRows(result.data as Claim[]);
      show(op === 'submit' ? 'Claim recorded. Check its status below.' : op !== 'list' ? 'Decision recorded.' :
        result.data.length ? '' : 'No claims yet.');
    } catch {
      show('Unable to refresh. Check the latest claims before retrying.');
    } finally {
      setBusy(false);
    }
  }
  return <details className="rounded border p-3" onToggle={e => { if (e.currentTarget.open) void run(); }}>
    <summary className="font-semibold">Expense claims and team reviews</summary>
    <p>Use a unique receipt reference. Approved expenses are included when payroll is calculated in the matching currency.</p>
    <form onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const amount = Math.round(Number(form.get('amount')) * 100);
      void run('submit', { ...Object.fromEntries(form), amount });
    }}>
      <fieldset disabled={busy} className="my-3 grid min-w-0 gap-2 sm:grid-cols-2">
        <label>Receipt reference<input className={field} required name="ref" maxLength={80}/></label>
        <label>Expense date<input className={field} required type="date" name="day"/></label>
        <label>Amount<input className={field} required type="number" name="amount" min="0.01" max="9999999.99" step="0.01"/></label>
        <label>Currency<select name="currency" className={field}><option>USD</option><option>CNY</option></select></label>
        <label>Business purpose<input className={field} required name="reason" minLength={3} maxLength={300}/></label>
        <button className={button}>Submit expense</button>
      </fieldset>
    </form>
    <button type="button" disabled={busy} className="rounded border p-2" onClick={() => void run()}>Refresh claims</button>
    <p role="status">{busy ? 'Checking claims…' : message}</p>
    {rows.map(r => <article className="my-3 break-words border-t py-2" key={r.id}>
      <strong>{r.review ? r.name + ' · ' + r.employee : 'My claim'} · {r.ref} · {r.currency} {(r.amount / 100).toFixed(2)}</strong>
      <p>{r.day} · {r.reason}</p>
      <p>{r.status}{r.note && ' · ' + r.note}</p>
      {r.review && <form onSubmit={e => {
        e.preventDefault();
        const action = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
        if (action && window.confirm(action === 'approve' ? 'Approve this expense for payroll?' : 'Reject this expense?'))
          void run(action, { id: r.id, note: new FormData(e.currentTarget).get('note') });
      }}>
        <label>Review note<input className={field} name="note" required minLength={3} maxLength={300}/></label>
        <div className="mt-2 flex flex-wrap gap-2">
          <button disabled={busy} value="approve" className={button}>Approve expense</button>
          <button disabled={busy} value="reject" className="rounded border p-2">Reject expense</button>
        </div>
      </form>}
    </article>)}
  </details>;
}

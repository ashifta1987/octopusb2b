'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Pending = {
  id: string; code: string; employee: string; profile: string;
  target: string; reason: string; review: boolean;
};

export function LoginLinks() {
  const [rows, setRows] = useState<Pending[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function run(op: string, args: Record<string, unknown> = {}) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setRows(null);
    try {
      const db = createClient();
      if (op !== 'list') {
        const result = await db.rpc('hr_login_link', { op, args });
        if (result.error) {
          setMessage('Could not save. Check your verification, employee code and staff profile, then refresh requests.');
          return;
        }
      }
      const result = await db.rpc('hr_login_link', { op: 'list' });
      if (result.error) throw result.error;
      setRows(result.data as Pending[]);
      if (op !== 'list') setMessage(op === 'request' ? 'Submitted for independent HR review.' : 'Decision recorded.');
    } catch {
      setMessage('Refresh requests and verify your sign-in before retrying.');
    } finally {
      setBusy(false);
    }
  }
  return <details className="mt-3" onToggle={e => { if (!e.currentTarget.open) setRows(null); }}>
    <summary>Link an existing employee to a staff login</summary>
    <p>For employees hired without a login. Confirm the identity against the approved access record. This one-time link gives access to personal records and payslips.</p>
    <form className="my-3 grid gap-2" onSubmit={e => {
      e.preventDefault();
      void run('request', Object.fromEntries(new FormData(e.currentTarget)));
    }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-2">
        <label>Employee code<input required name="code" className="block w-full rounded border p-2"/></label>
        <label>Staff profile UUID<input required name="target" className="block w-full rounded border p-2"/></label>
        <label>Access reference and reason<input required minLength={5} maxLength={300} name="reason" className="block w-full rounded border p-2"/></label>
        <button className="rounded bg-ods-navy p-2 text-white">Request link</button>
      </fieldset>
    </form>
    <button type="button" className="rounded border p-2" disabled={busy} onClick={() => void run('list')}>Refresh pending requests</button>
    <p role="status">{busy ? 'Checking…' : message}</p>
    {rows?.length === 0 && <p>No pending requests.</p>}
    {rows?.map(r => <article key={r.id} className="my-2 break-words rounded border p-3">
      <strong>{r.employee} · {r.code}</strong>
      <p>Staff profile {r.profile} · {r.target}</p>
      <p>{r.reason}</p>
      {r.review ? <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="rounded bg-ods-navy p-2 text-white" onClick={() => {
          if (window.confirm('Permanently link ' + r.code + ' to ' + r.profile + ' (' + r.target + ')?')) void run('approve', { id: r.id });
        }}>Approve link</button>
        <button type="button" disabled={busy} className="rounded border p-2" onClick={() => void run('reject', { id: r.id })}>Reject</button>
      </div> : <p>Awaiting independent HR review.</p>}
    </article>)}
  </details>;
}

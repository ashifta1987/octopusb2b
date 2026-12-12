'use client';

import { unstable_rethrow } from 'next/navigation';
import { useState, useTransition, type ReactNode } from 'react';

export function ControlForm({ saveAction, label, button, review, children }: {
  saveAction: (data: FormData) => Promise<string | null>;
  label: string;
  button: string;
  review: boolean;
  children: ReactNode;
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>();
  const [confirming, setConfirming] = useState(false);
  return (
    <form method="post" aria-label={label} aria-busy={pending} className="rounded border border-ods-line p-4 text-sm"
      onChange={() => { setConfirming(false); setMessage(undefined); }}
      onSubmit={event => {
        event.preventDefault();
        if (pending) return;
        if (review && !confirming) { setConfirming(true); return; }
        const form = event.currentTarget;
        const data = new FormData(form);
        setMessage(undefined);
        start(async () => {
          try {
            const error = await saveAction(data);
            if (!error) form.reset();
            setMessage(error);
          } catch (error) {
            unstable_rethrow(error);
            setMessage('Save could not be confirmed. Check the record before retrying.');
          } finally {
            setConfirming(false);
          }
        });
      }}>
      <fieldset disabled={pending} className="flex min-w-0 flex-wrap items-end gap-3">
        {children}
        {confirming && <button type="button" className="underline" onClick={() => setConfirming(false)}>Cancel</button>}
        <button type="submit" className={button}>{pending ? 'Saving…' : confirming ? 'Confirm · ' + label : label}</button>
      </fieldset>
      {confirming && !pending && <p role="status">Review the selected values before confirming.</p>}
      {message && <p role="alert" className="mt-2 text-ods-danger">{message}</p>}
      {message === null && <p role="status" className="mt-2">Saved.</p>}
    </form>
  );
}

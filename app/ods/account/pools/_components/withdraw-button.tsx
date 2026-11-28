'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Modal } from '@octopus/ui/components/modal';
import { withdrawPledge } from '@/app/(store)/pool/actions';

/** ODS pool pledge withdraw button inside `/account/pools`. */
export function OdsAccountWithdrawButton({ pledgeId, code }: { pledgeId: string; code: string }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button variant="ghost" size="sm" className="text-ods-danger" onClick={() => setOpen(true)} disabled={pending}>
        Withdraw pledge
      </Button>
      {msg ? (
        <span role={msg.ok ? 'status' : 'alert'} className={`text-ods-small ${msg.ok ? 'text-ods-success' : 'text-ods-danger'}`}>
          {msg.text}
        </span>
      ) : null}
      <Modal
        open={open}
        onClose={() => !pending && setOpen(false)}
        destructive
        title={`Withdraw pledge from ${code}?`}
        description="Any deposit you paid goes back to your wallet. You can join again while the pool is open."
        confirmLabel="Withdraw pledge"
        cancelLabel="Keep pledge"
        loading={pending}
        loadingText="Withdrawing…"
        onConfirm={() =>
          start(async () => {
            const r = await withdrawPledge(pledgeId);
            setMsg(r.ok ? { ok: true, text: r.message ?? 'Withdrawn' } : { ok: false, text: r.error });
            setOpen(false);
            if (r.ok) router.refresh();
          })
        }
      />
    </span>
  );
}

'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { Button } from '@octopus/ui/components/button';
import { Modal } from '@octopus/ui/components/modal';
import { money } from '@/lib/format';

export type OdsConfirmChargeProps = {
  label: string;
  title: string;
  priceCents: number;
  balanceCents: number | null;
  currency: string;
  walletEnabled: boolean;
  creditCents?: number;
  onConfirm: () => Promise<{ ok: boolean; error?: string } | void>;
  fullWidth?: boolean;
  walletLabel?: string;
  testId?: string;
};

/**
 * ODS modal confirmation for wallet charges / free submissions (matches ConfirmChargeCurrency rules in an ODS Modal).
 */
export function OdsConfirmCharge({
  label,
  title,
  priceCents,
  balanceCents,
  currency,
  walletEnabled,
  creditCents = 0,
  onConfirm,
  fullWidth,
  walletLabel = 'Wallet balance',
  testId,
}: OdsConfirmChargeProps) {
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const insufficient = walletEnabled && balanceCents != null && balanceCents + creditCents < priceCents;
  const after = (balanceCents ?? 0) - priceCents;
  const fmt = (n: number | null) => money(n, currency);

  return (
    <>
      <Button
        variant="primary"
        fullWidth={fullWidth}
        data-testid={testId}
        onClick={() => {
          setErr(null);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Modal
        open={open}
        onClose={() => !pending && setOpen(false)}
        title={title}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={pending}
              loadingText="Processing…"
              disabled={insufficient}
              disabledReason={insufficient ? `Insufficient ${currency} wallet balance` : undefined}
              onClick={() =>
                start(async () => {
                  const r = await onConfirm();
                  if (r && !r.ok) setErr(r.error ?? 'Failed');
                  else setOpen(false);
                })
              }
            >
              {priceCents > 0 ? `Confirm ${fmt(priceCents)}` : 'Confirm'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <dl className="m-0 flex flex-col gap-2 text-ods-body">
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">Charge</dt>
              <dd className="m-0 font-semibold text-ods-navy tabular-nums">{fmt(priceCents)}</dd>
            </div>
            {walletEnabled ? (
              <>
                <div className="flex justify-between gap-4">
                  <dt className="text-ods-slate">
                    {walletLabel} ({currency})
                  </dt>
                  <dd className="m-0 text-ods-text tabular-nums">{fmt(balanceCents)}</dd>
                </div>
                {creditCents > 0 ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-ods-slate">Credit limit</dt>
                    <dd className="m-0 text-ods-text tabular-nums">{fmt(creditCents)}</dd>
                  </div>
                ) : null}
                <div className="flex justify-between gap-4 border-t border-ods-line pt-2">
                  <dt className="text-ods-slate">Balance after</dt>
                  <dd className={`m-0 font-semibold tabular-nums ${insufficient ? 'text-ods-danger' : after < 0 ? 'text-ods-warning' : 'text-ods-navy'}`}>
                    {fmt(after)}
                  </dd>
                </div>
                {!insufficient && after < 0 ? (
                  <p className="m-0 text-ods-small text-ods-slate">
                    {fmt(-after)} of your credit limit will be used. Top up later to bring the wallet back above zero.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="m-0 text-ods-small text-ods-slate">The wallet is switched off — this charge will be added to your next invoice.</p>
            )}
          </dl>
          {insufficient ? (
            <p className="m-0 rounded-ods-control border border-ods-danger bg-ods-danger-tint px-3 py-2 text-ods-small text-ods-danger" role="alert">
              {creditCents > 0 ? `Not enough available in your ${currency} wallet (balance + credit limit).` : `Insufficient ${currency} wallet balance.`}{' '}
              <Link href="/account/wallet" className="font-semibold underline underline-offset-4">
                Top up your wallet
              </Link>
              .
            </p>
          ) : null}
          {err ? (
            <p className="m-0 text-ods-small font-medium text-ods-danger" role="alert">
              {err}
            </p>
          ) : null}
        </div>
      </Modal>
    </>
  );
}

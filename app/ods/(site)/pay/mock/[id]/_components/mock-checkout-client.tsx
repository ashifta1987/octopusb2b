'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { buttonClass } from '@octopus/ui/styles';
import { confirmMockPaymentAction } from '@/app/(store)/pay/mock/[id]/actions';

export function OdsMockCheckoutClient({
  checkoutId,
  totalFormatted,
  paymentOptionLabel,
  methodKind,
  initialStatus,
  returnUrl,
}: {
  checkoutId: string;
  totalFormatted: string;
  paymentOptionLabel: string;
  methodKind: string;
  initialStatus: string;
  returnUrl: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [doneStatus, setDoneStatus] = useState<string>(initialStatus);

  function handleAction(outcome: 'succeeded' | 'cancelled') {
    setError(null);
    const fd = new FormData();
    fd.set('checkout_id', checkoutId);
    fd.set('outcome', outcome);
    startTransition(async () => {
      const res = await confirmMockPaymentAction(fd);
      if (!res.ok) {
        setError(res.error ?? 'Payment failed');
        return;
      }
      setDoneStatus(res.status ?? 'paid');
      router.push(res.returnUrl ?? returnUrl);
      router.refresh();
    });
  }

  if (doneStatus === 'paid') {
    return (
      <div className="rounded-ods-control border border-ods-success bg-ods-success-tint p-4 text-ods-small text-ods-navy" data-testid="mock-checkout-paid">
        <p className="m-0 font-semibold">Webhook confirmed — payment complete</p>
        <p className="m-0 mt-1 text-ods-slate">Signed webhook event verified and settled in the double-entry ledger.</p>
        <a href={returnUrl} className={`${buttonClass('primary', 'sm')} mt-3`}>
          Return to Octopus B2B
        </a>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="mock-checkout-controls">
      {error ? (
        <div className="rounded-ods-control border border-ods-danger bg-ods-danger-tint p-3 text-ods-small text-ods-danger" role="alert">
          {error}
        </div>
      ) : null}

      <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-4 text-ods-small text-ods-slate">
        <p className="m-0 font-semibold text-ods-navy">Staging Sandbox Simulation ({methodKind.replace('_', ' ')})</p>
        <p className="m-0 mt-1">
          Clicking <strong>Authorize {totalFormatted}</strong> dispatches an HMAC-SHA256 signed webhook event to <code>/api/webhooks/payments/mock</code>. The order or invoice is marked paid <em>only</em> from the verified webhook, never from the browser redirect.
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <Button
          variant="primary"
          loading={pending}
          loadingText="Sending signed webhook…"
          onClick={() => handleAction('succeeded')}
          data-testid="mock-pay-confirm-btn"
          className="flex-1"
        >
          {`Authorize ${totalFormatted} (${paymentOptionLabel})`}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => handleAction('cancelled')} data-testid="mock-pay-cancel-btn">
          Cancel
        </Button>
      </div>
    </div>
  );
}

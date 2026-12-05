import { Suspense } from 'react';
import { notFound, redirect } from 'next/navigation';
import { Card } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { Skeleton } from '@octopus/ui/components/states';
import { getSession } from '@/lib/auth';
import { money } from '@/lib/format';
import { UAE_ENTITY } from '@/lib/company-entity';
import { createClient } from '@/lib/supabase/server';
import { Container } from '../../../_components/blocks';
import { OdsMockCheckoutClient } from './_components/mock-checkout-client';

async function MockCheckoutContent({ params }: { params: Promise<{ id: string }> }) {
  if (process.env.APP_ENVIRONMENT !== 'staging' || process.env.VERCEL_ENV === 'production') {
    notFound();
  }
  const { id } = await params;
  const session = await getSession();
  if (!session) {
    redirect(`/login?next=${encodeURIComponent(`/pay/mock/${id}`)}`);
  }

  const sb = await createClient();
  const { data: chk } = await sb
    .from('payment_checkouts')
    .select(
      'id, org_id, legal_entity_id, service, payment_option, target_type, target_id, base_amount_cents, surcharge_cents, total_amount_cents, currency, provider, method_kind, save_payment_method, status, created_at',
    )
    .eq('id', id)
    .maybeSingle();

  if (!chk) notFound();

  const { data: entity } = await sb.from('legal_entities').select('legal_name, registered_in').eq('id', chk.legal_entity_id).maybeSingle();

  const cur = (chk.currency?.trim() || 'USD') as 'USD' | 'CNY';
  const optionLabel = chk.payment_option === 'payment_protection' ? 'Payment protection (held until milestone)' : 'Pay now';

  const returnUrl =
    chk.target_type === 'order'
      ? `/account/orders/${chk.target_id}`
      : chk.target_type === 'dropship_order'
        ? '/account/dropship/orders'
        : chk.target_type === 'proforma'
          ? '/account/invoices'
          : chk.target_type === 'saas_subscription'
            ? '/account/requests'
            : '/account';

  return (
    <Container className="py-10" data-testid="mock-checkout-page">
      <div className="mx-auto max-w-xl" data-testid="mock-checkout-page">
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ods-line pb-4">
            <div>
              <StatusPill tone="warning">Staging Mock Aggregator</StatusPill>
              <h1 className="m-0 mt-2 text-ods-h2 font-bold text-ods-navy">Octopus B2B Secure Checkout</h1>
              <p className="m-0 mt-0.5 text-ods-small text-ods-slate">Merchant of record: {entity?.legal_name ?? UAE_ENTITY.legal_name}</p>
            </div>
            <div className="text-end text-ods-small text-ods-slate tabular-nums">
              Session <div className="font-semibold text-ods-navy">{chk.id.slice(0, 8)}</div>
            </div>
          </div>

          <dl className="my-5 flex flex-col gap-2.5 text-ods-table">
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">Service</dt>
              <dd className="m-0 font-medium capitalize text-ods-navy">{chk.service}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">Payment option</dt>
              <dd className="m-0 font-medium text-ods-navy" data-testid="mock-checkout-option">
                {optionLabel}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ods-slate">Amount</dt>
              <dd className="m-0 text-ods-navy tabular-nums">{money(Number(chk.base_amount_cents), cur)}</dd>
            </div>
            {Number(chk.surcharge_cents) > 0 ? (
              <div className="flex justify-between gap-4" data-testid="mock-checkout-surcharge">
                <dt className="text-ods-slate">Card / aggregator surcharge</dt>
                <dd className="m-0 text-ods-navy tabular-nums">{money(Number(chk.surcharge_cents), cur)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-4 border-t border-ods-line pt-2.5 text-ods-body font-semibold">
              <dt className="text-ods-navy">Total to authorize</dt>
              <dd className="m-0 text-ods-navy tabular-nums" data-testid="mock-checkout-total">
                {money(Number(chk.total_amount_cents), cur)}
              </dd>
            </div>
          </dl>

          <OdsMockCheckoutClient
            checkoutId={chk.id}
            totalFormatted={money(Number(chk.total_amount_cents), cur)}
            paymentOptionLabel={optionLabel}
            methodKind={chk.method_kind}
            initialStatus={chk.status}
            returnUrl={returnUrl}
          />
        </Card>
      </div>
    </Container>
  );
}

export default function OdsMockCheckoutPage(props: { params: Promise<{ id: string }> }) {
  return (
    <Suspense
      fallback={
        <div className="bg-ods-canvas py-10" aria-busy="true">
          <Container className="max-w-xl">
            <Skeleton className="h-[380px] rounded-ods-card" />
          </Container>
        </div>
      }
    >
      <MockCheckoutContent {...props} />
    </Suspense>
  );
}

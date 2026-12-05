'use client';
// 298 · the merchant's private stock list: status in plain words, the quote, "Accept quote" → the stock purchase invoice.
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { DsBadge, DsButton, DsCard, DsLinkButton, DsNotice, type DsBadgeTone } from '@/components/dropship-ui';
import { COUNTRY_NAMES, fmtDate, money } from '@/lib/format';
import { POOL_STATUS_MERCHANT, poolStatusOf, type PoolStatus } from '@/lib/core/private-pools';
import { acceptPrivateQuoteAction } from './actions';

export type MerchantPool = {
  id: string; code: string; status: string; product: string | null; requestedQty: number | null; wantsBranding: boolean;
  targetMarket: string | null; unitCents: number | null; qty: number | null; freeDays: number | null; storageTerms: string | null;
  abandonment: string | null; quoteNote: string | null; freeUntil: string | null; createdAt: string;
  purchase: { totalCents: number; invoiceNumber: string | null; paidAt: string | null; titleAt: string | null } | null;
};

const TONE: Record<PoolStatus, DsBadgeTone> = {
  requested: 'neutral', quoted: 'warn', paid: 'info', in_production: 'info', stocked: 'ok', closing: 'warn', closed: 'neutral',
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">{label}</dt>
      <dd className="m-0 mt-0.5 text-[15px] text-ink">{children}</dd>
    </div>
  );
}

function PoolCard({ p }: { p: MerchantPool }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<string | null>(null);
  const st = poolStatusOf(p.status);
  // a quote waiting for internal approval is stored on the pool but stays 'requested': never shown until it is approved
  const quoted = st !== 'requested' && p.unitCents != null && p.qty != null;
  const total = quoted ? p.unitCents! * p.qty! : null;
  const invoiceIssued = Boolean(invoice || (p.purchase && !p.purchase.paidAt));
  const invoiceNo = invoice ?? p.purchase?.invoiceNumber ?? null;

  return (
    <DsCard
      testId={`private-pool-${p.code}`}
      title={<><span className="font-mono">{p.code}</span>{p.product ? ` · ${p.product}` : ''}</>}
      actions={<DsBadge tone={TONE[st]} testId={`private-pool-status-${p.code}`}>{POOL_STATUS_MERCHANT[st]}</DsBadge>}
    >
      <dl className="m-0 grid gap-4 sm:grid-cols-3">
        <Row label="Quantity">{((quoted ? p.qty : null) ?? p.requestedQty)?.toLocaleString('en-US') ?? '—'} units{!quoted ? ' (asked for)' : ''}</Row>
        <Row label="Your brand">{p.wantsBranding ? 'Yes' : 'No'}</Row>
        <Row label="Sells in">{p.targetMarket ? COUNTRY_NAMES[p.targetMarket] ?? p.targetMarket : '—'}</Row>
        {quoted ? (
          <>
            <Row label="Price per unit">{money(p.unitCents, 'USD')}</Row>
            <Row label="Total for the stock"><strong>{money(total, 'USD')}</strong></Row>
            <Row label="Free storage">
              {p.freeDays != null ? `${p.freeDays} days` : '—'}
              {p.freeUntil ? ` (until ${fmtDate(p.freeUntil)})` : p.freeDays != null ? ', from when the stock is counted in' : ''}
            </Row>
          </>
        ) : null}
      </dl>

      {quoted ? (
        <dl className="m-0 mt-4 grid gap-4">
          <Row label="Storage after the free period">{p.storageTerms ?? 'Charged per cubic metre per day at the rate in force.'}</Row>
          <Row label="If stock is left unsold">{p.abandonment ? <span className="whitespace-pre-line">{p.abandonment}</span> : '—'}</Row>
          {p.quoteNote ? <Row label="Note from us"><span className="whitespace-pre-line">{p.quoteNote}</span></Row> : null}
        </dl>
      ) : null}

      <div className="mt-4 flex flex-col gap-3">
        {st === 'requested' ? (
          <p className="m-0 text-[14px] text-muted">We are working out your price. You will get a notification when the quote is ready. Nothing is charged until you accept it and pay.</p>
        ) : null}

        {st === 'quoted' && !invoiceIssued ? (
          <div className="flex flex-wrap items-center gap-3">
            <DsButton
              testId={`private-accept-${p.code}`}
              loading={pending}
              disabled={pending}
              onClick={() => {
                setErr(null);
                start(async () => {
                  const r = await acceptPrivateQuoteAction(p.id);
                  if (r.ok) { setInvoice(r.invoiceNumber ?? 'issued'); router.refresh(); }
                  else setErr(r.error ?? 'Something went wrong.');
                });
              }}
            >
              Accept quote
            </DsButton>
            <span className="text-[13px] text-muted">Accepting issues the stock invoice for {money(total, 'USD')}. The stock becomes yours when it is paid.</span>
          </div>
        ) : null}

        {st === 'quoted' && invoiceIssued ? (
          <DsNotice
            tone="info"
            title={invoiceNo && invoiceNo !== 'issued' ? `Invoice ${invoiceNo} is ready to pay` : 'Your stock invoice is ready to pay'}
            action={<DsLinkButton href="/account/invoices" testId={`private-pay-${p.code}`}>Pay it from Invoices</DsLinkButton>}
            testId={`private-invoice-${p.code}`}
          >
            Once it is paid the stock is yours and we order it.
          </DsNotice>
        ) : null}

        {err ? <p role="alert" className="m-0 text-[14px] font-semibold text-error">{err}</p> : null}

        {p.purchase?.paidAt ? (
          <p className="m-0 text-[14px] text-muted">
            Paid on {fmtDate(p.purchase.paidAt)}{p.purchase.invoiceNumber ? ` (invoice ${p.purchase.invoiceNumber})` : ''}.
            {p.purchase.titleAt ? ` The stock has been yours since ${fmtDate(p.purchase.titleAt)}.` : ''}
          </p>
        ) : null}

        {st === 'paid' || st === 'in_production' ? (
          <p className="m-0 text-[14px] text-muted">We tell you when it is counted into our warehouse. Then it is listed in your catalogue, only for you.</p>
        ) : null}

        {st === 'stocked' || st === 'closing' ? (
          <div>
            <DsLinkButton href="/account/dropship/catalogue" variant="secondary" icon="search" testId={`private-catalogue-${p.code}`}>
              See it in your catalogue
            </DsLinkButton>
          </div>
        ) : null}
      </div>
    </DsCard>
  );
}

export function PrivateStockList({ rows }: { rows: MerchantPool[] }) {
  return (
    <div className="flex flex-col gap-4" data-testid="private-stock-list">
      {rows.map((p) => <PoolCard key={p.id} p={p} />)}
    </div>
  );
}

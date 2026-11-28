'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Box, Send, Tag } from 'lucide-react';
import { Card } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Icon } from '@octopus/ui/icon';
import { buttonClass } from '@octopus/ui/styles';
import { odsControlClass } from '@octopus/ui/form-utils';
import { cx } from '@octopus/ui/cx';
import { money } from '@/lib/format';

type Tier = { min_qty: number; unit_price_cents: number };

/**
 * Public ODS Product price calculator: follows Shop_ProductPage tier table + calculator layout
 * while preserving carton rounding, quick quantity chips, `?qty=` Request quote link,
 * and exact test IDs (`qty-input`, `qty-note`, `qty-chip`, `unit-price`, `subtotal`).
 */
export function OdsPublicPriceCalculator({
  productId,
  tiers,
  currency,
  unit,
  unitOne,
  moq,
  orderMultiple,
  rfqFee,
  sampleFee,
  feeCurrency,
  whatsapp,
  incoterm,
}: {
  productId: string;
  tiers: Tier[];
  currency: string;
  unit: string;
  unitOne: string;
  moq: number;
  orderMultiple?: number | null;
  rfqFee: number | null;
  sampleFee: number | null;
  feeCurrency?: string;
  whatsapp: string | null;
  incoterm: string | null;
}) {
  const fmt = (minor: number) => money(minor, currency);
  const fee = (minor: number) => money(minor, feeCurrency ?? currency);
  const sorted = [...tiers].sort((a, b) => a.min_qty - b.min_qty);
  const mult = orderMultiple && orderMultiple > 1 ? orderMultiple : null;
  const [qty, setQty] = useState(moq);
  const [text, setText] = useState(String(moq));
  const [note, setNote] = useState<string | null>(null);

  const typed = Math.floor(Number(text.replace(/[,\s]/g, '')));
  const live = Number.isFinite(typed) && typed > 0 ? typed : qty;
  const tier = sorted.reduce<Tier | undefined>((pick, t) => (live >= t.min_qty ? t : pick), undefined);
  const base = sorted[0]?.unit_price_cents ?? 0;
  const fq = (n: number) => `${n.toLocaleString('en-US')} ${unit}`;
  const quick = [...new Set([moq, ...sorted.map((t) => t.min_qty)].filter((n) => n >= moq))].sort((a, b) => a - b);

  const set = (n: number) => {
    setQty(n);
    setText(String(n));
    setNote(null);
  };

  const commit = () => {
    const msgs: string[] = [];
    let n = Number.isFinite(typed) && typed > 0 ? typed : moq;
    if (n < moq) {
      n = moq;
      msgs.push(`Minimum order is ${fq(moq)}`);
    }
    if (mult && n > moq && n % mult) {
      const up = Math.ceil(n / mult) * mult;
      msgs.push(`Rounded up to ${fq(up)} (full cartons of ${mult.toLocaleString('en-US')})`);
      n = up;
    }
    setQty(n);
    setText(String(n));
    setNote(msgs.length ? msgs.join('. ') : null);
  };

  return (
    <div className="flex flex-col gap-4">
      <Card
        title={
          <span className="inline-flex items-center gap-2">
            <Icon icon={Tag} size="sm" className="text-ods-blue" />
            Price by quantity
          </span>
        }
        description={`${currency} per ${unitOne} · MOQ ${moq.toLocaleString('en-US')} ${unit}`}
        headingLevel={2}
        bodyClassName="p-0"
      >
        {sorted.length ? (
          <div className="overflow-x-auto" role="region" aria-label="Price by quantity" tabIndex={0}>
            <table className="w-full border-collapse text-ods-body" data-testid="price-tiers">
              <thead>
                <tr className="bg-ods-canvas text-ods-small text-ods-slate">
                  <th scope="col" className="px-4 py-2 text-start font-semibold">
                    Quantity
                  </th>
                  <th scope="col" className="px-4 py-2 text-start font-semibold">
                    Price per {unitOne}
                  </th>
                  <th scope="col" className="px-4 py-2 text-end font-semibold">
                    Tier
                  </th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((t, i) => {
                  const next = sorted[i + 1];
                  const on = tier === t;
                  const save = base && i > 0 ? Math.round((1 - t.unit_price_cents / base) * 100) : 0;
                  return (
                    <tr key={t.min_qty} className={on ? 'bg-ods-blue-tint font-semibold' : 'border-t border-ods-line'} aria-current={on ? 'true' : undefined}>
                      <td className="px-4 py-2.5 tabular-nums">
                        <button
                          type="button"
                          onClick={() => set(Math.max(moq, t.min_qty))}
                          className="min-h-11 text-start font-semibold text-ods-navy underline-offset-4 hover:underline ods-tablet:min-h-0"
                        >
                          {t.min_qty.toLocaleString('en-US')}
                          {next ? `–${(next.min_qty - 1).toLocaleString('en-US')}` : '+'} {unit}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-ods-navy">{fmt(t.unit_price_cents)}</td>
                      <td className="px-4 py-2.5 text-end text-ods-small">
                        {i === 0 ? <span className="text-ods-slate">Base price</span> : <span className="font-semibold text-ods-success">Save {save}%</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="m-0 px-ods-pad-card pb-ods-pad-card text-ods-body text-ods-slate" data-testid="price-on-request">
            Price on request — send an RFQ for a quote.
          </p>
        )}
      </Card>

      <Card
        title={
          <span className="inline-flex items-center gap-2">
            <Icon icon={Tag} size="sm" className="text-ods-blue" />
            Price for your quantity
          </span>
        }
        headingLevel={2}
        data-testid="price-calculator"
      >
        <div className="flex flex-col gap-4">
          <Field id="qty" label={`Quantity (${unit})`}>
            <input
              id="qty"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              value={text}
              data-testid="qty-input"
              onChange={(e) => setText(e.target.value.replace(/[^0-9,]/g, ''))}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commit();
                }
              }}
              aria-describedby="qty-note"
              className={odsControlClass('h-ods-control text-center font-semibold tabular-nums')}
            />
          </Field>

          <p
            id="qty-note"
            className={cx('m-0 text-ods-small', note ? 'font-medium text-ods-danger' : 'text-ods-slate')}
            role={note ? 'alert' : undefined}
            data-testid="qty-note"
          >
            {note ?? `Minimum ${fq(moq)}${mult ? ` · packed ${mult.toLocaleString('en-US')} per carton` : ''}`}
          </p>

          {quick.length > 0 ? (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Quick quantities">
              {quick.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => set(n)}
                  aria-pressed={qty === n}
                  data-testid="qty-chip"
                  className={cx(
                    'inline-flex min-h-11 items-center rounded-ods-pill border px-3 text-ods-small font-semibold ods-tablet:min-h-[calc(var(--ods-control-h)-8px)]',
                    qty === n
                      ? 'border-ods-navy bg-ods-navy text-white'
                      : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-navy',
                  )}
                >
                  {fq(n)}
                </button>
              ))}
            </div>
          ) : null}

          <dl className="m-0 flex flex-col gap-2 rounded-ods-control bg-ods-canvas px-4 py-3" aria-live="polite">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-ods-small text-ods-slate">Your unit price</dt>
              <dd className="m-0 font-bold text-ods-navy tabular-nums">
                <span data-testid="unit-price">{tier ? `${fmt(tier.unit_price_cents)} / ${unitOne}` : '—'}</span>
              </dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-ods-line pt-2">
              <dt className="text-ods-small text-ods-slate">Estimated subtotal (excl. freight{incoterm ? `, ${incoterm}` : ''})</dt>
              <dd className="m-0 text-ods-h2 font-bold text-ods-navy tabular-nums">
                <span data-testid="subtotal">{tier ? fmt(tier.unit_price_cents * live) : '—'}</span>
              </dd>
            </div>
          </dl>

          <div className="grid gap-3 ods-tablet:grid-cols-2" data-testid="product-actions">
            <Link href={`/request/sourcing?product=${productId}&qty=${qty}`} className={buttonClass('primary', 'md', true)}>
              <Icon icon={Send} />
              <span>Request quote</span>
            </Link>
            <Link href={`/request/sample?product=${productId}`} className={buttonClass('secondary', 'md', true)}>
              <Icon icon={Box} />
              <span>Request sample</span>
            </Link>
            {whatsapp ? (
              <a href={whatsapp} target="_blank" rel="noopener noreferrer" className={cx(buttonClass('secondary', 'md', true), 'ods-tablet:col-span-2')}>
                <span>Enquire on WhatsApp</span>
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null}
          </div>

          <p className="m-0 text-center text-ods-small text-ods-slate">
            RFQ fee <span className="font-semibold text-ods-navy tabular-nums">{rfqFee ? fee(rfqFee) : 'free'}</span> per request
            {sampleFee != null ? (
              <>
                {' '}
                · Sample <span className="font-semibold text-ods-navy tabular-nums">{fee(sampleFee)}</span> + shipping
              </>
            ) : null}
          </p>
        </div>
      </Card>
    </div>
  );
}

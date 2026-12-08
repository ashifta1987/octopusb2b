'use client';
// ODS T9 · Warehouse OS Client invoices monthly run screen (Part B).
import Link from 'next/link';
import { Eye, Send } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { actionClass } from '@octopus/ui/actions';
import { issueInvoiceAction } from '@/app/office/warehouse/w6-actions';
import { fmtDate, usd } from '@/lib/format';
import {
  KIND_LABEL,
  PLAN_LABEL,
  docStatus,
  fmtQty,
  monthLabel,
  refText,
  staffRefHref,
  unbilledText,
  unitWord,
  type ChargeRef,
  type InvoiceBoard,
  type InvoicePreview,
  type IssuedLine,
  type PreviewLine,
} from '@/lib/warehouse-w6';
import { whToneFromLegacy } from '../_lib/wh-core';
import { InlineNotice } from '../../_components/sales-bits';
import { KeyValueList, WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';

function Refs({ refs, testId }: { refs: ChargeRef[]; testId: string }) {
  if (!refs.length) return null;
  return (
    <details className="mt-1" data-testid={testId}>
      <summary className="inline-flex min-h-8 cursor-pointer items-center text-ods-small font-semibold text-ods-info underline underline-offset-2">
        What is behind this line ({refs.length})
      </summary>
      <ul className="m-0 mt-1 flex flex-col gap-1 pl-4 text-ods-small">
        {refs.map((r, i) => {
          const t = refText(r);
          const href = staffRefHref(r);
          return (
            <li key={`${r.type}-${r.id}-${i}`}>
              {href ? <WhInlineLink href={href}>{t.label}</WhInlineLink> : <span>{t.label}</span>}
              <span className="text-ods-slate"> · {t.detail}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function LineRow({ l, i }: { l: PreviewLine | IssuedLine; i: number }) {
  const status = 'status' in l ? l.status : 'billable';
  const not = unbilledText(status);

  return (
    <tr data-testid={`wh-inv-line-${i}`} data-kind={l.kind} data-status={status}>
      <td>
        <div className="font-semibold text-ods-navy">{KIND_LABEL[l.kind]}</div>
        <div className="text-ods-small text-ods-slate">{l.description}</div>
        {l.rate_version != null ? (
          <div className="text-ods-small text-ods-slate">Rates version {l.rate_version}</div>
        ) : null}
        <Refs refs={l.refs} testId={`wh-inv-refs-${i}`} />
      </td>
      <td className="whitespace-nowrap tabular-nums">
        {l.qty == null ? '—' : `${fmtQty(l.qty)} ${unitWord(l.unit_label, Number(l.qty))}`}
      </td>
      <td className="whitespace-nowrap tabular-nums">{l.unit_cents == null ? '—' : usd(Number(l.unit_cents))}</td>
      <td className="whitespace-nowrap font-semibold tabular-nums" data-testid={`wh-inv-amount-${i}`}>
        {not ? (
          <WhStatus tone={status === 'not_set' ? 'warning' : 'neutral'}>{not}</WhStatus>
        ) : (
          usd(Number(l.amount_cents))
        )}
      </td>
    </tr>
  );
}

function Preview({ p, month, canIssue }: { p: InvoicePreview; month: string; canIssue: boolean }) {
  const issue = useRun();
  const inv = p.invoice;
  const why = !canIssue
    ? 'Only Finance can issue invoices.'
    : !p.month_closed
      ? 'The month is not over yet (China time).'
      : p.total_cents <= 0
        ? 'Nothing to bill this month.'
        : null;
  const min = p.minimum;

  return (
    <WhPanel
      testId="wh-inv-preview"
      title={`${p.client ?? 'Client'} · ${monthLabel(month)}`}
      subtitle={`${PLAN_LABEL[p.plan] ?? p.plan} plan · ${p.client_status}. Each charge uses the rate version in effect when it happened.`}
      actions={
        inv ? (
          <span className="flex items-center gap-2" data-testid="wh-inv-issued">
            <span className="font-mono font-semibold text-ods-navy">{inv.number}</span>
            <WhStatus tone={whToneFromLegacy(docStatus(inv.status).tone)}>{docStatus(inv.status).label}</WhStatus>
          </span>
        ) : (
          <Button
            data-testid="wh-inv-issue"
            intent="create"
            appearance="solid"
            iconStart={Send}
            size="sm"
            loading={issue.pending}
            disabled={Boolean(why) || issue.pending}
            disabledReason={why ?? undefined}
            onClick={() => {
              // Keeps browser confirm dialog contract expected by w6-warehouse.spec.ts
              if (!window.confirm(`Issue the ${monthLabel(month)} invoice of ${usd(p.total_cents)} to ${p.client ?? 'this client'}?`)) return;
              issue.run(() => issueInvoiceAction({ orgId: p.org_id, month }));
            }}
          >
            Issue invoice
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <MsgLine msg={issue.msg} testId="wh-inv-msg" />
        {inv ? (
          <p className="m-0 text-ods-small text-ods-slate">
            Issued {fmtDate(inv.issued_at)}{inv.issued_by ? ` by ${inv.issued_by}` : ''} · paid {usd(inv.paid_cents)} of{' '}
            {usd(inv.amount_cents)}
            {inv.tax_invoice ? ` · tax invoice ${inv.tax_invoice.number}` : ''}. The issued lines are below; the live preview follows.
          </p>
        ) : null}

        {inv ? (
          <WhScrollRegion label="Issued invoice lines">
            <table className="ds-tbl min-w-[640px]" data-testid="wh-inv-issued-lines">
              <thead>
                <tr>
                  <th scope="col">Issued line</th>
                  <th scope="col">Quantity</th>
                  <th scope="col">Unit price</th>
                  <th scope="col">Amount</th>
                </tr>
              </thead>
              <tbody>
                {inv.lines.map((l, i) => (
                  <LineRow key={l.id} l={l} i={1000 + i} />
                ))}
              </tbody>
            </table>
          </WhScrollRegion>
        ) : null}

        {p.lines.length === 0 ? (
          <EmptyState
            title="No charges this month"
            description="Nothing was received, stored, shipped, packed with charged materials or returned for this client in this month."
            headingLevel={3}
          />
        ) : (
          <WhScrollRegion label="Charges">
            <table className="ds-tbl min-w-[640px]">
              <thead>
                <tr>
                  <th scope="col">Charge</th>
                  <th scope="col">Quantity</th>
                  <th scope="col">Unit price</th>
                  <th scope="col">Amount</th>
                </tr>
              </thead>
              <tbody>
                {p.lines.map((l, i) => (
                  <LineRow key={i} l={l} i={i} />
                ))}
              </tbody>
            </table>
          </WhScrollRegion>
        )}

        <div className="ml-auto w-full max-w-[420px]">
          <KeyValueList
            rows={[
              { label: 'Charges', value: <span className="font-mono">{usd(p.subtotal_cents)}</span> },
              {
                label: 'Monthly minimum',
                value: (
                  <span className="font-mono" data-testid="wh-inv-minimum">
                    {min.status === 'not_set' ? 'Not set' : `${usd(min.cents)}${min.applies ? '' : ' (does not apply)'}`}
                  </span>
                ),
              },
              ...(p.topup_cents > 0
                ? [{ label: 'Top-up to the minimum', value: <span className="font-mono">{usd(p.topup_cents)}</span> }]
                : []),
              {
                label: 'Total',
                value: (
                  <strong className="font-mono text-ods-navy" data-testid="wh-inv-total">
                    {usd(p.total_cents)}
                  </strong>
                ),
              },
            ]}
          />
        </div>

        {p.unbilled_count > 0 ? (
          <InlineNotice tone="warning" role="status" testId="wh-inv-unbilled">
            {p.unbilled_count} line{p.unbilled_count === 1 ? ' is' : 's are'} not charged because the fee is not set or the quantity is not measured. Set the fee in Rates (two people approve it) — it applies from then on, not to this month.
          </InlineNotice>
        ) : null}
      </div>
    </WhPanel>
  );
}

export function InvoicesScreen({ board, preview, previewError, month, canIssue, basePath = '/office/warehouse/invoices' }: {
  board: InvoiceBoard;
  preview: InvoicePreview | null;
  previewError: string | null;
  month: string;
  canIssue: boolean;
  basePath?: string;
}) {
  const ym = month.slice(0, 7);

  return (
    <div className="grid min-w-0 gap-4">
      {!board.month_closed ? (
        <InlineNotice tone="info" role="status" testId="wh-inv-open-month">
          {monthLabel(month)} is not over yet: the numbers below are a running preview. Invoices are issued from the first day of the next month (China time).
        </InlineNotice>
      ) : null}

      <WhPanel
        testId="wh-inv-board"
        title="Clients"
        subtitle="Totals are previews until an invoice is issued. Open a client to see every line and what is behind it."
        noPadding
      >
        <WhScrollRegion label="Client invoice summary">
          <table className="ds-tbl min-w-[760px]">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Plan</th>
                <th scope="col">Charges</th>
                <th scope="col">Minimum top-up</th>
                <th scope="col">Total</th>
                <th scope="col">Not charged</th>
                <th scope="col">Invoice</th>
                <th scope="col"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody>
              {board.clients.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    <EmptyState
                      title="No 3PL clients yet"
                      description="Approved clients appear here (Clients and applications)."
                      headingLevel={3}
                    />
                  </td>
                </tr>
              ) : (
                board.clients.map((c) => {
                  const selected = preview?.org_id === c.org_id;
                  return (
                    <tr
                      key={c.org_id}
                      data-testid={`wh-inv-row-${c.org_id}`}
                      className={selected ? 'bg-ods-blue-tint' : undefined}
                    >
                      <td className="font-semibold text-ods-navy">{c.name}</td>
                      <td>
                        {PLAN_LABEL[c.plan] ?? c.plan}
                        {c.status !== 'active' ? ` · ${c.status}` : ''}
                      </td>
                      <td className="tabular-nums">{usd(c.subtotal_cents)}</td>
                      <td className="tabular-nums">{c.topup_cents > 0 ? usd(c.topup_cents) : '—'}</td>
                      <td className="font-semibold tabular-nums text-ods-navy">{usd(c.total_cents)}</td>
                      <td>
                        {c.unbilled_count > 0 ? (
                          <WhStatus tone="warning">
                            {c.unbilled_count} line{c.unbilled_count === 1 ? '' : 's'}
                          </WhStatus>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {c.invoice ? (
                          <span className="whitespace-nowrap">
                            <span className="font-mono">{c.invoice.number}</span> · {docStatus(c.invoice.status).label}
                          </span>
                        ) : (
                          'Not issued'
                        )}
                      </td>
                      <td>
                        <Link
                          href={`${basePath}?month=${ym}&org=${c.org_id}`}
                          className={actionClass('secondary', 'soft', 'sm')}
                          data-testid={`wh-inv-open-${c.org_id}`}
                        >
                          <Eye className="act-i" aria-hidden="true" />
                          Open<span className="sr-only"> {c.name}</span>
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </WhScrollRegion>
      </WhPanel>

      {previewError ? (
        <InlineNotice tone="danger" role="alert">
          The preview could not be loaded. Reload the page.
        </InlineNotice>
      ) : null}

      {preview ? (
        <Preview key={`${preview.org_id}-${month}`} p={preview} month={month} canIssue={canIssue && board.can_issue} />
      ) : null}
    </div>
  );
}

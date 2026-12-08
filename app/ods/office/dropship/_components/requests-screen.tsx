'use client';
// ODS T9 · Dropship product requests queue and landed quote (StaffRequests.html).
import { useMemo, useState, useTransition } from 'react';
import { CircleX, FileOutput, Save, Send, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { FilterPills } from '@octopus/ui/components/filter-pills';
import { Input, Select } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { buttonClass } from '@octopus/ui/styles';
import { fmtDate, money } from '@/lib/format';
import { declineDropshipRequestAction, quoteDropshipRequestAction } from '@/app/office/dropship/requests/actions';
import type { StaffDropshipRequest } from '@/app/office/dropship/requests/requests-staff-client';
import {
  REQUEST_BUCKET_LABEL,
  REQUEST_BUCKET_TONE,
  countryName,
  notesFromRequestDetails,
  requestBucketOf,
  waitingDuration,
  type RequestBucket,
} from '../_lib/dropship-core';
import { DsFeedback, DsInlineLink, DsScrollRegion, KeyValueList, SalesPageHead } from './ds-ods-ui';

const OPEN = new Set(['submitted', 'assigned', 'quoting', 'quoted']);
const BUCKETS = Object.keys(REQUEST_BUCKET_LABEL) as RequestBucket[];

function RequestDetail({
  r,
  canEdit,
  canSeeSourcing,
  processingCents,
  fixture = false,
}: {
  r: StaffDropshipRequest;
  canEdit: boolean;
  canSeeSourcing: boolean;
  processingCents: number | null;
  fixture?: boolean;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const countries = (r.ship_to_countries?.length ? r.ship_to_countries : []).map((c) => c.trim().toUpperCase());
  const notes = notesFromRequestDetails(r.details);
  const open = OPEN.has(r.rfq_status);

  const say = (res: { ok: boolean; message?: string; error?: string }) =>
    setMsg({ ok: res.ok, text: res.ok ? res.message ?? 'Done.' : res.error ?? 'Something went wrong.' });

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid={`request-detail-${r.rfq_code}`}>
      <Panel title="Request details" headingLevel={3}>
        <KeyValueList
          columns={1}
          rows={[
            ['Merchant', `${r.org_name}${r.org_kyc_status === 'verified' ? ' · verified' : r.org_kyc_status ? ` · KYC ${r.org_kyc_status.replace(/_/g, ' ')}` : ''}`],
            ['Link they sent', r.product_link ? <DsInlineLink href={r.product_link} target="_blank" rel="noopener noreferrer nofollow" className="break-all">{r.product_link}</DsInlineLink> : '—'],
            ['Notes', notes ? <span className="whitespace-pre-line">{notes}</span> : '—'],
            ['Sourcing request', <span key="rfq"><span className="font-mono">{r.rfq_code}</span> · {r.merchant_label ?? r.rfq_status}</span>],
          ]}
        />
      </Panel>

      {canSeeSourcing ? (
        <Panel title="Sourcing match (staff with cost permission only)" headingLevel={3} data-testid="request-sourcing-match">
          <p className="m-0 text-ods-small text-ods-slate">
            Supplier, Sourcing model no. and purchase cost are kept on the Sourcing request.{' '}
            <DsInlineLink href={fixture ? '#rfq' : `/office/rfqs/${r.rfq_id}`}>Open {r.rfq_code} in Sourcing</DsInlineLink>
          </p>
        </Panel>
      ) : null}

      <Panel title="Landed quote for the merchant" headingLevel={3} bodyClassName="p-0" data-testid="request-landed-quote">
        <DsScrollRegion label="Landed quote breakdown">
          <table className="ds-tbl min-w-[560px]">
            <thead>
              <tr>
                <th scope="col">Country</th>
                <th scope="col">Product</th>
                <th scope="col" className="text-end">Processing</th>
                <th scope="col">Shipping</th>
                <th scope="col" className="text-end">Landed</th>
              </tr>
            </thead>
            <tbody>
              {countries.length === 0 ? (
                <tr><td colSpan={5} className="text-ods-slate">The merchant didn&apos;t choose countries.</td></tr>
              ) : (
                countries.map((c) => (
                  <tr key={c}>
                    <td className="font-medium text-ods-navy">{countryName(c)}</td>
                    <td className="text-ods-slate">After the product is set up</td>
                    <td className="num font-mono">{processingCents != null ? money(processingCents, 'USD') : 'Not set'}</td>
                    <td className="text-ods-slate">Needs weight and box size</td>
                    <td className="num font-mono font-semibold text-ods-navy">
                      {r.quoted_country === c && r.quoted_landed_cents != null ? money(r.quoted_landed_cents, 'USD') : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DsScrollRegion>
        <p className="m-0 border-t border-ods-line px-ods-pad-card py-2.5 text-ods-small text-ods-slate">
          The quote sent is one landed price per unit for one country. The full breakdown comes from the quote engine once the private product has weight, box size and a verified HS code.
        </p>
      </Panel>

      {canEdit && open ? (
        <Panel title="Send quote" headingLevel={3}>
          <form
            className="flex flex-wrap items-end gap-3"
            data-testid={`quote-form-${r.rfq_code}`}
            onSubmit={(e) => {
              e.preventDefault();
              if (fixture) {
                say({ ok: true, message: `Quote saved for ${r.rfq_code} (sample — nothing saved).` });
                return;
              }
              const fd = new FormData(e.currentTarget);
              start(async () => say(await quoteDropshipRequestAction(fd)));
            }}
          >
            <input type="hidden" name="rfq_id" value={r.rfq_id} />
            <Field label="Landed price per unit (US$)" required className="min-w-[180px]">
              <Input
                name="landed"
                inputMode="decimal"
                placeholder="18.50"
                defaultValue={r.quoted_landed_cents != null ? (r.quoted_landed_cents / 100).toFixed(2) : ''}
              />
            </Field>
            <Field label="Country" required className="min-w-[160px]">
              <Select name="country" defaultValue={r.quoted_country ?? countries[0] ?? ''}>
                {countries.length === 0 ? <option value="">Choose</option> : null}
                {countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
              </Select>
            </Field>
            <Button
              type="submit"
              size="sm"
              intent={r.rfq_status === 'quoted' ? 'success' : 'create'}
              appearance="solid"
              iconStart={r.rfq_status === 'quoted' ? Save : Send}
              loading={pending}
              disabled={countries.length === 0}
              disabledReason={countries.length === 0 ? 'The request has no country' : undefined}
            >
              {r.rfq_status === 'quoted' ? 'Update quote' : 'Send quote'}
            </Button>
          </form>
          <p className="m-0 mt-2 text-ods-small text-ods-slate">No supplier names or costs are sent to the merchant.</p>

          <div className="mt-3 border-t border-ods-line pt-3">
            {declining ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (fixture) {
                    say({ ok: true, message: `${r.rfq_code} declined (sample).` });
                    setDeclining(false);
                    return;
                  }
                  start(async () => {
                    const res = await declineDropshipRequestAction(r.rfq_id, reason);
                    say(res);
                    if (res.ok) setDeclining(false);
                  });
                }}
              >
                <Field label="Why is it declined?" required className="min-w-[220px] flex-1">
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
                </Field>
                <Button type="submit" variant="danger" intent="destructive" appearance="solid" iconStart={CircleX} size="sm" loading={pending} disabled={!reason.trim()} disabledReason={!reason.trim() ? 'Enter a reason' : undefined}>
                  Decline request
                </Button>
                <Button variant="link" intent="secondary" appearance="outline" iconStart={X} size="sm" onClick={() => setDeclining(false)}>Cancel</Button>
              </form>
            ) : (
              <Button variant="secondary" intent="destructive" appearance="outline" iconStart={CircleX} size="sm" data-testid={`decline-${r.rfq_code}`} onClick={() => { setDeclining(true); setReason(''); }}>
                Decline request
              </Button>
            )}
          </div>
        </Panel>
      ) : (
        <p className="m-0 text-ods-small text-ods-slate">
          {!open ? (
            r.created_dropship_product_id ? (
              <>
                Accepted: <DsInlineLink href={fixture ? '#private' : `/office/dropship/${r.created_dropship_product_id}`}>open the private product</DsInlineLink> (only this merchant can see it).
              </>
            ) : (
              'Closed. No quote needed.'
            )
          ) : (
            'Support can view requests but can\u2019t send quotes.'
          )}
        </p>
      )}

      <DsFeedback msg={msg} />
    </div>
  );
}

export function RequestsScreen({
  rows,
  canEdit,
  canSeeSourcing,
  processingCents,
  fixture = false,
}: {
  rows: StaffDropshipRequest[];
  canEdit: boolean;
  canSeeSourcing: boolean;
  processingCents: number | null;
  fixture?: boolean;
}) {
  const [bucket, setBucket] = useState<RequestBucket>(
    () => BUCKETS.find((b) => rows.some((r) => requestBucketOf(r.rfq_status) === b)) ?? 'new',
  );
  const [selected, setSelected] = useState<string | null>(null);

  const counts = useMemo(() => {
    const c: Record<RequestBucket, number> = { new: 0, quoting: 0, quoted: 0, accepted: 0, declined: 0, closed: 0 };
    for (const r of rows) c[requestBucketOf(r.rfq_status)] += 1;
    return c;
  }, [rows]);

  const shown = rows.filter((r) => requestBucketOf(r.rfq_status) === bucket);
  const current = rows.find((r) => r.rfq_id === selected) ?? shown[0] ?? null;

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-dropship-requests-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Product requests' }]}
        title="Product requests"
        subtitle="Requests from Dropship merchants. Quote a landed cost; an accepted quote becomes a product only that merchant can see."
        actions={
          rows.length > 0 ? (
            <a className={buttonClass('secondary', 'sm', false, 'utility', 'outline')} href="/office/dropship/requests/export" download>
              <FileOutput className="act-i" aria-hidden="true" />
              Export
            </a>
          ) : undefined
        }
      />

      <KpiStrip
        variant="strip"
        label="Product request counts"
        items={[
          { label: 'Total requests', value: rows.length },
          { label: 'New', value: counts.new },
          { label: 'Quoting', value: counts.quoting },
          { label: 'Quoted', value: counts.quoted },
          { label: 'Accepted', value: counts.accepted },
        ]}
      />

      {rows.length === 0 ? (
        <Panel>
          <EmptyState
            title="No product requests yet"
            description="When a merchant asks us to source a product, the request appears here with its RFQ code."
            headingLevel={2}
          />
        </Panel>
      ) : (
        <>
          <FilterPills
            label="Filter requests"
            mode="single"
            allowEmpty={false}
            value={[bucket]}
            onChange={(ids) => {
              setBucket((ids[0] as RequestBucket) ?? 'new');
              setSelected(null);
            }}
            resultText={`${shown.length} ${REQUEST_BUCKET_LABEL[bucket].toLowerCase()} request${shown.length === 1 ? '' : 's'}`}
            items={BUCKETS.map((b) => ({
              id: b,
              label: REQUEST_BUCKET_LABEL[b],
              count: counts[b] || undefined,
              testId: `request-filter-${b}`,
            }))}
          />

          <div className="grid min-w-0 items-start gap-ods-gap ods-desktop:grid-cols-[1.35fr_1fr]">
            <Panel title="Requests" headingLevel={2} bodyClassName="p-0">
              {shown.length === 0 ? (
                <EmptyState
                  title={`No ${REQUEST_BUCKET_LABEL[bucket].toLowerCase()} requests`}
                  description="Choose another filter."
                  headingLevel={3}
                />
              ) : (
                <DsScrollRegion label="Product requests">
                  <table className="ds-tbl min-w-[780px]" data-testid="staff-dropship-requests-table">
                    <thead>
                      <tr>
                        <th scope="col">Request</th>
                        <th scope="col">Merchant</th>
                        <th scope="col">Product</th>
                        <th scope="col" className="text-end">Target landed</th>
                        <th scope="col">Countries</th>
                        <th scope="col">Orders / month</th>
                        <th scope="col">Own brand</th>
                        <th scope="col">Waiting</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((r) => {
                        const isCurrent = current?.rfq_id === r.rfq_id;
                        const b = requestBucketOf(r.rfq_status);
                        return (
                          <tr
                            key={r.rfq_id}
                            data-testid={`staff-request-row-${r.rfq_code}`}
                            aria-selected={isCurrent}
                            className={isCurrent ? 'bg-ods-blue-tint' : undefined}
                          >
                            <td>
                              <button
                                type="button"
                                className="min-h-ods-control cursor-pointer border-0 bg-transparent p-0 font-mono font-semibold text-ods-info underline"
                                onClick={() => setSelected(r.rfq_id)}
                                aria-label={`Open ${r.rfq_code}`}
                              >
                                {r.rfq_code}
                              </button>
                              <div>
                                <StatusPill tone={REQUEST_BUCKET_TONE[b]}>{r.merchant_label ?? r.rfq_status}</StatusPill>
                              </div>
                            </td>
                            <td>{r.org_name}</td>
                            <td className="font-medium text-ods-navy">{r.title}</td>
                            <td className="num font-mono">
                              {r.target_landed_cents != null ? money(r.target_landed_cents, 'USD') : '—'}
                            </td>
                            <td>{(r.ship_to_countries ?? []).map((c) => countryName(c)).join(', ') || '—'}</td>
                            <td>{r.monthly_volume_band ?? '—'}</td>
                            <td>{r.wants_brand ? 'Yes' : 'No'}</td>
                            <td>{OPEN.has(r.rfq_status) ? waitingDuration(r.created_at) : fmtDate(r.updated_at ?? r.created_at)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DsScrollRegion>
              )}
            </Panel>

            <div className="min-w-0">
              {current && (current.rfq_id === selected || requestBucketOf(current.rfq_status) === bucket) ? (
                <div className="grid gap-2">
                  <h2 className="m-0 text-ods-h2 font-bold text-ods-navy">
                    <span className="font-mono">{current.rfq_code}</span> · {current.title}
                  </h2>
                  <RequestDetail
                    key={current.rfq_id}
                    r={current}
                    canEdit={canEdit}
                    canSeeSourcing={canSeeSourcing}
                    processingCents={processingCents}
                    fixture={fixture}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

'use client';
// ODS T9 · Supplier submissions approval screen.
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, CircleX, RotateCcw, Save } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { FilterPills } from '@octopus/ui/components/filter-pills';
import { Input, Textarea } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { SUBMISSION_KIND, SUBMISSION_STATUS, fmtDay, usd } from '@/lib/dropship-ds14-shared';
import type { ApprovalDetail, ApprovalsPage, ProductPayload } from '@/lib/dropship-ds14';
import { decideApprovalAction, saveRulesAction } from '@/app/office/dropship/ds14-actions';
import { dsToneFromLegacy } from '../_lib/dropship-core';
import { DsFeedback, DsInlineLink, DsScrollRegion, SalesPageHead } from './ds-ods-ui';

const TABS: [string, string, keyof ApprovalsPage['counts']][] = [
  ['review', 'To review', 'review'],
  ['changes', 'Changes asked', 'changes'],
  ['approved', 'Approved', 'approved'],
  ['rejected', 'Rejected', 'rejected'],
];

const CHECKS: [string, string, keyof ApprovalDetail['auto'] | null][] = [
  ['images_clean', 'Images are clean (no watermark, logo or contact details)', 'images_present'],
  ['ids_unique', 'Model number and SKU are unique', 'ids_unique'],
  ['hs_ok', 'HS code is present and fits the description', 'hs_present'],
  ['size_ok', 'Weight and size look right', 'size_present'],
  ['flags_ok', 'Battery and liquid flags match the description', null],
  ['cost_ok', 'Cost and landed cost are filled in', null],
];

function Products({ list }: { list: ProductPayload[] }) {
  return (
    <div className="grid gap-3">
      {list.map((p, i) => (
        <div key={i} className="rounded-ods-control border border-ods-line p-3 text-ods-body" data-testid="approval-product">
          <div className="font-semibold text-ods-navy">
            {p.name} <span className="font-normal text-ods-slate">· Model {p.supplier_sku}</span>
          </div>
          <dl className="m-0 mt-2 grid gap-x-6 gap-y-1 text-ods-small ods-tablet:grid-cols-2">
            <div><dt className="inline text-ods-slate">Variants: </dt><dd className="m-0 inline">{(p.variants ?? []).map((v) => `${v.option} (${usd(v.cost_cents)}, stock ${v.stock})`).join(', ') || '—'}</dd></div>
            <div><dt className="inline text-ods-slate">Package: </dt><dd className="m-0 inline">{p.package?.weight_g ?? 'Not set'} g · {p.package?.length_cm ?? '—'} x {p.package?.width_cm ?? '—'} x {p.package?.height_cm ?? '—'} cm</dd></div>
            <div><dt className="inline text-ods-slate">HS code: </dt><dd className="m-0 inline">{p.customs?.hs_code || 'Not set'} · origin {p.customs?.origin || '—'}</dd></div>
            <div><dt className="inline text-ods-slate">Flags: </dt><dd className="m-0 inline">battery {p.customs?.battery ? 'yes' : 'no'}, liquid {p.customs?.liquid ? 'yes' : 'no'}</dd></div>
            <div className="ods-tablet:col-span-2">
              <dt className="inline text-ods-slate">Images: </dt>
              <dd className="m-0 inline break-all">
                {(p.images ?? []).map((u, k) => (
                  <DsInlineLink key={k} href={u} target="_blank" rel="noopener noreferrer" className="me-2">
                    Image {k + 1}
                  </DsInlineLink>
                ))}
              </dd>
            </div>
          </dl>
        </div>
      ))}
    </div>
  );
}

export function ApprovalsScreen({
  tab,
  page,
  detail,
  canEdit,
  fixture = false,
}: {
  tab: string;
  page: ApprovalsPage;
  detail: ApprovalDetail | null;
  canEdit: boolean;
  fixture?: boolean;
}) {
  const router = useRouter();
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  const [auto, setAuto] = useState(page.rules.price_auto_pct == null ? '' : String(page.rules.price_auto_pct));
  const [days, setDays] = useState(page.rules.ship_within_days == null ? '' : String(page.rules.ship_within_days));
  const [cum, setCum] = useState(page.rules.price_cum_30d_pct == null ? '' : String(page.rules.price_cum_30d_pct));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const needsChecklist = detail && (detail.kind === 'new_product' || detail.kind === 'bulk_upload');
  const open = detail && detail.status === 'submitted';

  const decide = (action: 'approve' | 'changes' | 'reject') => {
    if (!detail) return;
    if (fixture) {
      setMsg({ ok: true, text: action === 'approve' ? 'Approved (sample).' : action === 'changes' ? 'Sent back to the supplier (sample).' : 'Rejected (sample).' });
      return;
    }
    start(async () => {
      const r = await decideApprovalAction(detail.id, action, note, checks);
      if (!r.ok) { setMsg({ ok: false, text: r.message }); return; }
      setMsg({
        ok: true,
        text: action === 'approve'
          ? r.data.product_ids.length
            ? `Approved. ${r.data.product_ids.length} draft product${r.data.product_ids.length === 1 ? '' : 's'} created in the catalog manager.`
            : 'Approved.'
          : action === 'changes'
            ? 'Sent back to the supplier.'
            : 'Rejected.',
      });
      router.push(`/office/dropship/approvals?tab=${tab}`);
      router.refresh();
    });
  };

  const saveRules = () => {
    if (fixture) {
      setMsg({ ok: true, text: 'Rules saved (sample).' });
      return;
    }
    start(async () => {
      const r = await saveRulesAction(auto.trim() === '' ? null : Number(auto), days.trim() === '' ? null : Number(days), cum.trim() === '' ? null : Number(cum));
      setMsg(r.ok ? { ok: true, text: 'Rules saved.' } : { ok: false, text: r.message });
      if (r.ok) router.refresh();
    });
  };

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-approvals-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Supplier approvals' }]}
        title="Supplier approvals"
        subtitle="Review products and changes sent by suppliers before merchants see them."
      />

      <KpiStrip
        variant="strip"
        label="Supplier submission counts"
        items={[
          { label: 'To review', value: page.counts.review },
          { label: 'Changes asked', value: page.counts.changes },
          { label: 'Approved', value: page.counts.approved },
          { label: 'Rejected', value: page.counts.rejected },
        ]}
      />

      <FilterPills
        label="Approval filters"
        mode="single"
        allowEmpty={false}
        value={[tab]}
        onChange={(ids) => {
          if (!fixture && ids[0]) router.push(`/office/dropship/approvals?tab=${ids[0]}`);
        }}
        items={TABS.map(([k, l, c]) => ({ id: k, label: l, count: page.counts[c] }))}
      />

      <Panel title="Supplier submissions" headingLevel={2} bodyClassName="p-0">
        {page.rows.length === 0 ? (
          <EmptyState title="Nothing here" description="When a supplier sends a product or a change it appears under To review." headingLevel={3} />
        ) : (
          <DsScrollRegion label="Supplier submissions">
            <table className="ds-tbl min-w-[640px]">
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Supplier</th>
                  <th scope="col">Type</th>
                  <th scope="col">Status</th>
                  <th scope="col"><span className="sr-only">Review</span></th>
                </tr>
              </thead>
              <tbody>
                {page.rows.map((r) => {
                  const st = SUBMISSION_STATUS[r.status] ?? { label: r.status, tone: 'neutral' as const };
                  return (
                    <tr key={r.id} data-testid="approval-row">
                      <td className="font-semibold text-ods-navy">{r.summary}</td>
                      <td>{r.supplier_code}<div className="text-ods-small text-ods-slate">{r.supplier_name}</div></td>
                      <td>{SUBMISSION_KIND[r.kind] ?? r.kind}{r.row_count ? ` (${r.row_count})` : ''}</td>
                      <td><StatusPill tone={dsToneFromLegacy(st.tone)}>{st.label}</StatusPill></td>
                      <td>
                        <DsInlineLink href={fixture ? '#review' : `/office/dropship/approvals?tab=${tab}&id=${r.id}`} className="text-ods-small">
                          Review<span className="sr-only"> {r.summary}</span>
                        </DsInlineLink>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
        )}
      </Panel>

      {detail ? (
        <Panel
          title={`Review: ${detail.summary}`}
          description={`${SUBMISSION_KIND[detail.kind]} from ${detail.supplier_code} · sent ${fmtDay(detail.created_at)}`}
          headingLevel={2}
          data-testid="approval-detail"
        >
          <div className="grid gap-3">
            {detail.kind === 'price_change' ? (
              <p className="m-0 text-ods-body">
                Cost change from <b>{usd(detail.payload.old_minor)}</b> to <b>{usd(detail.payload.new_minor)}</b> ({detail.payload.direction === 'decrease' ? '−' : '+'}{detail.payload.pct}%{detail.payload.cum_pct != null ? `; ${detail.payload.cum_pct}% over the last 30 days` : ''}). Approving applies it from today; prices already quoted to merchants and paid orders keep theirs, and merchants see the new landed cost only after your pricing rules run.
              </p>
            ) : null}
            {detail.kind === 'stock_update' ? (
              <p className="m-0 text-ods-body">Stock changed from {detail.payload.from_qty ?? '—'} to {detail.payload.to_qty ?? '—'}. Stock updates are approved automatically.</p>
            ) : null}
            {needsChecklist ? <Products list={detail.kind === 'bulk_upload' ? (detail.payload.products ?? []) : [detail.payload as ProductPayload]} /> : null}
            {detail.review_note ? <p className="m-0 text-ods-body"><b>Note to supplier:</b> {detail.review_note}</p> : null}
            {detail.product_ids.length > 0 ? (
              <p className="m-0 text-ods-body">
                Draft products:{' '}
                {detail.product_ids.map((id, i) => (
                  <DsInlineLink key={id} href={fixture ? '#draft' : `/office/dropship/${id}`} className="me-2">
                    Open draft {i + 1}
                  </DsInlineLink>
                ))}
                Link each variant to its Sourcing supplier product, then publish with the checklist.
              </p>
            ) : null}
            {open && canEdit ? (
              <div className="grid gap-3 border-t border-ods-line pt-3">
                {needsChecklist ? (
                  <fieldset className="m-0 border-0 p-0">
                    <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Checklist</legend>
                    <div className="grid gap-1">
                      {CHECKS.map(([k, l, a]) => (
                        <Checkbox
                          key={k}
                          label={
                            <>
                              {l}
                              {a ? (
                                <span className="ms-2 text-ods-small text-ods-slate">
                                  {detail.auto[a] ? '(automatic check passed)' : '(automatic check found a problem)'}
                                </span>
                              ) : null}
                            </>
                          }
                          checked={!!checks[k]}
                          onCheckedChange={(ch) => setChecks((c) => ({ ...c, [k]: ch }))}
                        />
                      ))}
                    </div>
                  </fieldset>
                ) : null}
                <Field label="Note to supplier" hint="Needed to ask for changes or to reject.">
                  <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" intent="success" appearance="solid" iconStart={CircleCheck} onClick={() => decide('approve')} loading={pending} data-testid="approval-approve">
                    Approve and add to catalog
                  </Button>
                  <Button variant="secondary" intent="warning" appearance="outline" iconStart={RotateCcw} size="sm" onClick={() => decide('changes')} loading={pending}>Ask for changes</Button>
                  <Button variant="danger" intent="destructive" appearance="outline" iconStart={CircleX} size="sm" onClick={() => decide('reject')} loading={pending}>Reject</Button>
                </div>
              </div>
            ) : null}
            {open && !canEdit ? <p className="m-0 text-ods-small text-ods-slate">You can read this item but not decide it.</p> : null}
          </div>
        </Panel>
      ) : null}

      <Panel
        title="Auto approval rules"
        description="Stock updates and price decreases are always approved automatically. New products and anything touching customs data are always reviewed by staff. Prices already quoted to merchants never change."
        headingLevel={2}
        data-testid="approval-rules"
      >
        <div className="grid items-end gap-3 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4">
          <Field label="Approve price increases up to (%)" hint="Staff are notified. Empty = every increase is reviewed.">
            <Input inputMode="numeric" value={auto} onChange={(e) => setAuto(e.target.value)} disabled={!canEdit} />
          </Field>
          <Field label="Review when increases in 30 days pass (%)" hint="Empty = no 30-day limit.">
            <Input inputMode="numeric" value={cum} onChange={(e) => setCum(e.target.value)} disabled={!canEdit} />
          </Field>
          <Field label="Suppliers ship within (days)" hint="Empty = no ship-by date is shown.">
            <Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} disabled={!canEdit} />
          </Field>
          <div>
            <Button variant="secondary" intent="success" appearance="solid" iconStart={Save} size="sm" onClick={saveRules} loading={pending} disabled={!canEdit} disabledReason={!canEdit ? 'Editing needs Dropship division access' : undefined}>
              Save rules
            </Button>
          </div>
        </div>
      </Panel>

      <DsFeedback msg={msg} testId="approvals-msg" />
    </div>
  );
}

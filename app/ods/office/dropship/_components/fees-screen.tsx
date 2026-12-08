'use client';
// ODS T9 · Dropship fees, shipping markup and plans (StaffFees.html).
import { useState, useTransition } from 'react';
import { Ban, CircleCheck, CircleX, Plus, Send, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { fmtDate } from '@/lib/format';
import {
  activateFeeVersionAction,
  approveFeeVersionAsOwnerAction,
  closeFeeVersionsBulkAction,
  decideMarkupAction,
  proposeFeeVersionAction,
  proposeMarkupAction,
  rejectFeeVersionAction,
  withdrawFeeVersionAction,
  withdrawMarkupAction,
} from '@/app/office/warehouse/fees/actions';
import type { FeeVersion, FeesAccess } from '@/app/office/warehouse/fees/fees-client';
import type { MarkupPage } from '@/app/office/warehouse/fees/markup-card';
import { FEE_STATUS_LABEL, FEE_STATUS_TONE, MARKUP_STATUS_TONE, usdOrUnknown } from '../_lib/dropship-core';
import { DsFeedback, DsScrollRegion, InlineNotice, KeyValueList, SalesPageHead } from './ds-ods-ui';

const toUsd = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2));
const pctText = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${v}%` : v == null ? 'Not set' : `${Number(v)}%`);

function MarkupPanel({ page, fixture = false }: { page: MarkupPage; fixture?: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pct, setPct] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const p = page.pending;
  const mine = !!p && p.proposed_by === page.me;

  const run = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>, after?: () => void) => {
    if (fixture) {
      setMsg({ ok: true, text: 'Done (sample — nothing saved).' });
      after?.();
      return;
    }
    start(async () => {
      const r = await fn();
      setMsg({ ok: r.ok, text: r.ok ? r.message ?? 'Done.' : r.error ?? 'Something went wrong.' });
      if (r.ok) after?.();
    });
  };

  return (
    <Panel
      title="Shipping markup"
      description="Rate cards are the carrier cost. The merchant pays the cost plus this markup on the shipping line. Two people change it."
      headingLevel={2}
      data-testid="shipping-markup-card"
    >
      <div className="grid gap-4">
        <KeyValueList
          rows={[
            ['Markup in force', <strong key="mk" className="text-ods-h2 text-ods-navy" data-testid="markup-current">{page.pct == null ? 'Not set — shipping is charged at cost' : `${page.pct}%`}</strong>],
            ['How it is worked out', 'Shipping line = rate-card cost × (1 + markup), whole cents, rounded half up.'],
          ]}
        />

        {p ? (
          <div className="grid gap-2 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3" data-testid="markup-pending">
            <div className="flex flex-wrap items-center gap-2 text-ods-body">
              <StatusPill tone="warning">Waiting for a second approver</StatusPill>
              <strong>{pctText(p.old_value)} → {pctText(p.new_value)}</strong>
            </div>
            <div className="text-ods-small text-ods-slate">
              Proposed by {p.proposed_by_name ?? 'staff'} on {fmtDate(p.proposed_at)}{p.reason ? ` · ${p.reason}` : ''}
            </div>
            {page.can_approve && !mine ? (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Note (needed to reject)" className="min-w-[200px]">
                  <Input value={note} onChange={(e) => setNote(e.target.value)} />
                </Field>
                <Button size="sm" intent="success" appearance="solid" iconStart={CircleCheck} loading={pending} data-testid="markup-approve" onClick={() => run(() => decideMarkupAction(p.id, true, note), () => setNote(''))}>
                  Approve
                </Button>
                <Button
                  variant="secondary"
                  intent="destructive"
                  appearance="outline"
                  iconStart={CircleX}
                  size="sm"
                  loading={pending}
                  disabled={note.trim().length < 3}
                  disabledReason={note.trim().length < 3 ? 'Write why you reject it' : undefined}
                  data-testid="markup-reject"
                  onClick={() => run(() => decideMarkupAction(p.id, false, note), () => setNote(''))}
                >
                  Reject
                </Button>
              </div>
            ) : null}
            {mine ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="m-0 text-ods-small text-ods-slate" data-testid="markup-own-note">
                  You proposed this change. A different Finance approver or an admin must approve it.
                </p>
                <Button variant="link" intent="destructive" appearance="outline" iconStart={Ban} size="sm" disabled={pending} data-testid="markup-withdraw" onClick={() => run(() => withdrawMarkupAction(p.id))}>
                  Withdraw
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {page.can_propose && !p ? (
          <form
            className="grid items-end gap-3 ods-tablet:grid-cols-3"
            data-testid="markup-propose-form"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => proposeMarkupAction(pct, reason), () => { setPct(''); setReason(''); });
            }}
          >
            <Field label="New markup (%)" hint="0 to 100, up to 2 decimals" required>
              <Input name="markup_pct" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} />
            </Field>
            <Field label="Reason" required>
              <Input name="markup_reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this change" />
            </Field>
            <div>
              <Button
                type="submit"
                intent="create"
                appearance="solid"
                iconStart={Send}
                size="sm"
                loading={pending}
                disabled={!pct.trim() || reason.trim().length < 3}
                disabledReason={!pct.trim() || reason.trim().length < 3 ? 'Enter the markup and a reason' : undefined}
                data-testid="markup-propose"
              >
                Propose change
              </Button>
            </div>
          </form>
        ) : null}

        {!page.can_propose && !page.can_approve ? (
          <InlineNotice tone="info">
            <b>Read only.</b> Dropship editors and Finance propose a change; a second Finance approver or an admin approves it.
          </InlineNotice>
        ) : null}

        <DsFeedback msg={msg} testId="markup-msg" />

        {page.history.length > 0 ? (
          <DsScrollRegion label="Shipping markup history">
            <table className="ds-tbl min-w-[640px]" data-testid="markup-history">
              <thead>
                <tr>
                  <th scope="col">Change</th>
                  <th scope="col">Status</th>
                  <th scope="col">Proposed</th>
                  <th scope="col">Decided</th>
                </tr>
              </thead>
              <tbody>
                {page.history.map((h) => {
                  const st = MARKUP_STATUS_TONE[h.status];
                  return (
                    <tr key={h.id}>
                      <td className="font-mono">
                        {pctText(h.old_value)} → {pctText(h.new_value)}
                        {h.reason ? <div className="font-sans text-ods-small text-ods-slate">{h.reason}</div> : null}
                      </td>
                      <td><StatusPill tone={st?.tone ?? 'neutral'}>{st?.label ?? h.status}</StatusPill></td>
                      <td>
                        {h.proposed_by_name ?? '—'}
                        <div className="text-ods-small text-ods-slate">{fmtDate(h.proposed_at)}</div>
                      </td>
                      <td>
                        {h.decided_by_name ?? (h.status === 'seeded' ? 'Set by migration' : '—')}
                        {h.decided_at ? <div className="text-ods-small text-ods-slate">{fmtDate(h.decided_at)}</div> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
        ) : null}
      </div>
    </Panel>
  );
}

export function FeesScreen({
  fees,
  markup,
  access,
  fixture = false,
}: {
  fees: FeeVersion[];
  markup: MarkupPage;
  access: FeesAccess;
  fixture?: boolean;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [overrideId, setOverrideId] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [bulkReason, setBulkReason] = useState('');
  const [dupLink, setDupLink] = useState<{ version: number | null; text: string } | null>(null);
  const [supersede, setSupersede] = useState('');

  const active = fees.find((r) => r.status === 'active');
  const waiting = fees.filter((r) => r.status === 'pending_approval');

  const run = (p: Promise<{ ok: boolean; message?: string; error?: string }>) => {
    if (fixture) {
      setMsg({ ok: true, text: 'Done (sample — nothing saved).' });
      return;
    }
    start(async () => {
      const r = await p;
      setMsg({ ok: r.ok, text: r.ok ? r.message ?? 'Done.' : r.error ?? 'Something went wrong.' });
    });
  };

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-fees-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Fees and plans' }]}
        title="Fees and plans"
        subtitle="Fees merchants pay, internal charges between divisions, and plan limits. Changes are versioned and need a second approver."
        meta={access.readOnly ? <StatusPill tone="neutral">Read only</StatusPill> : undefined}
        actions={access.canProposeFee ? <Button intent="create" appearance="solid" iconStart={Plus} size="sm" href="#propose">Propose changes</Button> : undefined}
      />

      <KpiStrip
        variant="strip"
        label="Fees and plans summary"
        items={[
          { label: 'Active fee version', value: active ? `v${active.version}` : 'Not set', hint: active?.effective_from ? fmtDate(active.effective_from) : undefined },
          { label: 'Shipping markup', value: markup.pct == null ? 'Not set' : `${markup.pct}%` },
          { label: 'Waiting approval', value: waiting.length + (markup.pending ? 1 : 0) },
          { label: 'Weighing tolerance', value: active?.weigh_tolerance_g != null ? `${active.weigh_tolerance_g} g` : 'Not set' },
        ]}
      />

      {access.readOnly ? (
        <InlineNotice tone="info">
          <b>Read only.</b> You can see the fees and their history. 3PL, Finance and admins make changes.
        </InlineNotice>
      ) : null}

      <MarkupPanel page={markup} fixture={fixture} />

      <Panel
        title={active ? `Merchant fees · version ${active.version}, from ${fmtDate(active.effective_from)}${active.approval_kind === 'owner_override' ? ' · approved by owner override' : ''}` : 'Merchant fees'}
        description={active ? undefined : 'No active fee version yet. Merchant prices can\u2019t be quoted until one is approved.'}
        headingLevel={2}
        bodyClassName={active ? 'p-0' : undefined}
        data-testid="fee-versions"
      >
        {active ? (
          <DsScrollRegion label="Active merchant fees">
            <table className="ds-tbl min-w-[560px]" data-testid="active-fee-version">
              <thead>
                <tr>
                  <th scope="col">Fee</th>
                  <th scope="col" className="text-end">Amount</th>
                  <th scope="col">Owner</th>
                </tr>
              </thead>
              <tbody>
                <tr><td>Processing, first item</td><td className="num font-mono">{usdOrUnknown(active.pick_pack_first_cents)}</td><td>3PL</td></tr>
                <tr><td>Processing, each extra item</td><td className="num font-mono">{usdOrUnknown(active.pick_pack_extra_cents)}</td><td>3PL</td></tr>
                <tr><td>Protective packaging</td><td className="num font-mono">{usdOrUnknown(active.packaging_cents)}</td><td>3PL</td></tr>
                <tr><td>Branded packaging handling</td><td className="num font-mono">{usdOrUnknown(active.branded_packaging_cents)}</td><td>3PL</td></tr>
                <tr><td>Storage of merchant-owned stock, per m³ per day</td><td className="num font-mono">{usdOrUnknown(active.storage_per_cbm_day_cents)}</td><td>3PL</td></tr>
                <tr><td>Insurance</td><td className="text-end">{active.insurance_bp ? `${active.insurance_bp / 100}% of declared value` : 'Off'}</td><td>Shipping</td></tr>
              </tbody>
            </table>
          </DsScrollRegion>
        ) : (
          <p className="m-0 text-ods-small text-ods-slate">
            {access.canProposeFee ? 'Propose the first version below.' : 'A 3PL or Finance colleague proposes the first version.'}
          </p>
        )}
      </Panel>

      <Panel title="Weighing tolerance" headingLevel={2} data-testid="fee-tolerance">
        <KeyValueList
          rows={[
            ['Absorb differences up to (g)', active?.weigh_tolerance_g ?? 'Not set'],
            ['or up to (%)', active?.weigh_tolerance_pct ?? 'Not set'],
            ['Dispute window (days)', active?.dispute_window_days ?? 'Not set'],
          ]}
        />
      </Panel>

      {waiting.length > 0 ? (
        <Panel title={`Waiting for approval (${waiting.length})`} headingLevel={2} data-testid="fee-waiting">
          <div className="grid gap-3">
            {waiting.map((w) => {
              const mine = w.proposed_by === access.userId;
              return (
                <div key={w.id} id={`pending-fee-${w.version}`} className="grid gap-2 border-b border-ods-line pb-3 last:border-0 last:pb-0 scroll-mt-20" data-testid={`pending-fee-${w.version}`}>
                  <div className="text-ods-body flex gap-2 items-start">
                    {waiting.length > 1 && (access.canApproveFee || access.canProposeFee) ? (
                      <input type="checkbox" className="mt-1" aria-label={`Select version ${w.version}`} checked={picked.includes(w.id)}
                        onChange={(e) => setPicked((p) => (e.target.checked ? [...p, w.id] : p.filter((x) => x !== w.id)))} data-testid={`pick-fee-${w.version}`} />
                    ) : null}
                    <div>
                    <strong>Version {w.version}</strong> · first {usdOrUnknown(w.pick_pack_first_cents)} · extra {usdOrUnknown(w.pick_pack_extra_cents)} · packaging {usdOrUnknown(w.packaging_cents)} · branded {usdOrUnknown(w.branded_packaging_cents)} · tolerance {w.weigh_tolerance_g ?? '—'} g / {w.weigh_tolerance_pct ?? '—'} % · disputes {w.dispute_window_days ?? '—'} days
                    <div className="text-ods-small text-ods-slate">
                      Proposed by {w.proposed_by_name ?? 'staff'} on {fmtDate(w.created_at)}{w.note ? ` · ${w.note}` : ''} · orders already paid keep the version used at payment
                    </div>
                    </div>
                  </div>
                  {rejectId === w.id ? (
                    <form
                      className="flex flex-wrap items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        run(rejectFeeVersionAction(w.id, reason).then((x) => { if (x.ok) setRejectId(null); return x; }));
                      }}
                    >
                      <Field label="Why is it rejected?" required className="min-w-[200px]">
                        <Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
                      </Field>
                      <Button type="submit" variant="danger" intent="destructive" appearance="solid" iconStart={CircleX} size="sm" disabled={pending || !reason.trim()} disabledReason={!reason.trim() ? 'Enter a reason' : undefined}>
                        Reject
                      </Button>
                      <Button variant="link" intent="secondary" appearance="outline" iconStart={X} size="sm" onClick={() => setRejectId(null)}>Cancel</Button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-start gap-2">
                      {access.canApproveFee ? (
                        <Button
                          intent="success"
                          appearance="soft"
                          iconStart={CircleCheck}
                          size="sm"
                          disabled={pending || mine}
                          disabledReason={mine ? 'You can\u2019t approve a change you proposed.' : undefined}
                          data-testid={`approve-fee-${w.version}`}
                          onClick={() => run(activateFeeVersionAction(w.id))}
                        >
                          Approve and activate
                        </Button>
                      ) : null}
                      {(access.canApproveFee || access.canProposeFee) && !mine ? (
                        <Button
                          variant="secondary"
                          intent="destructive"
                          appearance="soft"
                          iconStart={CircleX}
                          size="sm"
                          disabled={pending}
                          data-testid={`reject-fee-${w.version}`}
                          onClick={() => { setRejectId(w.id); setReason(''); }}
                        >
                          Reject
                        </Button>
                      ) : null}
                      {mine ? (
                        <Button variant="secondary" intent="destructive" appearance="soft" iconStart={Ban} size="sm" disabled={pending} data-testid={`withdraw-fee-${w.version}`}
                          onClick={() => run(withdrawFeeVersionAction(w.id))}>
                          Withdraw
                        </Button>
                      ) : null}
                      {mine && access.isOwner ? (
                        <Button variant="secondary" intent="success" appearance="soft" iconStart={CircleCheck} size="sm" disabled={pending} data-testid={`owner-approve-fee-${w.version}`}
                          onClick={() => { setOverrideId(w.id); setOverrideReason(''); }}>
                          Approve as owner (no second approver available)
                        </Button>
                      ) : null}
                    </div>
                  )}
                  {overrideId === w.id ? (
                    <form
                      className="grid gap-2 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3"
                      data-testid={`owner-override-form-${w.version}`}
                      onSubmit={(e) => {
                        e.preventDefault();
                        run(approveFeeVersionAsOwnerAction(w.id, overrideReason).then((x) => { if (x.ok) setOverrideId(null); return x; }));
                      }}
                    >
                      <p className="m-0 text-ods-small">
                        <b>Owner override.</b> Normally a second person approves fee changes. Use this only when nobody else can.
                        {access.otherApprovers === 0
                          ? ' Nobody else currently holds approval rights for fees.'
                          : access.otherApprovers != null
                            ? ` ${access.otherApprovers} other ${access.otherApprovers === 1 ? 'person holds' : 'people hold'} approval rights — ask them first if you can.`
                            : ''}
                        {' '}It is recorded as an owner override, with your reason, on the version and in the audit log.
                      </p>
                      <Field label="Why are you approving this yourself?" required>
                        <Input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} maxLength={1000} autoFocus data-testid="owner-override-reason" />
                      </Field>
                      <div className="flex gap-2">
                        <Button type="submit" intent="success" appearance="solid" iconStart={CircleCheck} size="sm" disabled={pending || overrideReason.trim().length < 10}
                          disabledReason={overrideReason.trim().length < 10 ? 'Write the reason (at least 10 characters)' : undefined} data-testid="owner-override-submit">
                          Approve as owner and activate
                        </Button>
                        <Button variant="link" intent="secondary" appearance="outline" iconStart={X} size="sm" onClick={() => setOverrideId(null)}>Cancel</Button>
                      </div>
                    </form>
                  ) : null}
                </div>
              );
            })}
          </div>
          {picked.length > 0 ? (
            <form className="mt-3 flex flex-wrap items-end gap-2 border-t border-ods-line pt-3" data-testid="fee-bulk-close"
              onSubmit={(e) => {
                e.preventDefault();
                run(closeFeeVersionsBulkAction(picked, bulkReason).then((x) => { if (x.ok) { setPicked([]); setBulkReason(''); } return x; }));
              }}>
              <Field label={`Close ${picked.length} selected (yours are withdrawn, others are rejected)`} required className="min-w-[260px]">
                <Input value={bulkReason} onChange={(e) => setBulkReason(e.target.value)} placeholder="e.g. duplicate proposals from retries" data-testid="fee-bulk-reason" />
              </Field>
              <Button type="submit" variant="danger" intent="destructive" appearance="solid" iconStart={CircleX} size="sm" disabled={pending || bulkReason.trim().length < 3} data-testid="fee-bulk-submit">Close selected</Button>
            </form>
          ) : null}
        </Panel>
      ) : null}

      {access.canProposeFee ? (
        <div id="propose" className="scroll-mt-20">
          <Panel
            title="Propose changes"
            description="Fee changes take effect when a second person approves. Orders keep the fee version used at payment."
            headingLevel={2}
            data-testid="propose-fee"
          >
            <form
              className="grid gap-3 ods-tablet:grid-cols-3"
              data-testid="propose-fee-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (fixture) {
                  setMsg({ ok: true, text: 'Fee proposal saved (sample — nothing saved).' });
                  return;
                }
                const fd = new FormData(e.currentTarget);
                start(async () => {
                  const r = await proposeFeeVersionAction(fd);
                  if (!r.ok && r.code === 'DUPLICATE_PENDING') {
                    const v = waiting.find((x) => x.id === r.message)?.version ?? null;
                    setDupLink({ version: v, text: r.error ?? 'An identical proposal is already waiting.' });
                    setMsg(null);
                    return;
                  }
                  setDupLink(null);
                  setMsg({ ok: r.ok, text: r.ok ? r.message ?? 'Proposed.' : r.error ?? 'Could not propose.' });
                });
              }}
            >
              <Field label="Processing, first item (US$)" required><Input name="first" inputMode="decimal" defaultValue={toUsd(active?.pick_pack_first_cents)} /></Field>
              <Field label="Each extra item (US$)" required><Input name="extra" inputMode="decimal" defaultValue={toUsd(active?.pick_pack_extra_cents)} /></Field>
              <Field label="Protective packaging (US$)"><Input name="packaging" inputMode="decimal" defaultValue={toUsd(active?.packaging_cents)} /></Field>
              <Field label="Branded packaging handling (US$)" hint="Leave empty if not set yet"><Input name="branded" inputMode="decimal" defaultValue={toUsd(active?.branded_packaging_cents)} /></Field>
              <Field label="Storage per m³ per day (US$)"><Input name="storage" inputMode="decimal" defaultValue={toUsd(active?.storage_per_cbm_day_cents)} /></Field>
              <input type="hidden" name="returns" value={toUsd(active?.return_handling_cents)} />
              <Field label="Weighing tolerance (g)"><Input name="tol_g" inputMode="numeric" defaultValue={active?.weigh_tolerance_g ?? ''} /></Field>
              <Field label="or tolerance (%)"><Input name="tol_pct" inputMode="decimal" defaultValue={active?.weigh_tolerance_pct ?? ''} /></Field>
              <Field label="Dispute window (days)"><Input name="dispute_days" inputMode="numeric" defaultValue={active?.dispute_window_days ?? ''} /></Field>
              <Field label="Note"><Input name="note" placeholder="Why this change" /></Field>
              {waiting.filter((x) => x.proposed_by === access.userId).length > 0 ? (
                <Field label="Replace my waiting proposal" hint="It is withdrawn (kept in history) and these values are proposed instead">
                  <select name="supersede" className="ods-input" value={supersede} onChange={(e) => setSupersede(e.target.value)} data-testid="propose-supersede">
                    <option value="">No — propose alongside</option>
                    {waiting.filter((x) => x.proposed_by === access.userId).map((x) => <option key={x.id} value={x.id}>Version {x.version}</option>)}
                  </select>
                </Field>
              ) : null}
              {dupLink ? (
                <div className="ods-tablet:col-span-3 rounded-ods-control border border-ods-warning bg-ods-warning-tint p-3 text-ods-small" role="alert" data-testid="propose-duplicate">
                  {dupLink.text} {dupLink.version != null ? <a className="font-semibold underline" href={`#pending-fee-${dupLink.version}`}>Go to version {dupLink.version}</a> : null}
                </div>
              ) : null}
              <div className="ods-tablet:col-span-3">
                <Button type="submit" intent="create" appearance="solid" iconStart={Send} size="sm" loading={pending} data-testid="propose-fee-submit">Propose changes</Button>
              </div>
            </form>
          </Panel>
        </div>
      ) : null}

      <DsFeedback msg={msg} testId="fees-msg" />

      <div className="grid gap-ods-gap ods-tablet:grid-cols-2">
        <Panel title="Internal charges (management reports only)" headingLevel={2} data-testid="fee-internal">
          <p className="m-0 text-ods-small text-ods-slate">
            Charges between Dropship, 3PL, Shipping and Sourcing are set up with plan billing (Step 12). Only Dropship invoices the merchant; internal charges are removed from company totals.
          </p>
        </Panel>
        <Panel title="Plans" headingLevel={2} data-testid="fee-plans">
          <p className="m-0 text-ods-small text-ods-slate">
            Plan prices and limits are set up with plan billing (Step 12) and stay off until Finance switches them on. No plan prices are shown until they are confirmed.
          </p>
        </Panel>
      </div>

      <Panel title="History" headingLevel={2} bodyClassName="p-0">
        <DsScrollRegion label="Fee version history">
          <table className="ds-tbl min-w-[820px]" data-testid="fee-history">
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Status</th>
                <th scope="col">First / extra / packaging</th>
                <th scope="col">Branded</th>
                <th scope="col">Tolerance</th>
                <th scope="col">Proposed</th>
                <th scope="col">Approved</th>
              </tr>
            </thead>
            <tbody>
              {fees.length === 0 ? (
                <tr><td colSpan={7} className="text-ods-slate">No fee versions yet.</td></tr>
              ) : (
                fees.map((f) => (
                  <tr key={f.id}>
                    <td className="font-mono">v{f.version}</td>
                    <td><StatusPill tone={FEE_STATUS_TONE[f.status] ?? 'neutral'}>{FEE_STATUS_LABEL[f.status] ?? f.status}</StatusPill></td>
                    <td className="font-mono">{usdOrUnknown(f.pick_pack_first_cents)} / {usdOrUnknown(f.pick_pack_extra_cents)} / {usdOrUnknown(f.packaging_cents)}</td>
                    <td className="font-mono">{usdOrUnknown(f.branded_packaging_cents)}</td>
                    <td>{f.weigh_tolerance_g ?? '—'} g / {f.weigh_tolerance_pct ?? '—'} % · {f.dispute_window_days ?? '—'} days</td>
                    <td>{f.proposed_by_name ?? '—'}<div className="text-ods-small text-ods-slate">{fmtDate(f.created_at)}</div></td>
                    <td data-testid={`fee-approval-${f.version}`}>
                      {f.approval_kind === 'owner_override' ? (
                        <>
                          <StatusPill tone="warning">Owner override</StatusPill> {f.approved_by_name ?? '—'}
                          <div className="text-ods-small text-ods-slate">No second approver · {f.override_reason}</div>
                        </>
                      ) : (
                        <>{f.approved_by_name ?? '—'}{f.approval_kind === 'second_person' ? <span className="text-ods-small text-ods-slate"> · second person</span> : null}</>
                      )}
                      {f.effective_from ? <div className="text-ods-small text-ods-slate">{fmtDate(f.effective_from)}</div> : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DsScrollRegion>
      </Panel>
    </div>
  );
}

'use client';
// ODS T9 · Duty, tax and customs (StaffCompliance.html + StaffDutyEntries.html).
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { fmtDate, money } from '@/lib/format';
import {
  approveCustomsPolicyAction,
  confirmDutyEntryAction,
  createDutyDraftAction,
  deleteDutyEntryAction,
  proposeCustomsPolicyAction,
  publishDutyVersionAction,
  rejectCustomsPolicyAction,
  rejectDutyVersionAction,
  saveDutyEntryAction,
  submitDutyVersionAction,
} from '@/app/office/dropship/compliance/actions';
import type { CustomsPolicy, DataCompleteness, DutyAccess, DutyEntry, DutyVersion } from '@/app/office/dropship/compliance/compliance-client';
import { DUTY_ENTRY_LABEL, DUTY_ENTRY_TONE, countryName, pctOrUnknown } from '../_lib/dropship-core';
import { DsFeedback, DsInlineLink, DsScrollRegion, InlineNotice, KeyValueList, SalesPageHead } from './ds-ods-ui';

type Msg = { ok: boolean; text: string } | null;
type Result = { ok: boolean; message?: string; error?: string };

const SHIPPING_RULE: Record<string, string> = {
  follow_destination: 'Follow the destination rule',
  include: 'Always include shipping',
  exclude: 'Never include shipping',
};

const toPct = (bp: number | null) => (bp == null ? '' : String(bp / 100));
const keyOf = (e: { country: string; hs_prefix: string | null }) => `${e.country}|${e.hs_prefix ?? ''}`;
const sameData = (a: DutyEntry, b: DutyEntry) =>
  a.duty_bp === b.duty_bp && a.tax_bp === b.tax_bp && Number(a.de_minimis_cents) === Number(b.de_minimis_cents) && a.de_minimis_applies_to === b.de_minimis_applies_to && (a.source ?? '') === (b.source ?? '');

function sourceLink(s: string | null) {
  if (!s) return <span className="text-ods-slate">—</span>;
  if (/^https?:\/\//i.test(s)) {
    return (
      <DsInlineLink href={s} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex min-h-11 min-w-11 items-center break-all text-ods-small ods-tablet:min-h-6 ods-tablet:min-w-0">
        {s.replace(/^https?:\/\//, '').slice(0, 40)}
      </DsInlineLink>
    );
  }
  return <span>{s}</span>;
}

function ReasonForm({
  label,
  button,
  onSubmit,
  onCancel,
  pending,
}: {
  label: string;
  button: string;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
  pending: boolean;
}) {
  const [reason, setReason] = useState('');
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(reason);
      }}
    >
      <Field label={label} required className="min-w-[200px]">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </Field>
      <Button type="submit" variant="danger" size="sm" loading={pending} disabled={!reason.trim()} disabledReason={!reason.trim() ? 'Enter a reason' : undefined}>
        {button}
      </Button>
      <Button variant="link" size="sm" onClick={onCancel}>Cancel</Button>
    </form>
  );
}

function EntryForm({
  versionId,
  entry,
  onDone,
  pending,
  run,
}: {
  versionId: string;
  entry: DutyEntry | null;
  onDone: () => void;
  pending: boolean;
  run: (p: () => Promise<Result>, after?: () => void) => void;
}) {
  return (
    <form
      className="grid gap-3"
      data-testid="duty-entry-form"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        run(() => saveDutyEntryAction(fd), onDone);
      }}
    >
      <input type="hidden" name="version_id" value={versionId} />
      <Field label="Country (2-letter code)" required>
        <Input name="country" maxLength={2} defaultValue={entry?.country ?? ''} readOnly={Boolean(entry)} />
      </Field>
      <Field label="HS prefix" hint="2 to 10 digits. Empty = country default">
        <Input name="hs_prefix" inputMode="numeric" defaultValue={entry?.hs_prefix ?? ''} readOnly={Boolean(entry)} className="font-mono" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Duty %" hint="Empty = not known yet">
          <Input name="duty_pct" inputMode="decimal" defaultValue={toPct(entry?.duty_bp ?? null)} />
        </Field>
        <Field label="Import tax %" hint="Empty = not known yet">
          <Input name="tax_pct" inputMode="decimal" defaultValue={toPct(entry?.tax_bp ?? null)} />
        </Field>
      </div>
      <Field label="De minimis amount (US$)" hint="United States: none (0). Never pre-filled.">
        <Input
          name="de_minimis"
          inputMode="decimal"
          defaultValue={entry && Number(entry.de_minimis_cents) ? (Number(entry.de_minimis_cents) / 100).toFixed(2) : ''}
        />
      </Field>
      <Field label="Applies to">
        <Select name="applies_to" defaultValue={entry?.de_minimis_applies_to ?? 'duty'}>
          <option value="duty">Duty only</option>
          <option value="duty_and_tax">Duty and tax</option>
        </Select>
      </Field>
      <Field label="Source link">
        <Input name="source" placeholder="https://…" defaultValue={entry?.source ?? ''} />
      </Field>
      <Field label="Status" hint="Confirmed needs a second person who checked the source.">
        <Select name="status" defaultValue={entry?.status === 'confirmed' ? 'verify' : entry?.status ?? 'needs_data'}>
          <option value="needs_data">Needs data</option>
          <option value="verify">Verify</option>
          <option value="confirmed">Confirmed</option>
        </Select>
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={pending} data-testid="duty-entry-save">Save entry</Button>
        <Button variant="secondary" size="sm" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

export function ComplianceScreen({
  versions,
  entries,
  policies,
  completeness,
  access,
  fixture = false,
}: {
  versions: DutyVersion[];
  entries: DutyEntry[];
  policies: CustomsPolicy[];
  completeness: DataCompleteness;
  access: DutyAccess;
  fixture?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const [editing, setEditing] = useState<DutyEntry | 'new' | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);

  const run = (p: () => Promise<Result>, after?: () => void) => {
    if (fixture) {
      setMsg({ ok: true, text: 'Action saved (sample — nothing saved).' });
      after?.();
      return;
    }
    start(async () => {
      const r = await p();
      setMsg({ ok: r.ok, text: r.ok ? r.message ?? 'Done.' : r.error ?? 'Something went wrong.' });
      if (r.ok) {
        after?.();
        router.refresh();
      }
    });
  };

  const active = versions.find((v) => v.status === 'active') ?? null;
  const draft = versions.find((v) => v.status === 'draft') ?? null;
  const shown = draft ?? active;
  const activeEntries = useMemo(() => entries.filter((e) => e.version_id === active?.id), [entries, active]);
  const shownEntries = useMemo(() => entries.filter((e) => e.version_id === shown?.id), [entries, shown]);
  const diff = useMemo(() => {
    if (!draft || !active) return null;
    const base = new Map(activeEntries.map((e) => [keyOf(e), e]));
    const mark = new Map<string, 'new' | 'changed'>();
    for (const e of shownEntries) {
      const b = base.get(keyOf(e));
      if (!b) mark.set(e.id, 'new');
      else if (!sameData(b, e)) mark.set(e.id, 'changed');
    }
    const removed = activeEntries.filter((b) => !shownEntries.some((e) => keyOf(e) === keyOf(b))).length;
    return { mark, changed: [...mark.values()].filter((v) => v === 'changed').length, added: [...mark.values()].filter((v) => v === 'new').length, removed };
  }, [draft, active, activeEntries, shownEntries]);

  const preparedByMe = Boolean(draft && (draft.submitted_by === access.userId || draft.created_by === access.userId));
  const openEntries = shownEntries.filter((e) => e.status !== 'confirmed').length;
  const activePolicy = policies.find((p) => p.status === 'active') ?? null;
  const pendingPolicy = policies.find((p) => p.status === 'pending_approval') ?? null;
  const share = (a: number) => (completeness && completeness.published > 0 ? `${Math.round((a / completeness.published) * 100)}%` : '—');

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-compliance-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Duty, tax and customs' }]}
        title="Duty, tax and customs"
        subtitle="Rules that decide duties and declared values. Every change is versioned and published by a second person."
        meta={access.readOnly ? <StatusPill tone="neutral">Read only</StatusPill> : undefined}
        actions={
          access.canEdit && !draft ? (
            <Button size="sm" loading={pending} data-testid="duty-new-version" onClick={() => run(() => createDutyDraftAction(active?.id ?? null))}>
              New version of the rate table
            </Button>
          ) : undefined
        }
      />

      <KpiStrip
        variant="strip"
        label="Duty and customs summary"
        items={[
          { label: 'Active version', value: active ? `v${active.version}` : 'None' },
          { label: 'Shown entries', value: shownEntries.length, hint: draft ? `${openEntries} unconfirmed` : undefined },
          { label: 'HS checked', value: completeness ? share(completeness.hs_verified) : 'Not set' },
          { label: 'Weight & box size', value: completeness ? share(completeness.weight_and_box) : 'Not set' },
        ]}
      />

      {access.readOnly ? (
        <InlineNotice tone="info">
          <b>Read only.</b> You can see the duty and tax rules and their history. Dropship, Finance and admins make changes.
        </InlineNotice>
      ) : null}

      <InlineNotice tone="info">
        <b>Most specific match wins.</b> A product with HS code 8516.79 uses the 8516 entry for that country if there is one, otherwise the country default (blank HS prefix). No entry = duties &ldquo;not known yet&rdquo;, and DDP products can&apos;t be published.
      </InlineNotice>

      <div className={`grid min-w-0 items-start gap-ods-gap ${editing ? 'ods-desktop:grid-cols-[1.65fr_1fr]' : ''}`}>
        <Panel
          data-testid={draft ? 'duty-draft' : 'duty-active'}
          title={shown ? `Duty and tax rates · version ${shown.version}${draft ? ' · draft' : ''}` : 'Duty and tax rates'}
          description={
            draft
              ? draft.submitted_at
                ? `Sent for approval by ${draft.submitted_by_name ?? 'staff'} on ${fmtDate(draft.submitted_at)}.`
                : 'Entries come from official sources and stay \u2018Verify\u2019 until someone checks them.'
              : shown?.effective_from
                ? `Active since ${fmtDate(shown.effective_from)}.`
                : undefined
          }
          headingLevel={2}
          bodyClassName="p-0"
          actions={
            draft && access.canEdit ? (
              <>
                {!draft.submitted_at ? (
                  <Button
                    size="sm"
                    loading={pending}
                    disabled={shownEntries.length === 0 || openEntries > 0}
                    disabledReason={shownEntries.length === 0 ? 'Add an entry first' : openEntries > 0 ? `${openEntries} entr${openEntries === 1 ? 'y needs' : 'ies need'} confirming` : undefined}
                    data-testid="duty-submit"
                    onClick={() => run(() => submitDutyVersionAction(draft.id))}
                  >
                    Send for approval
                  </Button>
                ) : null}
                <Button variant="secondary" size="sm" data-testid="duty-add-entry" onClick={() => setEditing('new')}>
                  Add entry
                </Button>
              </>
            ) : undefined
          }
        >
          {!shown ? (
            <EmptyState
              title="No duty table yet"
              description="Create the first version. Until an entry exists for a country, duties show as “not known yet”."
              headingLevel={3}
            />
          ) : (
            <>
              <p className="m-0 border-b border-ods-line px-ods-pad-card py-2.5 text-ods-small text-ods-slate" data-testid="duty-summary">
                {shownEntries.length} entr{shownEntries.length === 1 ? 'y' : 'ies'}
                {diff ? ` · ${diff.changed} changed, ${diff.added} new${diff.removed ? `, ${diff.removed} removed` : ''} since version ${active?.version}` : ''}. Default = country default (blank HS prefix).
              </p>
              {shownEntries.length === 0 ? (
                <p className="m-0 p-ods-pad-card text-ods-small text-ods-slate">No entries yet.</p>
              ) : (
                <DsScrollRegion label="Duty and tax entries">
                  <table className="ds-tbl min-w-[960px]" data-testid="duty-entries">
                    <thead>
                      <tr>
                        <th scope="col">Country</th>
                        <th scope="col">HS prefix</th>
                        <th scope="col" className="text-end">Duty</th>
                        <th scope="col" className="text-end">Import tax</th>
                        <th scope="col">De minimis</th>
                        <th scope="col">Applies to</th>
                        <th scope="col">Source</th>
                        <th scope="col">Status</th>
                        {draft && access.canEdit ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {shownEntries.map((e) => {
                        const mark = diff?.mark.get(e.id);
                        const mine = e.edited_by === access.userId;
                        return (
                          <tr key={e.id} data-testid={`duty-entry-${e.country}-${e.hs_prefix ?? 'default'}`}>
                            <td>
                              {countryName(e.country)}
                              {mark ? <span className="ms-2"><StatusPill tone="info">{mark === 'new' ? 'New' : 'Changed'}</StatusPill></span> : null}
                            </td>
                            <td className="font-mono">{e.hs_prefix ?? 'Default'}</td>
                            <td className="num">{e.country === 'US' && e.duty_bp == null ? 'By tariff code' : pctOrUnknown(e.duty_bp)}</td>
                            <td className="num">{pctOrUnknown(e.tax_bp)}</td>
                            <td>{e.country === 'US' ? 'None (suspended)' : Number(e.de_minimis_cents) ? money(Number(e.de_minimis_cents), 'USD') : 'None'}</td>
                            <td>{e.country === 'US' || !Number(e.de_minimis_cents) ? '—' : e.de_minimis_applies_to === 'duty_and_tax' ? 'Duty and tax' : 'Duty only'}</td>
                            <td className="text-ods-small">{sourceLink(e.source)}</td>
                            <td><StatusPill tone={DUTY_ENTRY_TONE[e.status] ?? 'neutral'}>{DUTY_ENTRY_LABEL[e.status] ?? e.status}</StatusPill></td>
                            {draft && access.canEdit ? (
                              <td>
                                {!draft.submitted_at ? (
                                  <div className="flex flex-wrap items-start gap-1">
                                    {e.status === 'verify' ? (
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={pending || mine}
                                        disabledReason={mine ? 'You entered this; a second person confirms it' : undefined}
                                        data-testid={`duty-confirm-${e.country}-${e.hs_prefix ?? 'default'}`}
                                        onClick={() => run(() => confirmDutyEntryAction(e.id))}
                                      >
                                        Confirm
                                      </Button>
                                    ) : null}
                                    <Button variant="link" size="sm" onClick={() => setEditing(e)}>Edit</Button>
                                    <Button variant="link" size="sm" disabled={pending} onClick={() => run(() => deleteDutyEntryAction(e.id))}>Remove</Button>
                                  </div>
                                ) : null}
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DsScrollRegion>
              )}
            </>
          )}
        </Panel>

        {editing && draft ? (
          <Panel title={editing === 'new' ? 'Add entry' : 'Edit entry'} headingLevel={2} data-testid="duty-edit">
            <EntryForm
              key={editing === 'new' ? 'new' : editing.id}
              versionId={draft.id}
              entry={editing === 'new' ? null : editing}
              onDone={() => setEditing(null)}
              pending={pending}
              run={run}
            />
          </Panel>
        ) : null}
      </div>

      {draft?.submitted_at ? (
        <Panel title={`Publish version ${draft.version}`} headingLevel={2} data-testid="duty-publish">
          <KeyValueList
            rows={[
              [`Changes vs version ${active?.version ?? '—'}`, diff ? `${diff.changed} changed · ${diff.added} new${diff.removed ? ` · ${diff.removed} removed` : ''}` : `${draft.entries} entries (first version)`],
              ['Proposed by', draft.submitted_by_name ?? draft.created_by_name ?? 'Staff'],
              ['Effective from', 'When approved'],
              ['Paid orders', 'Keep the version they were quoted with'],
            ]}
          />
          {access.canPublish ? (
            <div className="mt-3">
              {rejecting === draft.id ? (
                <ReasonForm
                  label="Why is it sent back?"
                  button="Reject"
                  pending={pending}
                  onCancel={() => setRejecting(null)}
                  onSubmit={(r) => run(() => rejectDutyVersionAction(draft.id, r), () => setRejecting(null))}
                />
              ) : (
                <div className="flex flex-wrap items-start gap-2">
                  <Button
                    size="sm"
                    disabled={pending || preparedByMe}
                    disabledReason={preparedByMe ? 'Approver must be a different person.' : undefined}
                    data-testid="duty-publish-approve"
                    onClick={() => run(() => publishDutyVersionAction(draft.id))}
                  >
                    Approve and publish
                  </Button>
                  <Button variant="secondary" size="sm" disabled={pending} data-testid="duty-publish-reject" onClick={() => setRejecting(draft.id)}>
                    Reject
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <p className="m-0 mt-2 text-ods-small text-ods-slate">Approver must be a different person with publish rights.</p>
          )}
        </Panel>
      ) : null}

      <div className="grid min-w-0 items-start gap-ods-gap ods-desktop:grid-cols-2">
        <Panel
          title="Customs value policy"
          description={activePolicy ? `Version ${activePolicy.version}, from ${fmtDate(activePolicy.effective_from)}` : 'Not approved yet'}
          headingLevel={2}
          data-testid="customs-policy"
        >
          <KeyValueList
            columns={1}
            rows={[
              ['Declared value', 'The price the buyer paid, from the store order'],
              ['Locked', 'At payment, saved with the order snapshot'],
              ['Block the label if declared value is below', <span key="t" data-testid="customs-threshold">{activePolicy?.block_below_pct != null ? `${Number(activePolicy.block_below_pct)}% of the store price` : 'Not set'}</span>],
              ['Shipping in declared value', SHIPPING_RULE[activePolicy?.shipping_in_declared_value ?? 'follow_destination']],
            ]}
          />
          <p className="m-0 mt-3 text-ods-small text-ods-slate">Never the cost price. Confirm destination rules with the carrier or customs broker.</p>

          {pendingPolicy ? (
            <div className="mt-4 grid gap-2 border-t border-ods-line pt-3" data-testid="customs-pending">
              <p className="m-0 text-ods-small">
                <b>Waiting for approval:</b> version {pendingPolicy.version} · threshold{' '}
                {pendingPolicy.block_below_pct != null ? `${Number(pendingPolicy.block_below_pct)}%` : 'not set'} ·{' '}
                {SHIPPING_RULE[pendingPolicy.shipping_in_declared_value]} · proposed by {pendingPolicy.proposed_by_name ?? 'staff'}
              </p>
              {(access.canPublish || access.canEdit) ? (
                rejecting === pendingPolicy.id ? (
                  <ReasonForm
                    label="Why is it rejected?"
                    button="Reject"
                    pending={pending}
                    onCancel={() => setRejecting(null)}
                    onSubmit={(r) => run(() => rejectCustomsPolicyAction(pendingPolicy.id, r), () => setRejecting(null))}
                  />
                ) : (
                  <div className="flex flex-wrap items-start gap-2">
                    {access.canPublish ? (
                      <Button
                        size="sm"
                        disabled={pending || pendingPolicy.proposed_by === access.userId}
                        disabledReason={pendingPolicy.proposed_by === access.userId ? 'Approver must be a different person.' : undefined}
                        data-testid="customs-approve"
                        onClick={() => run(() => approveCustomsPolicyAction(pendingPolicy.id))}
                      >
                        Approve
                      </Button>
                    ) : null}
                    <Button variant="secondary" size="sm" disabled={pending} onClick={() => setRejecting(pendingPolicy.id)}>Reject</Button>
                  </div>
                )
              ) : null}
            </div>
          ) : null}

          {access.canEdit && !pendingPolicy ? (
            <form
              className="mt-4 grid gap-3 border-t border-ods-line pt-3 ods-tablet:grid-cols-2"
              data-testid="customs-propose"
              onSubmit={(e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                run(() => proposeCustomsPolicyAction(fd));
              }}
            >
              <Field label="Block below (% of store price)" hint="Empty = not set">
                <Input
                  name="block_below_pct"
                  inputMode="decimal"
                  defaultValue={activePolicy?.block_below_pct != null ? String(Number(activePolicy.block_below_pct)) : ''}
                />
              </Field>
              <Field label="Shipping in declared value">
                <Select name="shipping_rule" defaultValue={activePolicy?.shipping_in_declared_value ?? 'follow_destination'}>
                  {Object.entries(SHIPPING_RULE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <Field label="Note" className="ods-tablet:col-span-2">
                <Input name="note" placeholder="Why this change" />
              </Field>
              <div className="ods-tablet:col-span-2">
                <Button type="submit" variant="secondary" size="sm" loading={pending} data-testid="customs-propose-submit">
                  Propose a new version
                </Button>
              </div>
            </form>
          ) : null}
        </Panel>

        <Panel
          title="Data completeness"
          description={completeness ? `${completeness.published} published product${completeness.published === 1 ? '' : 's'}` : undefined}
          headingLevel={2}
          data-testid="data-completeness"
        >
          <KeyValueList
            columns={1}
            rows={[
              ['HS codes checked', completeness ? `${share(completeness.hs_verified)} of published products (${completeness.hs_verified}/${completeness.published})` : 'Not known yet'],
              ['Weight and box size', completeness ? `${share(completeness.weight_and_box)} (${completeness.weight_and_box}/${completeness.published})` : 'Not known yet'],
              ['Restricted flags confirmed', 'Not recorded yet: flags are stored per item but there is no separate “confirmed” check.'],
            ]}
          />
        </Panel>
      </div>

      <DsFeedback msg={msg} testId="compliance-msg" />

      <Panel title="History" headingLevel={2} bodyClassName="p-0">
        {versions.length === 0 ? (
          <EmptyState title="No versions yet" description="Create the first version above." headingLevel={3} />
        ) : (
          <DsScrollRegion label="Duty version history">
            <table className="ds-tbl min-w-[820px]" data-testid="duty-history">
              <thead>
                <tr>
                  <th scope="col">Version</th>
                  <th scope="col">Status</th>
                  <th scope="col">Entries</th>
                  <th scope="col">Prepared</th>
                  <th scope="col">Published</th>
                  <th scope="col">Notes</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td className="font-mono">v{v.version}</td>
                    <td>
                      <StatusPill tone={v.status === 'active' ? 'success' : v.status === 'draft' ? 'warning' : 'neutral'}>
                        {v.status === 'active' ? 'Active' : v.status === 'draft' ? (v.submitted_at ? 'Waiting for approval' : 'Draft') : 'Replaced'}
                      </StatusPill>
                    </td>
                    <td>{v.confirmed}/{v.entries} confirmed</td>
                    <td>{v.submitted_by_name ?? v.created_by_name ?? '—'}<div className="text-ods-small text-ods-slate">{fmtDate(v.submitted_at ?? v.created_at)}</div></td>
                    <td>{v.activated_by_name ?? '—'}{v.effective_from ? <div className="text-ods-small text-ods-slate">{fmtDate(v.effective_from)}</div> : null}</td>
                    <td className="whitespace-pre-line text-ods-small">{v.note ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DsScrollRegion>
        )}
      </Panel>
    </div>
  );
}

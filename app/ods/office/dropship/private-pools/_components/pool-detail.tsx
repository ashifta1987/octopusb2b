'use client';
// 298 · Staff detail of one private stock pool (/office/dropship/private-pools/[id]).
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Archive, CircleCheck, CircleX, Plus, Save, Send, type LucideIcon } from 'lucide-react';
import type { ActionAppearance, ActionIntent } from '@octopus/ui/actions';
import { Button } from '@octopus/ui/components/button';
import { Panel } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { fmtDate, money } from '@/lib/format';
import { attachPoolVariantAction, quotePrivatePoolAction, setPoolStatusAction } from '@/app/office/dropship/private-pools/actions';
import { POOL_STATUS_STAFF, POOL_STATUS_TONE, dollarsToCents, poolStatusOf } from '@/lib/core/private-pools';
import { countryName } from '../../_lib/dropship-core';
import { DsFeedback, DsInlineLink, DsScrollRegion, InlineNotice, KeyValueList, SalesPageHead } from '../../_components/ds-ods-ui';

export type PoolDetailData = {
  id: string; code: string; status: string; merchant: string; product: string | null; productSlug: string | null;
  requestedQty: number | null; wantsBranding: boolean; targetMarket: string | null; requestNote: string | null;
  agreedUnitCostCents: number | null; agreedQty: number | null; storageFreeDays: number | null; storageTerms: string | null;
  abandonmentClause: string | null; quoteNote: string | null; quotedAt: string | null; quotedBy: string | null;
  storageFreeUntil: string | null; dueAt: string | null; createdAt: string; assignedTo: string | null; variantId: string | null;
  approval: { status: string; approver: string; amountCents: number | null; note: string | null } | null;
  fee: {
    version: number; status: string; effectiveFrom: string | null; pickPackFirstCents: number | null; pickPackExtraCents: number | null;
    packagingCents: number | null; storagePerCbmDayCents: number | null; returnHandlingCents: number | null;
  } | null;
  purchases: { id: string; qty: number; unitCostCents: number; totalCents: number; invoiceNumber: string | null; invoiceStatus: string | null; paidAt: string | null; titleAt: string | null }[];
  candidates: { variantId: string; productId: string; title: string; productStatus: string; modelNo: string; options: string; poolKind: string }[];
  stock: { warehouse: string; onHand: number; reserved: number; available: number }[];
};

type Msg = { ok: boolean; text: string } | null;
const usd = (c: number | null | undefined, unset = 'Not set') => (c == null ? unset : money(c, 'USD'));

const TRANSITIONS: Record<string, { to: 'in_production' | 'closing' | 'closed'; label: string; variant: 'primary' | 'secondary' | 'danger' }[]> = {
  requested: [{ to: 'closed', label: 'Close the request', variant: 'danger' }],
  quoted: [{ to: 'closed', label: 'Close the request', variant: 'danger' }],
  paid: [{ to: 'in_production', label: 'Mark In production', variant: 'primary' }, { to: 'closing', label: 'Start closing', variant: 'secondary' }],
  in_production: [{ to: 'closing', label: 'Start closing', variant: 'secondary' }],
  stocked: [{ to: 'closing', label: 'Start closing', variant: 'secondary' }],
  closing: [{ to: 'closed', label: 'Close', variant: 'danger' }],
  closed: [],
};

/** Semantic look per target status (styling only): mark in production = success, start closing = warning, close = destructive. */
const TRANSITION_LOOK: Record<'in_production' | 'closing' | 'closed', { intent: ActionIntent; appearance: ActionAppearance; icon: LucideIcon }> = {
  in_production: { intent: 'success', appearance: 'solid', icon: CircleCheck },
  closing: { intent: 'warning', appearance: 'outline', icon: Archive },
  closed: { intent: 'destructive', appearance: 'outline', icon: CircleX },
};

export function PoolDetail({ data: d, canEdit }: { data: PoolDetailData; canEdit: boolean }) {
  const router = useRouter();
  const st = poolStatusOf(d.status);
  const [pending, start] = useTransition();
  const [quoteMsg, setQuoteMsg] = useState<Msg>(null);
  const [linkMsg, setLinkMsg] = useState<Msg>(null);
  const [statusMsg, setStatusMsg] = useState<Msg>(null);
  const [unit, setUnit] = useState(d.agreedUnitCostCents != null ? (d.agreedUnitCostCents / 100).toFixed(2) : '');
  const [qty, setQty] = useState(String(d.agreedQty ?? d.requestedQty ?? ''));
  const [variant, setVariant] = useState(d.variantId ?? '');
  const unitCents = dollarsToCents(unit);
  const qtyNum = /^\d+$/.test(qty) ? Number(qty) : 0;
  const total = unitCents != null && qtyNum > 0 ? unitCents * qtyNum : null;
  const quotable = st === 'requested' || st === 'quoted';
  const linkable = st === 'paid' || st === 'in_production' || st === 'stocked';
  const waitingApproval = d.approval?.status === 'pending' && st === 'requested';
  const linked = d.candidates.find((c) => c.variantId === d.variantId) ?? null;
  const say = (set: (m: Msg) => void) => (r: { ok: boolean; message?: string; error?: string }) => {
    set({ ok: r.ok, text: r.ok ? r.message ?? 'Done.' : r.error ?? 'Something went wrong.' });
    if (r.ok) router.refresh();
  };

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-private-pool-detail">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Private stock', href: '/office/dropship/private-pools' }, { label: d.code }]}
        title={<><span className="font-mono">{d.code}</span> · {d.merchant}</>}
        meta={<StatusPill tone={POOL_STATUS_TONE[st]} data-testid="pool-status">{POOL_STATUS_STAFF[st]}</StatusPill>}
        subtitle={d.product ?? 'Private stock'}
      />

      <div className="grid min-w-0 items-start gap-ods-gap ods-desktop:grid-cols-[1.2fr_1fr]">
        <div className="grid min-w-0 gap-ods-gap">
          <Panel title="Request" headingLevel={2}>
            <KeyValueList
              rows={[
                ['Merchant', d.merchant],
                ['Product', d.product ? (d.productSlug ? <DsInlineLink href={`/shop/products/${d.productSlug}`}>{d.product}</DsInlineLink> : d.product) : '—'],
                ['Quantity asked for', d.requestedQty != null ? `${d.requestedQty.toLocaleString('en-US')} units` : '—'],
                ['Branding', d.wantsBranding ? 'Yes, their brand' : 'No'],
                ['Sells in', d.targetMarket ? countryName(d.targetMarket) : '—'],
                ['Asked on', fmtDate(d.createdAt)],
                ['Due', d.dueAt ? fmtDate(d.dueAt) : '—'],
                ['Assigned to', d.assignedTo ?? 'Nobody yet'],
                ['Their note', d.requestNote ? <span className="whitespace-pre-line">{d.requestNote}</span> : '—'],
              ]}
            />
          </Panel>

          {quotable && canEdit ? (
            <Panel title={st === 'quoted' ? 'Change the quote' : 'Quote'} headingLevel={2} data-testid="pool-quote-panel">
              {waitingApproval ? (
                <div className="mb-3">
                  <InlineNotice tone="warning" role="status" testId="pool-approval-waiting">
                    Waiting for approval by the owner/manager (above the approval limit).{' '}
                    <DsInlineLink href="/admin/approvals">Open approvals</DsInlineLink>
                  </InlineNotice>
                </div>
              ) : null}
              {d.approval?.status === 'declined' && st === 'requested' ? (
                <div className="mb-3">
                  <InlineNotice tone="danger" role="status" testId="pool-approval-declined">
                    The last quote was declined{d.approval.note ? `: ${d.approval.note}` : ''}. Change it and send it again.
                  </InlineNotice>
                </div>
              ) : null}
              <form
                className="grid gap-3"
                data-testid="pool-quote-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  start(async () => say(setQuoteMsg)(await quotePrivatePoolAction(fd)));
                }}
              >
                <input type="hidden" name="pool_id" value={d.id} />
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Unit cost at this volume (US$)" required id="pp-unit">
                    <Input name="unit_cost" inputMode="decimal" placeholder="4.20" value={unit} onChange={(e) => setUnit(e.target.value)} data-testid="pool-quote-unit" />
                  </Field>
                  <Field label="Quantity" required id="pp-qty">
                    <Input name="qty" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} data-testid="pool-quote-qty" />
                  </Field>
                  <Field label="Free storage (days)" required id="pp-days">
                    <Input name="free_days" inputMode="numeric" defaultValue={d.storageFreeDays ?? 30} data-testid="pool-quote-days" />
                  </Field>
                </div>
                <div className="rounded-ods-control border border-ods-line bg-ods-blue-tint px-3 py-2" aria-live="polite">
                  <span className="text-ods-small text-ods-slate">Total the merchant pays for the stock: </span>
                  <strong className="font-mono text-ods-navy" data-testid="pool-quote-total">{total != null ? money(total, 'USD') : '—'}</strong>
                </div>
                <Field label="Storage terms" optional id="pp-terms" hint="What storage costs after the free period, in plain words.">
                  <Textarea name="storage_terms" rows={2} maxLength={1000} defaultValue={d.storageTerms ?? ''} data-testid="pool-quote-terms" />
                </Field>
                <Field label="Abandonment clause" required id="pp-abandon" hint="What happens to stock left unsold, and when (at least 10 characters).">
                  <Textarea
                    name="abandonment"
                    rows={3}
                    maxLength={2000}
                    defaultValue={d.abandonmentClause ?? 'Stock left unsold and unpaid for storage for 90 days after notice may be disposed of or sold to recover the storage charges.'}
                    data-testid="pool-quote-abandon"
                  />
                </Field>
                <Field label="Note for the merchant" optional id="pp-note">
                  <Textarea name="note" rows={2} maxLength={2000} defaultValue={d.quoteNote ?? ''} />
                </Field>
                <div>
                  <Button type="submit" intent={st === 'quoted' ? 'success' : 'create'} appearance="solid" iconStart={st === 'quoted' ? Save : Send} loading={pending} disabled={total == null} disabledReason={total == null ? 'Enter the unit cost and quantity' : undefined} data-testid="pool-quote-submit">
                    {st === 'quoted' ? 'Update quote' : 'Send quote'}
                  </Button>
                </div>
                <p className="m-0 text-ods-small text-ods-slate">
                  Above your approval limit the quote goes to the owner or manager first; the merchant sees it once approved. No supplier
                  names are shown to the merchant.
                </p>
              </form>
              <div className="mt-2"><DsFeedback msg={quoteMsg} testId="pool-quote-msg" /></div>
            </Panel>
          ) : (
            <Panel title="Quote" headingLevel={2} data-testid="pool-quote-summary">
              {d.agreedUnitCostCents == null ? (
                <p className="m-0 text-ods-small text-ods-slate">{quotable ? 'Not quoted yet. Dropshipping staff who can edit send the quote.' : 'No quote.'}</p>
              ) : (
                <KeyValueList
                  rows={[
                    ['Unit cost', usd(d.agreedUnitCostCents)],
                    ['Quantity', d.agreedQty != null ? `${d.agreedQty.toLocaleString('en-US')} units` : '—'],
                    ['Total', d.agreedUnitCostCents != null && d.agreedQty != null ? money(d.agreedUnitCostCents * d.agreedQty, 'USD') : '—'],
                    ['Free storage', d.storageFreeDays != null ? `${d.storageFreeDays} days` : '—'],
                    ['Free storage until', d.storageFreeUntil ? fmtDate(d.storageFreeUntil) : 'Starts when the stock is counted in'],
                    ['Storage terms', d.storageTerms ?? '—'],
                    ['Abandonment clause', d.abandonmentClause ? <span className="whitespace-pre-line">{d.abandonmentClause}</span> : '—'],
                    ['Quoted', d.quotedAt ? `${fmtDate(d.quotedAt)}${d.quotedBy ? ` by ${d.quotedBy}` : ''}` : '—'],
                  ]}
                />
              )}
            </Panel>
          )}

          {linkable ? (
            <Panel title="Link the private product" headingLevel={2} data-testid="pool-link-panel">
              <p className="m-0 mb-3 text-ods-small text-ods-slate">
                First create the private product in the normal product editor with <strong>Visible to = {d.merchant}</strong>{' '}
                (<DsInlineLink href="/office/dropship/new">new product</DsInlineLink>). Then pick its variant here: from then on it sells only
                this merchant’s units, and it is listed in their catalogue when their stock is counted in.
              </p>
              {linked ? (
                <p className="m-0 mb-3" data-testid="pool-linked">
                  Linked: <DsInlineLink href={`/office/dropship/${linked.productId}`}>{linked.title}</DsInlineLink>{' '}
                  <span className="font-mono">{linked.modelNo}</span>{linked.options ? ` · ${linked.options}` : ''}
                </p>
              ) : d.variantId ? <p className="m-0 mb-3">Linked to a variant.</p> : null}
              {canEdit ? (
                d.candidates.length === 0 ? (
                  <InlineNotice tone="info" role="status">No product is visible only to {d.merchant} yet. Create it first, with Visible to = this merchant.</InlineNotice>
                ) : (
                  <form
                    className="flex flex-wrap items-end gap-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      start(async () => say(setLinkMsg)(await attachPoolVariantAction(d.id, variant)));
                    }}
                  >
                    <Field label="Private product variant" required id="pp-variant" className="min-w-[280px] flex-1">
                      <Select value={variant} onChange={(e) => setVariant(e.target.value)} data-testid="pool-link-variant">
                        <option value="">Choose</option>
                        {d.candidates.map((c) => (
                          <option key={c.variantId} value={c.variantId}>
                            {c.title} · {c.modelNo}{c.options ? ` · ${c.options}` : ''}{c.productStatus !== 'active' ? ` (${c.productStatus})` : ''}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Button type="submit" size="sm" intent={d.variantId ? 'success' : 'create'} appearance="solid" iconStart={d.variantId ? Save : Plus} loading={pending} disabled={!variant || variant === d.variantId} disabledReason={!variant ? 'Choose a variant' : undefined}>
                      {d.variantId ? 'Change link' : 'Link product'}
                    </Button>
                  </form>
                )
              ) : null}
              <div className="mt-2"><DsFeedback msg={linkMsg} /></div>
            </Panel>
          ) : null}
        </div>

        <div className="grid min-w-0 gap-ods-gap">
          {d.approval ? (
            <Panel title="Approval" headingLevel={2} data-testid="pool-approval">
              <KeyValueList
                columns={1}
                rows={[
                  ['Outcome', d.approval.status === 'pending' ? 'Waiting for approval by the owner/manager (above the approval limit)'
                    : d.approval.status === 'approved' ? (d.approval.approver === 'auto' ? 'Approved automatically (within the limit)' : 'Approved')
                      : `Declined${d.approval.note ? `: ${d.approval.note}` : ''}`],
                  ['Amount', usd(d.approval.amountCents, '—')],
                ]}
              />
              {d.approval.status === 'pending' ? <p className="m-0 mt-2 text-ods-small"><DsInlineLink href="/admin/approvals">Open approvals</DsInlineLink></p> : null}
            </Panel>
          ) : null}

          <Panel title="Fee schedule in force" headingLevel={2} data-testid="pool-fees">
            {d.fee ? (
              <KeyValueList
                columns={1}
                rows={[
                  ['Version', `v${d.fee.version}${d.fee.effectiveFrom ? ` · since ${fmtDate(d.fee.effectiveFrom)}` : ''}${d.fee.status !== 'active' ? ` · ${d.fee.status}` : ''}`],
                  ['Storage per m³ per day', d.fee.storagePerCbmDayCents ? money(d.fee.storagePerCbmDayCents, 'USD') : 'Not set'],
                  ['Pick and pack, first item', usd(d.fee.pickPackFirstCents)],
                  ['Pick and pack, each extra item', usd(d.fee.pickPackExtraCents)],
                  ['Packaging', usd(d.fee.packagingCents)],
                  ['Return handling', usd(d.fee.returnHandlingCents)],
                ]}
              />
            ) : (
              <p className="m-0 text-ods-small text-ods-slate">No active fee schedule. Set one in <DsInlineLink href="/office/warehouse/fees">Fees and plans</DsInlineLink>.</p>
            )}
          </Panel>

          <Panel title="Stock purchase" headingLevel={2} data-testid="pool-purchase">
            {d.purchases.length === 0 ? (
              <p className="m-0 text-ods-small text-ods-slate">The merchant has not accepted a quote yet. Accepting issues the stock purchase invoice.</p>
            ) : (
              <div className="grid gap-3">
                {d.purchases.map((p) => (
                  <KeyValueList
                    key={p.id}
                    columns={1}
                    rows={[
                      ['Invoice', p.invoiceNumber ? <span className="font-mono">{p.invoiceNumber}</span> : 'Not issued'],
                      ['Amount', `${money(p.totalCents, 'USD')} (${p.qty.toLocaleString('en-US')} × ${money(p.unitCostCents, 'USD')})`],
                      ['Paid', p.paidAt ? fmtDate(p.paidAt, true) : 'Not paid yet'],
                      ['Title transferred', p.titleAt ? fmtDate(p.titleAt, true) : 'Not yet (passes on payment)'],
                    ]}
                  />
                ))}
              </div>
            )}
          </Panel>

          <Panel title="On hand (owned by the merchant)" headingLevel={2} bodyClassName="p-0" data-testid="pool-stock">
            {d.stock.length === 0 ? (
              <p className="m-0 p-ods-pad-card text-ods-small text-ods-slate">{d.variantId ? 'Nothing counted in yet.' : 'Link the private product to see its stock.'}</p>
            ) : (
              <DsScrollRegion label="Stock on hand">
                <table className="ds-tbl">
                  <thead><tr><th scope="col">Warehouse</th><th scope="col" className="text-end">On hand</th><th scope="col" className="text-end">Reserved</th><th scope="col" className="text-end">Available</th></tr></thead>
                  <tbody>
                    {d.stock.map((s) => (
                      <tr key={s.warehouse}><td>{s.warehouse}</td><td className="num font-mono">{s.onHand}</td><td className="num font-mono">{s.reserved}</td><td className="num font-mono">{s.available}</td></tr>
                    ))}
                  </tbody>
                </table>
              </DsScrollRegion>
            )}
          </Panel>

          {canEdit && TRANSITIONS[st].length > 0 ? (
            <Panel title="Status" headingLevel={2} data-testid="pool-status-panel">
              <div className="flex flex-wrap gap-2">
                {TRANSITIONS[st].map((t) => (
                  <Button
                    key={t.to}
                    size="sm"
                    variant={t.variant}
                    intent={TRANSITION_LOOK[t.to].intent}
                    appearance={TRANSITION_LOOK[t.to].appearance}
                    iconStart={TRANSITION_LOOK[t.to].icon}
                    loading={pending}
                    data-testid={`pool-status-${t.to}`}
                    onClick={() => start(async () => say(setStatusMsg)(await setPoolStatusAction(d.id, t.to)))}
                  >
                    {t.label}
                  </Button>
                ))}
              </div>
              <p className="m-0 mt-2 text-ods-small text-ods-slate">In stock is set by itself when the merchant’s stock is counted in. Closing needs every unit sold, returned or disposed of.</p>
              <div className="mt-2"><DsFeedback msg={statusMsg} testId="pool-status-msg" /></div>
            </Panel>
          ) : null}
        </div>
      </div>
    </div>
  );
}

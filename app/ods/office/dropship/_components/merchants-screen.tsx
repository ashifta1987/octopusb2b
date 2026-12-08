'use client';
// ODS T9 · Dropship merchants & access requests (StaffMerchants.html).
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Ban, CircleCheck, CirclePause, CircleX, Save, Send } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { COUNTRY_NAMES, fmtDate, money } from '@/lib/format';
import {
  decideDropshipAccessRequestAction,
  proposeMerchantWalletAdjustmentAction,
  reviewDropshipMerchantProfileAction,
  setDropshipMerchantStatusAction,
  updateDropshipMerchantMarketsAction,
  type StaffActionResult,
} from '@/app/office/dropship/merchants/actions';
import type { StaffAccessRequestItem, StaffMerchantItem } from '@/app/office/dropship/merchants/merchants-client';
import { merchantStatusBadge } from '../_lib/dropship-core';
import { DsScrollRegion, InlineNotice, KeyValueList, ODS_INPUT_CLS, SalesPageHead } from './ds-ods-ui';

export function MerchantsScreen({
  requests,
  merchants,
  canEdit,
  canProposeWalletAdjustment,
  fixture = false,
}: {
  requests: StaffAccessRequestItem[];
  merchants: StaffMerchantItem[];
  canEdit: boolean;
  canProposeWalletAdjustment: boolean;
  fixture?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(merchants[0]?.org_id ?? null);

  const selectedMerchant = merchants.find((m) => m.org_id === selectedOrgId) ?? merchants[0] ?? null;

  function runAction(fn: () => Promise<StaffActionResult>) {
    setError(null);
    setNotice(null);
    if (fixture) {
      setNotice('Action recorded (sample — nothing saved).');
      return;
    }
    startTransition(async () => {
      const res = await fn();
      if (!res.ok) {
        setError(res.error ?? 'Action failed.');
        return;
      }
      setNotice(res.message ?? 'Saved.');
      router.refresh();
    });
  }

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-merchants-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Merchants' }]}
        title="Merchants"
        subtitle="Dropship merchants, their stores, wallets, plans and access history."
        meta={!canEdit ? <StatusPill tone="neutral">Read-only</StatusPill> : undefined}
      />

      <KpiStrip
        variant="strip"
        label="Dropship merchants summary"
        items={[
          { label: 'Total merchants', value: merchants.length },
          { label: 'Active', value: merchants.filter((m) => m.dropship_status === 'on').length },
          { label: 'Verified KYC', value: merchants.filter((m) => m.kyc_status === 'verified').length },
          { label: 'Low wallet', value: merchants.filter((m) => m.dropship_status === 'on' && m.wallet_cash_cents < 2000).length },
        ]}
      />

      {notice ? (
        <InlineNotice tone="success" role="status" testId="staff-merchants-notice">
          <b>Updated.</b> {notice}
        </InlineNotice>
      ) : null}

      {error ? (
        <InlineNotice tone="danger" role="alert" testId="staff-merchants-error">
          <b>Could not update.</b> {error}
        </InlineNotice>
      ) : null}

      <Panel
        title={`Access requests history (${requests.length})`}
        description="Dropshipping is open self-serve with no staff approval step; past and legacy requests stay here for history."
        headingLevel={2}
        bodyClassName="p-0"
      >
        {requests.length === 0 ? (
          <div data-testid="staff-access-requests-empty">
            <EmptyState
              title="No access request history"
              description="Dropshipping is self-serve — companies open Dropshipping straight away without an access request. KYC is still required before real orders or payments."
              headingLevel={3}
            />
          </div>
        ) : (
          <DsScrollRegion label="Access requests history" testId="staff-access-requests">
            <table className="ds-tbl min-w-[860px]">
              <thead>
                <tr>
                  <th scope="col">Company</th>
                  <th scope="col">KYC</th>
                  <th scope="col">Platform &amp; store</th>
                  <th scope="col">Countries</th>
                  <th scope="col">Status</th>
                  <th scope="col">Decision / history</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((req) => {
                  const kycOk = req.kyc_status === 'verified';
                  return (
                    <tr key={req.id} data-testid={`access-request-row-${req.org_id}`}>
                      <td>
                        <strong className="font-semibold text-ods-navy">{req.org_name}</strong>
                        <div className="text-ods-small text-ods-slate">Requested {fmtDate(req.created_at)} · {req.expected_orders_band}</div>
                      </td>
                      <td>
                        <StatusPill tone={kycOk ? 'success' : 'warning'}>{kycOk ? 'Verified' : req.kyc_status}</StatusPill>
                      </td>
                      <td>
                        <span className="capitalize">{req.store_platform}</span>
                        {req.store_address ? <div className="font-mono text-ods-small text-ods-slate">{req.store_address}</div> : null}
                      </td>
                      <td>{req.countries.map((c) => COUNTRY_NAMES[c] ?? c).join(', ')}</td>
                      <td>
                        <StatusPill tone={req.status === 'approved' ? 'success' : req.status === 'rejected' ? 'danger' : 'info'}>
                          {req.status === 'pending' ? 'Pending (legacy)' : req.status}
                        </StatusPill>
                      </td>
                      <td>
                        {req.status === 'pending' ? (
                          canEdit ? (
                            <form
                              action={(fd) => runAction(() => decideDropshipAccessRequestAction(fd))}
                              className="flex flex-wrap items-center gap-2"
                            >
                              <input type="hidden" name="request_id" value={req.id} />
                              <input
                                name="reason"
                                required
                                aria-label={`Reason for ${req.org_name}`}
                                placeholder="Reason (required)"
                                disabled={pending}
                                data-testid={`request-reason-${req.org_id}`}
                                className={`${ODS_INPUT_CLS} min-w-[180px] flex-1`}
                              />
                              <button
                                type="submit"
                                name="decision"
                                value="approve"
                                disabled={pending}
                                data-testid={`approve-request-${req.org_id}`}
                                className={actionClass('success', 'soft', 'sm')}
                              >
                                <CircleCheck className="act-i" aria-hidden="true" />
                                Approve
                              </button>
                              <button
                                type="submit"
                                name="decision"
                                value="reject"
                                disabled={pending}
                                data-testid={`reject-request-${req.org_id}`}
                                className={actionClass('destructive', 'soft', 'sm')}
                              >
                                <CircleX className="act-i" aria-hidden="true" />
                                Reject
                              </button>
                            </form>
                          ) : (
                            <span className="text-ods-small text-ods-slate">Read-only</span>
                          )
                        ) : (
                          <div className="text-ods-small">
                            <div className="text-ods-navy">{req.decision_reason ?? '—'}</div>
                            {req.decided_at ? <div className="text-ods-slate">{fmtDate(req.decided_at)}</div> : null}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
        )}
      </Panel>

      <Panel title={`Merchants (${merchants.length})`} headingLevel={2} bodyClassName="p-0">
        {merchants.length === 0 ? (
          <EmptyState
            title="No dropship merchants yet"
            description="Merchants who have opened Dropshipping appear here with their wallet, return profile and order counts."
            headingLevel={3}
          />
        ) : (
          <DsScrollRegion label="Dropship merchants" testId="staff-merchants-table">
            <table className="ds-tbl min-w-[980px]">
              <thead>
                <tr>
                  <th scope="col" className="min-w-[200px]">Merchant</th>
                  <th scope="col" className="min-w-[160px]">Plan</th>
                  <th scope="col" className="text-end">Stores</th>
                  <th scope="col" className="text-end">Wallet</th>
                  <th scope="col" className="text-end">Held</th>
                  <th scope="col" className="text-end">Orders 30 days</th>
                  <th scope="col">Return profile</th>
                  <th scope="col">Status</th>
                  <th scope="col"><span className="sr-only">Select</span></th>
                </tr>
              </thead>
              <tbody>
                {merchants.map((m) => {
                  const selected = selectedMerchant?.org_id === m.org_id;
                  const st = merchantStatusBadge(m.dropship_status, m.wallet_cash_cents);
                  return (
                    <tr
                      key={m.org_id}
                      data-testid={`merchant-row-${m.org_id}`}
                      className={selected ? 'bg-ods-blue-tint' : undefined}
                    >
                      <td>
                        <strong className="font-semibold text-ods-navy">{m.org_name}</strong>
                        <div className="text-ods-small text-ods-slate">
                          KYC: {m.kyc_status}
                          {m.markets.length > 0 ? ` · ${m.markets.join(', ')}` : ''}
                        </div>
                      </td>
                      <td>{m.plan_label}</td>
                      <td className="num font-mono">{m.stores_count}</td>
                      <td className="num font-mono">{money(m.wallet_cash_cents, 'USD')}</td>
                      <td className="num font-mono">{money(m.held_cents, 'USD')}</td>
                      <td className="num font-mono">{m.orders_30d}</td>
                      <td>
                        {m.seller_profile ? (
                          <StatusPill tone={m.seller_profile.status === 'approved' ? 'success' : m.seller_profile.status === 'rejected' ? 'danger' : 'warning'}>
                            {m.seller_profile.status}
                          </StatusPill>
                        ) : (
                          <StatusPill tone="neutral">Not submitted</StatusPill>
                        )}
                      </td>
                      <td><StatusPill tone={st.tone}>{st.label}</StatusPill></td>
                      <td className="text-end">
                        <Button
                          variant={selected ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={() => setSelectedOrgId(m.org_id)}
                          data-testid={`select-merchant-${m.org_id}`}
                        >
                          {selected ? 'Selected' : 'Manage'}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
        )}
      </Panel>

      {selectedMerchant ? (
        <div className="grid min-w-0 items-start gap-ods-gap ods-desktop:grid-cols-5" data-testid="selected-merchant-panel">
          <div className="grid min-w-0 gap-ods-gap ods-desktop:col-span-3">
            <Panel title={selectedMerchant.org_name} headingLevel={2}>
              <KeyValueList
                rows={[
                  ['Dropshipping', <StatusPill key="ds" tone={selectedMerchant.dropship_status === 'on' ? 'success' : selectedMerchant.dropship_status === 'paused' ? 'warning' : 'danger'}>{selectedMerchant.dropship_status === 'on' ? 'On' : selectedMerchant.dropship_status === 'paused' ? 'Paused' : 'Closed (Off)'}</StatusPill>],
                  ['KYC', <StatusPill key="kyc" tone={selectedMerchant.kyc_status === 'verified' ? 'success' : 'danger'}>{selectedMerchant.kyc_status}</StatusPill>],
                  ['Selling countries', `${selectedMerchant.markets.length ? selectedMerchant.markets.join(', ') : 'None'}${selectedMerchant.markets_locked ? ' · Locked' : ''}`],
                  ['Plan', selectedMerchant.plan_label],
                  ['Pay later', <StatusPill key="pl" tone={selectedMerchant.credit_eligible ? 'info' : 'neutral'}>{selectedMerchant.credit_eligible ? 'Eligible (internal/test)' : 'Not available: customer'}</StatusPill>],
                  ['Account manager', selectedMerchant.account_manager_name ?? 'Unassigned'],
                  ['Open tickets', <span key="t" className="font-mono">{selectedMerchant.open_tickets_count}</span>],
                  ['Orders on hold', <span key="h" className="font-mono">{selectedMerchant.hold_orders_count} orders</span>],
                ]}
              />

              {selectedMerchant.status_reason ? (
                <p className="m-0 mt-3 text-ods-small text-ods-slate">
                  <b>Last status reason:</b> {selectedMerchant.status_reason}
                </p>
              ) : null}
              <p className="m-0 mt-2 text-ods-small text-ods-slate">
                Pay later is only for Octopus group companies and test accounts (credit_eligible).
              </p>

              {canEdit ? (
                <div className="mt-4 grid gap-4 border-t border-ods-line pt-4">
                  <form
                    key={`markets-${selectedMerchant.org_id}-${selectedMerchant.markets.join(',')}-${selectedMerchant.markets_locked}`}
                    action={(fd) => runAction(() => updateDropshipMerchantMarketsAction(fd))}
                    className="flex flex-wrap items-end gap-3"
                  >
                    <input type="hidden" name="org_id" value={selectedMerchant.org_id} />
                    <div className="flex min-w-[200px] flex-1 flex-col gap-1">
                      <label htmlFor={`staff-mkts-${selectedMerchant.org_id}`} className="text-ods-label font-semibold text-ods-navy">
                        Selling countries (ISO-2)
                      </label>
                      <input
                        id={`staff-mkts-${selectedMerchant.org_id}`}
                        name="countries"
                        defaultValue={selectedMerchant.markets.join(', ')}
                        placeholder="AE, SA, GB"
                        disabled={pending}
                        className={`${ODS_INPUT_CLS} font-mono`}
                      />
                    </div>
                    <Checkbox
                      name="locked_by_staff"
                      label="Lock by account manager"
                      defaultChecked={selectedMerchant.markets_locked}
                      disabled={pending}
                    />
                    <Button type="submit" variant="secondary" intent="success" appearance="solid" iconStart={Save} size="sm" loading={pending}>Save countries</Button>
                  </form>

                  <form
                    key={`status-${selectedMerchant.org_id}-${selectedMerchant.dropship_status}`}
                    action={(fd) => runAction(() => setDropshipMerchantStatusAction(fd))}
                    className="grid gap-2"
                    data-testid="merchant-status-form"
                  >
                    <input type="hidden" name="org_id" value={selectedMerchant.org_id} />
                    <label htmlFor={`status-reason-${selectedMerchant.org_id}`} className="text-ods-label font-semibold text-ods-navy">
                      Change service status (reason required, audit-logged)
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        id={`status-reason-${selectedMerchant.org_id}`}
                        name="reason"
                        required
                        placeholder="Reason shown to merchant"
                        disabled={pending}
                        data-testid="merchant-status-reason"
                        className={`${ODS_INPUT_CLS} min-w-[220px] flex-1`}
                      />
                      {selectedMerchant.dropship_status !== 'on' ? (
                        <Button
                          type="submit"
                          name="status"
                          value="on"
                          intent="success"
                          appearance="outline"
                          iconStart={CircleCheck}
                          size="sm"
                          disabled={pending}
                          data-testid="reactivate-merchant-btn"
                        >
                          Reactivate
                        </Button>
                      ) : null}
                      {selectedMerchant.dropship_status !== 'paused' ? (
                        <button
                          type="submit"
                          name="status"
                          value="paused"
                          disabled={pending}
                          data-testid="pause-merchant-btn"
                          className={actionClass('warning', 'outline', 'sm')}
                        >
                          <CirclePause className="act-i" aria-hidden="true" />
                          Pause
                        </button>
                      ) : null}
                      {selectedMerchant.dropship_status !== 'off' ? (
                        <button
                          type="submit"
                          name="status"
                          value="off"
                          disabled={pending}
                          data-testid="close-merchant-btn"
                          className={actionClass('destructive', 'outline', 'sm')}
                        >
                          <Ban className="act-i" aria-hidden="true" />
                          Close
                        </button>
                      ) : null}
                    </div>
                    <p className="m-0 text-ods-small text-ods-slate">
                      Pause or close blocks only new imports, store pushes, samples, product requests and new order charges (<code>DROPSHIP_PAUSED</code>); paid orders in progress keep shipping.
                    </p>
                  </form>
                </div>
              ) : null}
            </Panel>

            <Panel title="Return & brand profile (shipping label gate)" headingLevel={2}>
              {!selectedMerchant.seller_profile ? (
                <p className="m-0 text-ods-body text-ods-slate">
                  This merchant has not submitted a brand and return address yet. Shipping labels cannot be created until an approved profile is on file.
                </p>
              ) : (
                <div className="grid gap-3" data-testid="staff-seller-profile-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-ods-body text-ods-navy">{selectedMerchant.seller_profile.brand_name}</strong>
                    <StatusPill tone={selectedMerchant.seller_profile.status === 'approved' ? 'success' : selectedMerchant.seller_profile.status === 'rejected' ? 'danger' : 'warning'}>
                      {selectedMerchant.seller_profile.status}
                    </StatusPill>
                  </div>
                  <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-3 text-ods-small">
                    <div><b>{selectedMerchant.seller_profile.return_name}</b></div>
                    <div>{selectedMerchant.seller_profile.return_line1}</div>
                    {selectedMerchant.seller_profile.return_line2 ? <div>{selectedMerchant.seller_profile.return_line2}</div> : null}
                    <div>
                      {[selectedMerchant.seller_profile.return_city, selectedMerchant.seller_profile.return_region, selectedMerchant.seller_profile.return_postal_code]
                        .filter(Boolean)
                        .join(', ')}
                    </div>
                    <div>{selectedMerchant.seller_profile.return_country}</div>
                  </div>

                  {canEdit ? (
                    <form
                      key={`prof-${selectedMerchant.org_id}-${selectedMerchant.seller_profile.status}`}
                      action={(fd) => runAction(() => reviewDropshipMerchantProfileAction(fd))}
                      className="grid gap-3"
                    >
                      <input type="hidden" name="org_id" value={selectedMerchant.org_id} />
                      <div className="grid gap-3 ods-tablet:grid-cols-2">
                        <div className="flex flex-col gap-1">
                          <label htmlFor={`prof-reason-${selectedMerchant.org_id}`} className="text-ods-label font-semibold text-ods-navy">
                            Message / reason (shown to merchant)
                          </label>
                          <input
                            id={`prof-reason-${selectedMerchant.org_id}`}
                            name="reason"
                            required
                            defaultValue={selectedMerchant.seller_profile.customer_message ?? ''}
                            placeholder="e.g. Verified return address"
                            disabled={pending}
                            data-testid="profile-review-reason"
                            className={ODS_INPUT_CLS}
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label htmlFor={`prof-note-${selectedMerchant.org_id}`} className="text-ods-label font-semibold text-ods-navy">
                            Internal note (staff only)
                          </label>
                          <input
                            id={`prof-note-${selectedMerchant.org_id}`}
                            name="internal_note"
                            defaultValue={selectedMerchant.seller_profile.review_note ?? ''}
                            placeholder="Optional internal note"
                            disabled={pending}
                            className={ODS_INPUT_CLS}
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          name="status"
                          value="approved"
                          disabled={pending}
                          data-testid="approve-seller-profile-btn"
                          className={actionClass('success', 'solid', 'sm')}
                        >
                          <CircleCheck className="act-i" aria-hidden="true" />
                          Approve profile
                        </button>
                        <button
                          type="submit"
                          name="status"
                          value="rejected"
                          disabled={pending}
                          data-testid="reject-seller-profile-btn"
                          className={actionClass('destructive', 'outline', 'sm')}
                        >
                          <CircleX className="act-i" aria-hidden="true" />
                          Reject profile
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>
              )}
            </Panel>
          </div>

          <div className="grid min-w-0 gap-ods-gap ods-desktop:col-span-2">
            {canProposeWalletAdjustment ? (
              <Panel title="Wallet adjustment" headingLevel={2}>
                <form
                  action={(fd) => runAction(() => proposeMerchantWalletAdjustmentAction(fd))}
                  className="grid gap-3"
                  data-testid="staff-wallet-adjustment-form"
                >
                  <input type="hidden" name="org_id" value={selectedMerchant.org_id} />
                  <Field label="Credit adjustment amount (USD)" id={`wa-amt-${selectedMerchant.org_id}`} required>
                    <Input name="amount" type="number" min="0.01" step="0.01" placeholder="25.00" disabled={pending} className="font-mono" />
                  </Field>
                  <Field label="Reason (required, shown to merchant)" id={`wa-rsn-${selectedMerchant.org_id}`} required>
                    <Input name="reason" minLength={5} placeholder="Goodwill / carrier delay adjustment" disabled={pending} />
                  </Field>
                  <p className="m-0 text-ods-small text-ods-slate">
                    Every adjustment requires a second Finance approver; above US$1,000 requires an Admin approver.
                  </p>
                  <Button type="submit" intent="create" appearance="solid" iconStart={Send} size="sm" loading={pending}>
                    Propose adjustment
                  </Button>
                </form>
              </Panel>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

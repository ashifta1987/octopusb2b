'use client';
// ODS T9 · Dropship partner suppliers screen.
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Ban, Eye, Send, Truck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { ORDER_STATUS, carrierLabel, countryName, fmtDay } from '@/lib/dropship-ds14-shared';
import type { StaffSuppliers } from '@/lib/dropship-ds14';
import { assignPartnerAction, cancelPartnerOrderAction, createSupplierAccountAction } from '@/app/office/dropship/ds14-actions';
import { dsToneFromLegacy } from '../_lib/dropship-core';
import { DsFeedback, DsInlineLink, DsScrollRegion, SalesPageHead } from './ds-ods-ui';

export function SuppliersScreen({ data, canEdit, fixture = false }: { data: StaffSuppliers; canEdit: boolean; fixture?: boolean }) {
  const router = useRouter();
  const [supplier, setSupplier] = useState(data.link_candidates[0]?.id ?? '');
  const [email, setEmail] = useState(data.link_candidates[0]?.email ?? '');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const done = (r: { ok: boolean; message?: string }, okText: string) => {
    setMsg(r.ok ? { ok: true, text: r.message ?? okText } : { ok: false, text: r.message ?? 'Could not save.' });
    if (r.ok && !fixture) router.refresh();
  };

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-suppliers-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Suppliers' }]}
        title="Suppliers"
        subtitle="Manage where products and stock come from."
        actions={
          <>
            <Button variant="secondary" intent="secondary" appearance="outline" iconStart={Eye} size="sm" href="/office/kyc?f=suppliers">Applications</Button>
            <Button variant="secondary" intent="secondary" appearance="outline" iconStart={Eye} size="sm" href="/admin/suppliers">All supplier records</Button>
          </>
        }
      />

      <KpiStrip
        variant="strip"
        label="Partner suppliers summary"
        items={[
          { label: 'Partner suppliers', value: data.suppliers.length },
          { label: 'Portal invite candidates', value: data.link_candidates.length },
          { label: 'Unassigned orders', value: data.unassigned.length },
          { label: 'Partner orders', value: data.partner_orders.length },
        ]}
      />

      <DsFeedback msg={msg} testId="suppliers-msg" />

      <Panel
        title="Partner suppliers"
        description="Suppliers with a portal account or products in the Dropship catalog."
        headingLevel={2}
        bodyClassName="p-0"
        data-testid="partner-suppliers"
      >
        <DsScrollRegion label="Partner suppliers">
          <table className="ds-tbl min-w-[640px]">
            <thead>
              <tr>
                <th scope="col">Supplier</th>
                <th scope="col">Portal</th>
                <th scope="col" className="text-end">Linked products</th>
                <th scope="col" className="text-end">Open orders</th>
                <th scope="col" className="text-end">In review</th>
              </tr>
            </thead>
            <tbody>
              {data.suppliers.length === 0 ? (
                <tr><td colSpan={5} className="text-ods-slate">No partner suppliers yet. Approve an application, then create the supplier and its portal account.</td></tr>
              ) : (
                data.suppliers.map((s) => (
                  <tr key={s.id} data-testid="partner-supplier-row">
                    <td className="font-semibold text-ods-navy">
                      {s.code}
                      <div className="text-ods-small font-normal text-ods-slate">{s.name}</div>
                    </td>
                    <td>
                      {s.portal_user ? (
                        <StatusPill tone={s.portal_on ? 'success' : 'warning'}>{s.portal_on ? 'Portal on' : 'Portal off'}</StatusPill>
                      ) : (
                        <StatusPill tone="neutral">No account</StatusPill>
                      )}
                      {s.portal_user ? <div className="text-ods-small text-ods-slate">{s.portal_user}</div> : null}
                    </td>
                    <td className="num">{s.products}</td>
                    <td className="num">{s.open_orders}</td>
                    <td className="num">{s.in_review}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DsScrollRegion>
      </Panel>

      <Panel
        title="Create a portal account"
        description="Only verified suppliers. The supplier gets an email to set a password. Use an address that is not a staff or merchant login."
        headingLevel={2}
      >
        {data.link_candidates.length === 0 ? (
          <p className="m-0 text-ods-small text-ods-slate">Every verified supplier already has a portal account.</p>
        ) : (
          <div className="grid items-end gap-3 ods-tablet:grid-cols-3">
            <Field label="Supplier">
              <Select
                value={supplier}
                onChange={(e) => {
                  setSupplier(e.target.value);
                  setEmail(data.link_candidates.find((c) => c.id === e.target.value)?.email ?? '');
                }}
              >
                {data.link_candidates.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </Select>
            </Field>
            <Field label="Contact email">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <div>
              <Button
                size="sm"
                intent="create"
                appearance="solid"
                iconStart={Send}
                loading={pending}
                disabled={!canEdit}
                disabledReason={!canEdit ? 'Needs Dropship division access' : undefined}
                onClick={() => fixture ? done({ ok: true, message: 'Invitation sent (sample).' }, '') : start(async () => done(await createSupplierAccountAction(supplier, email), 'Account created.'))}
              >
                Send invitation
              </Button>
            </div>
          </div>
        )}
      </Panel>

      <Panel
        title="Paid orders waiting for a partner supplier"
        description="Items from a partner supplier ship straight from that supplier to the buyer. Assigning cancels the automatic warehouse hand-over for the order."
        headingLevel={2}
        bodyClassName="p-0"
        data-testid="unassigned-orders"
      >
        <DsScrollRegion label="Unassigned partner orders">
          <table className="ds-tbl min-w-[640px]">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Supplier</th>
                <th scope="col">Country</th>
                <th scope="col">Paid</th>
                <th scope="col"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {data.unassigned.length === 0 ? (
                <tr><td colSpan={5} className="text-ods-slate">No paid partner orders are waiting.</td></tr>
              ) : (
                data.unassigned.map((o) => (
                  <tr key={o.id} data-testid="unassigned-row">
                    <td className="font-semibold text-ods-navy">{o.order}</td>
                    <td>{o.suppliers ?? '—'}</td>
                    <td>{countryName(o.country)}</td>
                    <td>{fmtDay(o.created_at)}</td>
                    <td>
                      {o.mixed ? (
                        <StatusPill tone="neutral">Warehouse items: use the warehouse path</StatusPill>
                      ) : (
                        <Button
                          variant="secondary"
                          intent="create"
                          appearance="soft"
                          iconStart={Truck}
                          size="sm"
                          loading={pending}
                          disabled={!canEdit}
                          disabledReason={!canEdit ? 'Needs Dropship division access' : undefined}
                          onClick={() => fixture ? done({ ok: true, message: 'Sent (sample).' }, '') : start(async () => done(await assignPartnerAction(o.id), 'Order sent to the supplier.'))}
                        >
                          Send to supplier<span className="sr-only"> (order {o.order})</span>
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DsScrollRegion>
      </Panel>

      <Panel title="Partner orders" headingLevel={2} bodyClassName="p-0" data-testid="partner-orders">
        <DsScrollRegion label="Partner orders">
          <table className="ds-tbl min-w-[760px]">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Supplier</th>
                <th scope="col">Status</th>
                <th scope="col">Tracking</th>
                <th scope="col">Ship by</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {data.partner_orders.length === 0 ? (
                <tr><td colSpan={6} className="text-ods-slate">No orders have gone to a partner supplier yet.</td></tr>
              ) : (
                data.partner_orders.map((p) => {
                  const st = ORDER_STATUS[p.status];
                  const open = p.status === 'to_ship' || p.status === 'problem';
                  return (
                    <tr key={p.id}>
                      <td className="font-semibold text-ods-navy">{p.order}</td>
                      <td>{p.supplier_code}</td>
                      <td>
                        <StatusPill tone={dsToneFromLegacy(st.tone)}>{p.status === 'cancelled' ? 'Taken back' : st.label}</StatusPill>
                        {p.problem_note ? <div className="text-ods-small text-ods-warning">{p.problem_note}</div> : null}
                      </td>
                      <td>{p.tracking_no ? `${carrierLabel(p.carrier)} · ${p.tracking_no}` : '—'}</td>
                      <td>{p.ship_by ? fmtDay(p.ship_by) : '—'}</td>
                      <td>
                        {open && canEdit ? (
                          <div className="flex items-end gap-2">
                            <Field label={`Reason to take back ${p.order}`} className="w-[200px]">
                              <Input value={reasons[p.id] ?? ''} onChange={(e) => setReasons((r) => ({ ...r, [p.id]: e.target.value }))} />
                            </Field>
                            <Button
                              variant="secondary"
                              intent="destructive"
                              appearance="soft"
                              iconStart={Ban}
                              size="sm"
                              loading={pending}
                              onClick={() => fixture ? done({ ok: true, message: 'Taken back (sample).' }, '') : start(async () => done(await cancelPartnerOrderAction(p.id, reasons[p.id] ?? ''), 'Order taken back.'))}
                            >
                              Take back
                            </Button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </DsScrollRegion>
      </Panel>

      <Panel title="Sources" description="Where products and stock come from" headingLevel={2}>
        <EmptyState
          title="DSers and Alibaba are not connected yet"
          description="Marketplace and order-forwarding connections open in the store-connection release. Nothing is synced and no credentials are stored. Partner suppliers above work through the supplier portal."
          headingLevel={3}
        />
        <p className="m-0 mt-3 text-ods-small text-ods-slate">
          Merchants never see supplier or source names. Full supplier details: <DsInlineLink href="/admin/suppliers">Admin › Suppliers</DsInlineLink>.
        </p>
      </Panel>
    </div>
  );
}

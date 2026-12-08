'use client';
// ODS T9 · Warehouse OS Client rates and quote calculator screen (Part B).
import { useMemo, useState, useTransition } from 'react';
import { CircleCheck, CircleX, Send, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { decideRatesAction, proposeRatesAction } from '@/app/office/warehouse/rates/actions';
import { fmtDate, money } from '@/lib/format';
import { usdOrUnknown } from '../_lib/wh-core';
import { KeyValueList } from './wh-header-ods';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, type Msg } from './wh-ods';

export type RateVersion = {
  id: string;
  plan_code: string;
  warehouse_code: string | null;
  version: number;
  receiving_per_carton_cents: number | null;
  storage_per_pallet_month_cents: number | null;
  storage_per_cbm_month_cents: number | null;
  pick_pack_first_cents: number | null;
  pick_pack_extra_cents: number | null;
  returns_per_item_cents: number | null;
  min_monthly_cents: number | null;
  status: 'pending_approval' | 'active' | 'superseded' | 'rejected';
  note: string | null;
  proposed_by: string;
  approved_by: string | null;
  effective_from: string | null;
  reject_reason: string | null;
  created_at: string;
};

const FEES: [keyof RateVersion, string][] = [
  ['receiving_per_carton_cents', 'Receiving, per carton'],
  ['storage_per_pallet_month_cents', 'Storage, per pallet per month'],
  ['storage_per_cbm_month_cents', 'Storage, per m³ per month'],
  ['pick_pack_first_cents', 'Pick and pack, first item'],
  ['pick_pack_extra_cents', 'Each extra item'],
  ['returns_per_item_cents', 'Returns, per item'],
  ['min_monthly_cents', 'Monthly minimum'],
];

const fmtRate = (x: unknown) => usdOrUnknown(x == null ? null : Number(x), 'Not set');
const numOrNull = (x: unknown) => (x == null ? null : Number(x));

export function RatesScreen({ versions, plans, warehouses, canPropose, isAdmin, me }: {
  versions: RateVersion[];
  plans: { code: string; name: string; description: string | null }[];
  warehouses: { code: string; name: string }[];
  canPropose: boolean;
  isAdmin: boolean;
  me: string;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const active = versions.filter((x) => x.status === 'active');
  const waiting = versions.filter((x) => x.status === 'pending_approval');
  const whName = Object.fromEntries(warehouses.map((w) => [w.code, w.name]));

  const run = (p: Promise<{ ok: boolean; message?: string; error?: string }>, after?: () => void) =>
    start(async () => {
      const r = await p;
      setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Done.') : (r.error ?? 'Something went wrong.') });
      if (r.ok) after?.();
    });

  const [q, setQ] = useState({ plan: plans[0]?.code ?? 'standard', wh: '', orders: '', items: '1', pallets: '', cartons: '', returns: '' });
  const rate = useMemo(
    () =>
      active.find((x) => x.plan_code === q.plan && x.warehouse_code === (q.wh || null)) ??
      active.find((x) => x.plan_code === q.plan && x.warehouse_code === null) ??
      null,
    [active, q.plan, q.wh],
  );

  const quote = useMemo(() => {
    if (!rate) return null;
    const orders = Number(q.orders) || 0;
    const items = Math.max(1, Number(q.items) || 1);
    const pallets = Number(q.pallets) || 0;
    const cartons = Number(q.cartons) || 0;
    const rets = Number(q.returns) || 0;
    const rec = numOrNull(rate.receiving_per_carton_cents);
    const pal = numOrNull(rate.storage_per_pallet_month_cents);
    const p1 = numOrNull(rate.pick_pack_first_cents);
    const px = numOrNull(rate.pick_pack_extra_cents);
    const ret = numOrNull(rate.returns_per_item_cents);

    const parts: [string, number | null][] = [
      ['Receiving', rec == null ? null : cartons * rec],
      ['Storage', pal == null ? null : pallets * pal],
      ['Pick and pack', p1 == null || px == null ? null : orders * (p1 + (items - 1) * px)],
      ['Returns', ret == null ? null : rets * ret],
    ];
    const known = parts.filter(([, c]) => c != null) as [string, number][];
    const sum = known.reduce((s, [, c]) => s + c, 0);
    const min = numOrNull(rate.min_monthly_cents);
    return { parts, total: min != null ? Math.max(sum, min) : sum, minApplied: min != null && sum < min, unknown: parts.some(([, c]) => c == null) };
  }, [rate, q]);

  return (
    <div className="grid min-w-0 gap-5">
      <WhPanel title="Rate card" noPadding testId="wh-rate-card">
        <WhScrollRegion label="3PL rate card">
          <table className="ds-tbl min-w-[760px]">
            <thead>
              <tr>
                <th scope="col">Fee</th>
                {plans.map((p) => (
                  <th key={p.code} scope="col">{p.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FEES.map(([k, label]) => (
                <tr key={k}>
                  <td>{label}</td>
                  {plans.map((p) => {
                    const a = active.find((x) => x.plan_code === p.code && x.warehouse_code === null);
                    return (
                      <td key={p.code} className="font-mono">
                        {a ? fmtRate(a[k]) : 'Not set'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
        <p className="m-0 border-t border-ods-line px-4 py-3 text-ods-small text-ods-slate">
          Prices for all warehouses.{' '}
          {active.some((x) => x.warehouse_code)
            ? `Warehouse prices: ${active
                .filter((x) => x.warehouse_code)
                .map((x) => `${plans.find((p) => p.code === x.plan_code)?.name} at ${whName[x.warehouse_code!] ?? x.warehouse_code}`)
                .join(', ')}.`
            : 'No warehouse has its own prices.'}
        </p>
      </WhPanel>

      {waiting.length > 0 ? (
        <WhPanel title={`Waiting for approval (${waiting.length})`} testId="wh-rates-waiting">
          <div className="flex flex-col gap-3">
            {waiting.map((w) => {
              const mine = w.proposed_by === me;
              return (
                <div key={w.id} className="border-b border-ods-line pb-3 last:border-0 last:pb-0">
                  <p className="m-0 text-ods-body font-semibold text-ods-navy">
                    {plans.find((p) => p.code === w.plan_code)?.name} · {w.warehouse_code ? (whName[w.warehouse_code] ?? w.warehouse_code) : 'All warehouses'} · v{w.version}
                    <span className="font-normal text-ods-slate">
                      {' · '}{fmtDate(w.created_at)}{w.note ? ` · ${w.note}` : ''}
                    </span>
                  </p>
                  <p className="mt-1 mb-0 text-ods-small text-ods-slate">
                    {FEES.map(([k, l]) => `${l}: ${fmtRate(w[k])}`).join(' · ')}
                  </p>
                  {isAdmin ? (
                    rejecting === w.id ? (
                      <form
                        className="mt-2 flex flex-wrap items-end gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          run(decideRatesAction(w.id, 'reject', reason), () => setRejecting(null));
                        }}
                      >
                        <Field label="Why is it rejected?" id={`wh-rate-rej-${w.id}`}>
                          <Input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus />
                        </Field>
                        <Button
                          type="submit"
                          variant="danger"
                          intent="destructive"
                          appearance="solid"
                          iconStart={CircleX}
                          size="sm"
                          disabled={pending || !reason.trim()}
                          disabledReason={!reason.trim() ? 'Enter a reason' : undefined}
                        >
                          Reject
                        </Button>
                        <Button variant="link" intent="secondary" appearance="outline" iconStart={X} size="sm" onClick={() => setRejecting(null)}>Cancel</Button>
                      </form>
                    ) : (
                      <div className="mt-2 flex flex-wrap items-start gap-2">
                        <Button
                          intent="success"
                          appearance="soft"
                          iconStart={CircleCheck}
                          size="sm"
                          disabled={pending || mine}
                          disabledReason={mine ? 'You can’t approve rates you proposed.' : undefined}
                          onClick={() => run(decideRatesAction(w.id, 'approve'))}
                          data-testid={`wh-rates-approve-${w.version}`}
                        >
                          Approve
                        </Button>
                        <Button
                          variant="secondary"
                          intent="destructive"
                          appearance="soft"
                          iconStart={CircleX}
                          size="sm"
                          disabled={pending}
                          onClick={() => {
                            setRejecting(w.id);
                            setReason('');
                          }}
                        >
                          Reject
                        </Button>
                      </div>
                    )
                  ) : (
                    <p className="mt-1 mb-0 text-ods-small text-ods-slate">An admin approves client rates.</p>
                  )}
                </div>
              );
            })}
          </div>
        </WhPanel>
      ) : null}

      {canPropose ? (
        <WhPanel
          title="Propose new rates"
          subtitle="Leave a fee empty if it isn’t set yet. Clients never see a fee as 0 unless you enter 0."
          testId="wh-rates-propose"
        >
          <form
            className="grid grid-cols-1 gap-3 md:grid-cols-3"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              run(proposeRatesAction(fd));
            }}
          >
            <Field label="Plan" id="wh-rp-plan">
              <Select name="plan" defaultValue={plans[0]?.code}>
                {plans.map((p) => (
                  <option key={p.code} value={p.code}>{p.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Warehouse" id="wh-rp-wh">
              <Select name="warehouse" defaultValue="">
                <option value="">All warehouses</option>
                {warehouses.map((w) => (
                  <option key={w.code} value={w.code}>{w.name}</option>
                ))}
              </Select>
            </Field>
            <span className="hidden md:block" aria-hidden="true" />
            <Field label="Receiving, per carton (US$)" id="wh-rp-rcv">
              <Input name="receiving" inputMode="decimal" />
            </Field>
            <Field label="Storage, per pallet per month (US$)" id="wh-rp-pal">
              <Input name="storage_pallet" inputMode="decimal" />
            </Field>
            <Field label="Storage, per m³ per month (US$)" id="wh-rp-cbm">
              <Input name="storage_cbm" inputMode="decimal" />
            </Field>
            <Field label="Pick and pack, first item (US$)" id="wh-rp-pf">
              <Input name="pick_first" inputMode="decimal" />
            </Field>
            <Field label="Each extra item (US$)" id="wh-rp-pe">
              <Input name="pick_extra" inputMode="decimal" />
            </Field>
            <Field label="Returns, per item (US$)" id="wh-rp-ret">
              <Input name="returns" inputMode="decimal" />
            </Field>
            <Field label="Monthly minimum (US$)" id="wh-rp-min" hint="Empty = no minimum">
              <Input name="min_monthly" inputMode="decimal" />
            </Field>
            <div className="md:col-span-2">
              <Field label="Note" id="wh-rp-note">
                <Input name="note" />
              </Field>
            </div>
            <div className="md:col-span-3">
              <Button type="submit" intent="create" appearance="solid" iconStart={Send} size="sm" disabled={pending} data-testid="wh-rates-propose-submit">Propose</Button>
            </div>
          </form>
        </WhPanel>
      ) : null}

      <MsgLine msg={msg} testId="wh-rates-msg" />

      <WhPanel title="Monthly quote" testId="wh-quote">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label="Plan" id="wh-qt-plan">
            <Select value={q.plan} onChange={(e) => setQ({ ...q, plan: e.target.value })}>
              {plans.map((p) => (
                <option key={p.code} value={p.code}>{p.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Warehouse" id="wh-qt-wh">
            <Select value={q.wh} onChange={(e) => setQ({ ...q, wh: e.target.value })}>
              <option value="">All warehouses</option>
              {warehouses.map((w) => (
                <option key={w.code} value={w.code}>{w.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Orders a month" id="wh-qt-ord">
            <Input inputMode="numeric" value={q.orders} onChange={(e) => setQ({ ...q, orders: e.target.value })} />
          </Field>
          <Field label="Items per order" id="wh-qt-itm">
            <Input inputMode="numeric" value={q.items} onChange={(e) => setQ({ ...q, items: e.target.value })} />
          </Field>
          <Field label="Pallets stored" id="wh-qt-pal">
            <Input inputMode="numeric" value={q.pallets} onChange={(e) => setQ({ ...q, pallets: e.target.value })} />
          </Field>
          <Field label="Cartons received" id="wh-qt-car">
            <Input inputMode="numeric" value={q.cartons} onChange={(e) => setQ({ ...q, cartons: e.target.value })} />
          </Field>
          <Field label="Returns" id="wh-qt-ret">
            <Input inputMode="numeric" value={q.returns} onChange={(e) => setQ({ ...q, returns: e.target.value })} />
          </Field>
        </div>

        {!quote ? (
          <p className="mt-3 mb-0 text-ods-body text-ods-slate" data-testid="wh-quote-none">
            This plan has no active rates yet.
          </p>
        ) : (
          <div className="mt-3" data-testid="wh-quote-result">
            <KeyValueList
              rows={[
                ...quote.parts.map(([k, c]) => ({
                  label: k,
                  value: <span className="font-mono">{c == null ? 'Not set' : money(c, 'USD')}</span>,
                })),
                {
                  label: 'Estimated month',
                  value: (
                    <span className="font-mono font-semibold text-ods-navy">
                      {money(quote.total, 'USD')}
                      {quote.minApplied ? ' (monthly minimum)' : ''}
                      {quote.unknown ? ' + fees not set yet' : ''}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        )}
        <p className="mt-2 mb-0 text-ods-small text-ods-slate">Shipping and packaging materials are charged on top, by use.</p>
      </WhPanel>

      <WhPanel title="History" noPadding>
        <WhScrollRegion label="Rate history">
          <table className="ds-tbl min-w-[620px]">
            <thead>
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">Warehouse</th>
                <th scope="col">Version</th>
                <th scope="col">Status</th>
                <th scope="col">Date</th>
              </tr>
            </thead>
            <tbody>
              {versions.length === 0 ? (
                <tr><td colSpan={5} className="text-ods-slate">No rates proposed yet.</td></tr>
              ) : (
                versions.map((x) => (
                  <tr key={x.id}>
                    <td>{plans.find((p) => p.code === x.plan_code)?.name ?? x.plan_code}</td>
                    <td>{x.warehouse_code ? (whName[x.warehouse_code] ?? x.warehouse_code) : 'All'}</td>
                    <td className="font-mono">v{x.version}</td>
                    <td>
                      <WhStatus
                        tone={
                          x.status === 'active'
                            ? 'success'
                            : x.status === 'pending_approval'
                              ? 'warning'
                              : x.status === 'rejected'
                                ? 'danger'
                                : 'neutral'
                        }
                      >
                        {x.status === 'pending_approval' ? 'Waiting' : x.status === 'active' ? 'Active' : x.status === 'rejected' ? 'Rejected' : 'Replaced'}
                      </WhStatus>
                    </td>
                    <td>{fmtDate(x.effective_from ?? x.created_at)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </WhScrollRegion>
      </WhPanel>
    </div>
  );
}

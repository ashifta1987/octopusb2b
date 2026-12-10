'use client';
// Three cost centres — revenue, cost and margin per centre, so the owner can see which one is running expensive.
// Used by Admin › Finance › Cost centres (classic), its ODS twin, and Back Office › Accounts › Cost centres (ODS).
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { DsButton, DsCard, DsInput, DsNotice, DsSelect } from '@/components/dropship-ui';
import { CENTRE_LABEL, COST_ACCOUNTS, type CostCentreReport, type StockItem, type StockWarehouse } from '@/lib/cost-centres';
import { recordCostAction, recordStockPurchaseAction } from './actions';

const usd = (c: number) => `${c < 0 ? '−' : ''}US$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function CostCentresClient({ report, from, to, items, warehouses, canRecord, basePath }: {
  report: CostCentreReport; from: string; to: string; items: StockItem[]; warehouses: StockWarehouse[];
  canRecord: boolean; basePath: string;
}) {
  const worst = [...report.centres].filter((c) => c.revenue_cents > 0 || c.cost_cents > 0)
    .sort((a, b) => (a.margin_pct ?? -1e9) - (b.margin_pct ?? -1e9))[0];
  return (
    <div className="flex flex-col gap-5" data-testid="cost-centres-page">
      <form method="get" action={basePath} className="flex flex-wrap items-end gap-3" data-testid="cc-range">
        <DsInput label="From" type="date" name="from" defaultValue={from} />
        <DsInput label="To" type="date" name="to" defaultValue={to} />
        <DsButton type="submit" variant="secondary">Show</DsButton>
      </form>

      {report.goods_cost_gaps > 0 || report.goods_cost_estimated > 0 ? (
        <DsNotice tone="warn" title="Some goods costs are missing or estimated" testId="cc-cost-gaps">
          {report.goods_cost_gaps > 0 ? `${report.goods_cost_gaps} order${report.goods_cost_gaps === 1 ? '' : 's'} sold with no recorded stock cost — the goods margin is overstated until a purchase is recorded below. ` : ''}
          {report.goods_cost_estimated > 0 ? `${report.goods_cost_estimated} order${report.goods_cost_estimated === 1 ? '' : 's'} used the Sourcing supplier price as an estimate.` : ''}
        </DsNotice>
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        {report.centres.map((c) => (
          <DsCard key={c.centre} title={CENTRE_LABEL[c.centre]} testId={`cc-card-${c.centre}`}>
            <dl className="m-0 grid grid-cols-2 gap-y-1.5 text-[14px]">
              <dt className="text-muted">Revenue</dt><dd className="m-0 text-right font-mono" data-testid={`cc-revenue-${c.centre}`}>{usd(c.revenue_cents)}</dd>
              <dt className="text-muted">Cost</dt><dd className="m-0 text-right font-mono" data-testid={`cc-cost-${c.centre}`}>{usd(c.cost_cents)}</dd>
              <dt className="font-semibold">Margin</dt>
              <dd className={`m-0 text-right font-mono font-semibold ${c.margin_cents < 0 ? 'text-bad' : ''}`} data-testid={`cc-margin-${c.centre}`}>
                {usd(c.margin_cents)}{c.margin_pct != null ? ` · ${c.margin_pct}%` : ''}
              </dd>
            </dl>
            {worst?.centre === c.centre ? <p className="m-0 mt-2 text-[12px] text-warn" data-testid="cc-worst">Lowest margin of the three</p> : null}
            {c.accounts.length ? (
              <table className="ds-tbl mt-3 w-full text-[13px]">
                <tbody>
                  {c.accounts.map((a) => (
                    <tr key={a.code}><td>{a.name || a.code}</td><td className="text-right font-mono">{usd(a.kind === 'expense' ? -a.amount_cents : a.amount_cents)}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="m-0 mt-3 text-[13px] text-muted">Nothing posted in this period.</p>}
          </DsCard>
        ))}
      </div>

      {report.other.length ? (
        <DsCard title="Outside the three centres" subtitle="Refunds, SaaS plans, sourcing and other income — shown so nothing is hidden." testId="cc-other">
          <table className="ds-tbl w-full text-[13px]">
            <tbody>{report.other.map((o) => <tr key={o.code}><td className="font-mono">{o.code}</td><td>{o.kind}</td><td className="text-right font-mono">{usd(o.amount_cents)}</td></tr>)}</tbody>
          </table>
        </DsCard>
      ) : null}

      <p className="m-0 text-[12px] text-muted">
        Duty is never Octopus revenue: the carrier (duties paid) or the buyer (DAP) handles it. Private-pool goods carry no goods
        revenue or cost for Octopus. Self-shipped orders carry no shipping revenue or cost. Carrier costs are the rate card at the
        billed weight; stock cost is the moving average of recorded purchases.
      </p>

      {canRecord ? (
        <div className="grid gap-4 md:grid-cols-2">
          <StockPurchaseForm items={items} warehouses={warehouses} />
          <CostForm />
        </div>
      ) : null}
    </div>
  );
}

function StockPurchaseForm({ items, warehouses }: { items: StockItem[]; warehouses: StockWarehouse[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState({ itemId: items[0]?.item_id ?? '', qty: '', unit: '', note: '', warehouse: warehouses[0]?.code ?? '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const sel = items.find((i) => i.item_id === f.itemId);
  return (
    <DsCard title="Record an Octopus stock purchase" subtitle="Public pool only: what Octopus paid. It sets the goods cost used at the moment of sale." testId="cc-stock-form">
      <form className="grid gap-2" onSubmit={(e) => {
        e.preventDefault(); setMsg(null);
        start(async () => {
          const r = await recordStockPurchaseAction({ itemId: f.itemId, qty: Number(f.qty), unitCostCents: Math.round(Number(f.unit) * 100), note: f.note, warehouse: f.warehouse });
          setMsg({ ok: r.ok, text: r.message });
          if (r.ok) { setF((x) => ({ ...x, qty: '', unit: '', note: '' })); router.refresh(); }
        });
      }}>
        <DsSelect label="Item" value={f.itemId} onChange={(e) => setF((x) => ({ ...x, itemId: e.target.value }))} data-testid="cc-stock-item">
          {items.map((i) => <option key={i.item_id} value={i.item_id}>{i.label}</option>)}
        </DsSelect>
        {sel?.avg_unit_cost_cents != null ? <p className="m-0 text-[12px] text-muted">{`Average cost so far ${usd(sel.avg_unit_cost_cents)} a unit over ${sel.qty_basis} units.`}</p> : null}
        <DsInput label="Quantity bought" type="number" min={1} step={1} value={f.qty} onChange={(e) => setF((x) => ({ ...x, qty: e.target.value }))} required data-testid="cc-stock-qty" />
        <DsInput label="Unit cost (US$)" type="number" min={0} step="0.01" value={f.unit} onChange={(e) => setF((x) => ({ ...x, unit: e.target.value }))} required data-testid="cc-stock-unit" />
        <DsSelect label="Arrived at" value={f.warehouse} onChange={(e) => setF((x) => ({ ...x, warehouse: e.target.value }))} data-testid="cc-stock-warehouse">
          {warehouses.map((w) => <option key={w.code} value={w.code}>{w.label}</option>)}
        </DsSelect>
        <p className="m-0 text-[12px] text-muted">
          The quantity goes on hand here as soon as you record it, and the dropship catalogue can sell it. For goods
          paid for but still in transit, raise a stock notice in the warehouse instead.
        </p>
        <DsInput label="Note (optional)" value={f.note} maxLength={300} onChange={(e) => setF((x) => ({ ...x, note: e.target.value }))} />
        {msg ? <p role="status" className={`m-0 text-[13px] ${msg.ok ? 'text-ok' : 'text-bad'}`} data-testid="cc-stock-msg">{msg.text}</p> : null}
        <DsButton type="submit" loading={pending} disabled={pending || !f.itemId || !f.warehouse} testId="cc-stock-save">Record purchase</DsButton>
      </form>
    </DsCard>
  );
}

function CostForm() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState({ account: COST_ACCOUNTS[0].code, amount: '', memo: '', paidFrom: 'bank' as 'bank' | 'payable' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <DsCard title="Record a cost" subtitle="Warehouse labour, materials and space, or a carrier bill — costs with no automatic source." testId="cc-cost-form">
      <form className="grid gap-2" onSubmit={(e) => {
        e.preventDefault(); setMsg(null);
        start(async () => {
          const r = await recordCostAction({ account: f.account, amountCents: Math.round(Number(f.amount) * 100), memo: f.memo, paidFrom: f.account === 'exp:shipping:carrier' ? f.paidFrom : 'bank' });
          setMsg({ ok: r.ok, text: r.message });
          if (r.ok) { setF((x) => ({ ...x, amount: '', memo: '' })); router.refresh(); }
        });
      }}>
        <DsSelect label="Cost" value={f.account} onChange={(e) => setF((x) => ({ ...x, account: e.target.value }))} data-testid="cc-cost-account">
          {COST_ACCOUNTS.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
        </DsSelect>
        <DsInput label="Amount (US$)" type="number" min={0.01} step="0.01" value={f.amount} onChange={(e) => setF((x) => ({ ...x, amount: e.target.value }))} required data-testid="cc-cost-amount" />
        <DsInput label="What is it?" value={f.memo} maxLength={200} onChange={(e) => setF((x) => ({ ...x, memo: e.target.value }))} required data-testid="cc-cost-memo" />
        {f.account === 'exp:shipping:carrier' ? (
          <DsSelect label="Paid" value={f.paidFrom} onChange={(e) => setF((x) => ({ ...x, paidFrom: e.target.value as 'bank' | 'payable' }))}>
            <option value="bank">Paid from the bank</option>
            <option value="payable">Owed to the carrier (pay later)</option>
          </DsSelect>
        ) : null}
        {msg ? <p role="status" className={`m-0 text-[13px] ${msg.ok ? 'text-ok' : 'text-bad'}`} data-testid="cc-cost-msg">{msg.text}</p> : null}
        <DsButton type="submit" loading={pending} disabled={pending} testId="cc-cost-save">Record cost</DsButton>
      </form>
    </DsCard>
  );
}

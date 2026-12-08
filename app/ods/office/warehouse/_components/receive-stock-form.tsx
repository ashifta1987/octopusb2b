'use client';
// Stock flow · Receive stock (/office/warehouse/inbound/new). Creates a stock notice as "coming in" and writes NO stock:
// quantity is created once, when the delivery is counted in (blind count), then put away.
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { CircleMinus, CirclePlus, Plus, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { DateInput } from '@octopus/ui/components/date-input';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { createStockNoticeAction, searchStockItemsAction, type StockItemHit } from '@/app/office/warehouse/inbound-actions';
import { InlineNotice } from '../../_components/sales-bits';
import { OCTOPUS_OWNER as OCTOPUS, ownerValue, parseOwnerValue, type NoticeOwner } from './notice-owner';
import { MsgLine, WhPanel, WhScrollRegion, type Msg } from './wh-ods';

export type { NoticeOwner } from './notice-owner';
type Line = { key: number; hit: StockItemHit; qty: string; cartons: string };

export const optionsText = (o: Record<string, string> | null | undefined) => (o ? Object.values(o).filter(Boolean).join(' / ') : '');

function ProductSearch({ orgId, ownerId, taken, onPick }: {
  orgId: string | null; ownerId: string | null; taken: Set<string>; onPick: (h: StockItemHit) => void;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<StockItemHit[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [searching, start] = useTransition();
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    const mine = ++seq.current;
    if (term.length < 2) return;
    const t = setTimeout(() => {
      start(async () => {
        const r = await searchStockItemsAction(orgId, term, ownerId);
        if (mine !== seq.current) return;
        setHits(r.hits);
        setErr(r.ok ? null : (r.error ?? 'Search failed.'));
      });
    }, 250);
    return () => clearTimeout(t);
  }, [q, orgId, ownerId]);

  const shown = q.trim().length < 2 ? [] : hits;
  return (
    <div className="flex flex-col gap-2" data-testid="wh-new-search">
      <Field
        label="Add a product"
        hint={orgId ? 'Search this client’s SKUs by code, name or barcode.'
          : ownerId ? 'Search this merchant’s private products by model no. or name.'
          : 'Search Fast ship dropship products by model no. or name.'}
        id="wh-new-search-q"
      >
        <Input value={q} onChange={(e) => setQ(e.target.value)} loading={searching} placeholder="e.g. DS-000002" autoComplete="off" />
      </Field>
      {err ? <InlineNotice tone="danger" role="alert">{err}</InlineNotice> : null}
      {q.trim().length >= 2 && !searching && shown.length === 0 && !err ? (
        <p className="m-0 text-ods-small text-ods-slate" role="status">No products match “{q.trim()}”.</p>
      ) : null}
      {shown.length > 0 ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-ods-line rounded-ods-control border border-ods-line p-0" aria-label="Search results">
          {shown.map((h) => {
            const used = taken.has(h.item_id);
            return (
              <li key={h.item_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="font-mono text-ods-small font-semibold text-ods-navy">{h.model_no}</div>
                  <div className="truncate text-ods-small text-ods-slate">
                    {[h.title, optionsText(h.options)].filter(Boolean).join(' · ') || 'No name'}
                    {h.product_status && h.product_status !== 'active' ? ` · ${h.product_status}` : ''}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  intent="create"
                  appearance="soft"
                  iconStart={Plus}
                  disabled={used}
                  disabledReason={used ? 'Already on this notice' : undefined}
                  onClick={() => { onPick(h); setQ(''); setHits([]); }}
                  data-testid={`wh-new-pick-${h.model_no}`}
                >
                  Add
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export function ReceiveStockForm({ warehouses, defaultWarehouse, owners, today }: {
  warehouses: { code: string; name: string }[]; defaultWarehouse: string; owners: NoticeOwner[]; today: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const [warehouse, setWarehouse] = useState(defaultWarehouse);
  const [owner, setOwner] = useState(OCTOPUS);
  const [supplierRef, setSupplierRef] = useState('');
  const [date, setDate] = useState(today);
  const [lines, setLines] = useState<Line[]>([]);
  const [adding, setAdding] = useState(true);
  const nextKey = useRef(1);

  const { orgId, ownerId } = parseOwnerValue(owner);
  const totalUnits = lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  const totalCartons = lines.reduce((s, l) => s + (Number(l.cartons) || 0), 0);
  const badLine = lines.find((l) => !/^\d+$/.test(l.qty) || Number(l.qty) <= 0 || !/^\d+$/.test(l.cartons));
  const why = !warehouse ? 'Choose the warehouse'
    : !date ? 'Choose the expected date'
    : lines.length === 0 ? 'Add at least one product'
    : badLine ? 'Every line needs units above 0 and cartons (0 or more)'
    : totalCartons === 0 ? 'Enter the cartons on at least one line'
    : undefined;

  const changeOwner = (v: string) => {
    if (v === owner) return;
    setOwner(v);
    setLines([]);  // a client's SKUs, a merchant's private products and Octopus products never mix on one notice
    setAdding(true);
    const pref = owners.find((o) => ownerValue(o) === v)?.preferred_warehouse;
    if (pref && warehouses.some((w) => w.code === pref)) setWarehouse(pref);
  };

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <form
        className="flex min-w-0 flex-col gap-4"
        data-testid="wh-new-notice-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (why) return;
          start(async () => {
            const r = await createStockNoticeAction({
              warehouse, orgId, ownerId, supplierRef, expectedDate: date,
              lines: lines.map((l) => ({ itemId: l.hit.item_id, skuId: l.hit.sku_id, qty: Number(l.qty), cartons: Number(l.cartons) })),
            });
            setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Created.') : (r.error ?? 'Something went wrong.') });
            if (r.ok) {
              const code = (r.data as { code: string }).code;
              router.push(`/office/warehouse/receive/${code}`);
            }
          });
        }}
      >
        <WhPanel title="Notice" testId="wh-new-notice-head">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Warehouse" required id="wh-new-wh">
              <Select value={warehouse} onChange={(e) => setWarehouse(e.target.value)}>
                {warehouses.map((w) => <option key={w.code} value={w.code}>{w.name} ({w.code})</option>)}
              </Select>
            </Field>
            <Field label="Stock owner" required id="wh-new-owner" hint="Our own dropship stock, a 3PL client’s stock, or a merchant’s private stock.">
              <Select value={owner} onChange={(e) => changeOwner(e.target.value)} data-testid="wh-new-owner">
                <option value={OCTOPUS}>Octopus stock (our dropship stock)</option>
                {owners.map((o) => <option key={ownerValue(o)} value={ownerValue(o)}>{o.name}</option>)}
              </Select>
            </Field>
            <Field label="Supplier reference" optional id="wh-new-ref" hint="PO or supplier invoice number. Staff only.">
              <Input value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} maxLength={120} data-testid="wh-new-ref" />
            </Field>
            <Field label="Expected date" required id="wh-new-date">
              <DateInput value={date} min={today} onChange={(e) => setDate(e.target.value)} data-testid="wh-new-date" />
            </Field>
          </div>
        </WhPanel>

        <WhPanel title="Products" subtitle="Units expected per product, and how many cartons they come in." noPadding testId="wh-new-lines">
          {lines.length > 0 ? (
            <WhScrollRegion label="Products on this notice">
              <table className="ds-tbl min-w-[640px]">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Variant</th>
                    <th scope="col" className="w-[130px]">Units</th>
                    <th scope="col" className="w-[110px]">Cartons</th>
                    <th scope="col" className="w-[90px]"><span className="sr-only">Remove</span></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.key} data-testid={`wh-new-line-${l.hit.model_no}`}>
                      <td>
                        <div className="font-mono font-semibold text-ods-navy">{l.hit.model_no}</div>
                        <div className="text-ods-small text-ods-slate">{l.hit.title ?? '—'}</div>
                      </td>
                      <td>{optionsText(l.hit.options) || '—'}</td>
                      <td>
                        <Input
                          aria-label={`Units of ${l.hit.model_no}`}
                          inputMode="numeric"
                          value={l.qty}
                          onChange={(e) => setLines((xs) => xs.map((x) => (x.key === l.key ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))}
                          data-testid="wh-new-line-qty"
                        />
                      </td>
                      <td>
                        <Input
                          aria-label={`Cartons of ${l.hit.model_no}`}
                          inputMode="numeric"
                          value={l.cartons}
                          onChange={(e) => setLines((xs) => xs.map((x) => (x.key === l.key ? { ...x, cartons: e.target.value.replace(/\D/g, '') } : x)))}
                          data-testid="wh-new-line-cartons"
                        />
                      </td>
                      <td>
                        <Button variant="link" intent="destructive" appearance="soft" iconStart={CircleMinus} size="sm" onClick={() => setLines((xs) => xs.filter((x) => x.key !== l.key))}>Remove</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </WhScrollRegion>
          ) : null}
          <div className="flex flex-col gap-3 p-4">
            {adding ? (
              <ProductSearch
                orgId={orgId}
                ownerId={ownerId}
                taken={new Set(lines.map((l) => l.hit.item_id))}
                onPick={(hit) => {
                  setLines((xs) => [...xs, { key: nextKey.current++, hit, qty: '', cartons: '1' }]);
                  setAdding(false);
                }}
              />
            ) : (
              <div>
                <Button variant="secondary" intent="create" appearance="outline" iconStart={Plus} onClick={() => setAdding(true)} data-testid="wh-new-add-line">Add line</Button>
              </div>
            )}
          </div>
        </WhPanel>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" intent="create" appearance="solid" iconStart={CirclePlus} disabled={pending || Boolean(why)} disabledReason={why} loading={pending} data-testid="wh-new-submit">
            Create stock notice
          </Button>
          <Button variant="ghost" intent="secondary" appearance="outline" iconStart={X} href="/office/warehouse/inbound">Cancel</Button>
        </div>
        <MsgLine msg={msg} testId="wh-new-msg" />
      </form>

      <aside className="flex flex-col gap-4" aria-label="What happens next">
        <WhPanel title="Total expected" testId="wh-new-total">
          <div className="text-ods-h1 font-bold leading-tight text-ods-navy tabular-nums" data-testid="wh-new-total-units">
            {totalUnits.toLocaleString('en-US')} units
          </div>
          <div className="text-ods-small text-ods-slate">
            {lines.length} product{lines.length === 1 ? '' : 's'} · {totalCartons.toLocaleString('en-US')} carton{totalCartons === 1 ? '' : 's'}
          </div>
          <div className="mt-3">
            <InlineNotice tone="warning" testId="wh-new-expected-warning">
              This is what you <strong className="text-ods-navy">expect</strong>, not stock on hand. Nothing can be sold or picked until
              the delivery is counted in.
            </InlineNotice>
          </div>
        </WhPanel>
        <WhPanel title="How stock arrives" testId="wh-new-steps">
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {[
              ['Notice created', 'Status “Coming in”. No stock yet.'],
              ['At the dock', 'The delivery is checked in at a dock slot.'],
              ['Counted in', 'A blind count, without the expected number. A difference is recounted by someone else; only then is stock on hand.'],
              ['Put away', 'Units are scanned into bins. This moves stock; it never changes the quantity.'],
            ].map(([t, d], i) => (
              <li key={t} className="flex gap-3">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-ods-navy text-ods-small font-bold text-white" aria-hidden="true">{i + 1}</span>
                <div>
                  <div className="font-semibold text-ods-navy">{t}</div>
                  <div className="text-ods-small text-ods-slate">{d}</div>
                </div>
              </li>
            ))}
          </ol>
        </WhPanel>
      </aside>
    </div>
  );
}

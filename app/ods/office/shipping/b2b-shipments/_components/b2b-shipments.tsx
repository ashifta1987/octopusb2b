'use client';
// ODS T9
/**
 * ODS T9 · B2B shipments list (Part 7.6: KPI strip + status tabs + grid; shipment details in a 460 px drawer).
 * Includes FOB/CIF Bill of Lading status & "Release BL" action in the drawer (DB-enforced payment clearance gate).
 */
import dynamic from 'next/dynamic';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ActivityFeed } from '@octopus/ui/components/timeline';
import { CircleCheck, Printer, Send, Truck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { FilterPills } from '@octopus/ui/components/filter-pills';
import { Input } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { OctopusDataGrid, type GridColumn } from '@octopus/ui/components/data-grid';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { formatDate } from '@octopus/ui/format';
import { money } from '@/lib/format';
import { BL_RELEASE_STATE_LABEL, BL_TYPE_LABEL, isOrderBlIncoterm, type BlReleaseState, type BlType } from '@/lib/orders/gates';
import { packFallback } from '@/lib/warehouse-retire';
import { humanStatus, orderLink, shipmentColumnIds, shipmentStatusName, type B2bAccess, type B2bView, type ReadyRow, type ShipmentRow } from '../_lib/shipping-core';
import { InlineNotice, KeyValueList } from '../../../_components/sales-bits';

const Drawer = dynamic(() => import('@octopus/ui/components/drawer').then((m) => m.Drawer));

export type B2bShipmentsProps = {
  access: B2bAccess;
  view: B2bView;
  shipments: ShipmentRow[];
  ready: ReadyRow[];
  whMember: boolean;
  base: string;
  loading?: boolean;
  error?: boolean;
  sample?: boolean;
  /** Fixtures: open this shipment's drawer on load. */
  initialOpenId?: string | null;
  releaseBl?: (shipmentId: string, input: { releaseState: 'released' | 'telex_released' | 'surrendered'; blNumber?: string; reason?: string; orderId?: string }) => Promise<{ ok: boolean; error?: string; message?: string }>;
};

export function B2bShipments({ access: a, view, shipments, ready, whMember, base, loading, error, sample, initialOpenId = null, releaseBl }: B2bShipmentsProps) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [openId, setOpenId] = useState<string | null>(initialOpenId);
  const [blNum, setBlNum] = useState('');
  const [blErr, setBlErr] = useState<string | null>(null);
  const [blMsg, setBlMsg] = useState<string | null>(null);
  const go = (h: string) => { if (!sample) start(() => router.replace(h)); };
  const exceptions = shipments.filter((x) => x.status === 'exception');
  const rows = view === 'exceptions' ? exceptions : shipments;
  const open = shipments.find((x) => x.id === openId) ?? null;
  const allowed = new Set(shipmentColumnIds(a));
  const at = (h: string) => `${base}${base.includes('?') ? '&' : '?'}${h}`;
  const createHref = (id: string) => (sample ? at(`order=${id}`) : `${base}?order=${id}`);

  const openDrawer = (r: ShipmentRow) => {
    setBlErr(null);
    setBlMsg(null);
    setBlNum(r.blNumber ?? '');
    setOpenId(r.id);
  };

  const triggerReleaseBl = (sh: ShipmentRow, state: 'released' | 'telex_released' | 'surrendered') => {
    if (!releaseBl) return;
    setBlErr(null);
    setBlMsg(null);
    start(async () => {
      const res = await releaseBl(sh.id, { releaseState: state, blNumber: blNum.trim() || sh.blNumber || undefined, orderId: sh.order?.id });
      if (!res.ok) {
        setBlErr(res.error ?? 'Could not release BL');
        return;
      }
      setBlMsg(res.message ?? 'Bill of Lading released');
      if (!sample) router.refresh();
    });
  };

  const all: GridColumn<ShipmentRow>[] = [
    { id: 'code', header: 'Shipment', accessor: (r) => r.code, width: 130, cell: (r) => <span className="font-mono font-semibold text-ods-navy">{r.code}</span> },
    {
      id: 'order', header: 'Order', accessor: (r) => r.order?.code ?? r.dropshipOrder ?? '', width: 150,
      cell: (r) => {
        const l = orderLink(r, whMember, packFallback);
        return <span className="inline-flex items-center gap-1">{r.isDropship && !r.order ? <span className="text-ods-small text-ods-slate">Dropship</span> : null}{l.href ? <a href={l.href} onClick={(e) => e.stopPropagation()} className="font-mono text-ods-blue underline">{l.label}</a> : <span className="font-mono">{l.label}</span>}</span>;
      },
    },
    { id: 'carrier', header: 'Carrier', accessor: (r) => r.carrierName ?? '', width: 130, cell: (r) => r.carrierName ?? '—' },
    { id: 'service', header: 'Service', accessor: (r) => r.serviceCode ?? '', width: 130, cell: (r) => <span className="truncate">{r.serviceCode ?? '—'}</span> },
    {
      id: 'waybill',
      header: 'Waybill',
      accessor: (r) => r.trackingNo ?? '',
      width: 190,
      cell: (r) => (
        <span className="flex flex-col leading-tight">
          <span className="font-mono">{r.trackingNo ?? '—'}</span>
          {r.blReleaseState && r.blReleaseState !== 'not_applicable' ? (
            <span className="text-ods-small text-ods-slate">
              BL {r.blNumber ?? 'pending'} · {BL_RELEASE_STATE_LABEL[r.blReleaseState as BlReleaseState] ?? r.blReleaseState}
            </span>
          ) : null}
        </span>
      ),
    },
    { id: 'rate', header: 'Rate', accessor: (r) => r.rateCents ?? 0, numeric: true, width: 110, cell: (r) => (r.rateCents == null ? '—' : money(r.rateCents, r.rateCurrency)) },
    {
      id: 'last',
      header: 'Last event',
      accessor: (r) => r.at,
      width: 260,
      wrap: true,
      cell: (r) => (
        <div className="min-w-0 leading-tight">
          <div className="truncate">{r.events[0]?.description ?? '—'}</div>
          <div className="text-ods-small text-ods-slate">{formatDate(r.at)}</div>
          {r.events.length > 0 ? (
            <details className="mt-1" onClick={(e) => e.stopPropagation()}>
              <summary className="inline-flex min-h-6 cursor-pointer items-center text-ods-small font-medium text-ods-blue underline max-ods-tablet:min-h-11">
                All events ({r.events.length})
              </summary>
              <ul className="m-0 mt-1 list-disc space-y-0.5 ps-4 text-ods-small text-ods-slate">
                {r.events.map((e, i) => (
                  <li key={i}>
                    {humanStatus(e.status)}
                    {e.description ? ` · ${e.description}` : ''} · {formatDate(e.occurred_at)}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ),
    },
    { id: 'status', header: 'Status', accessor: (r) => shipmentStatusName(r.status), width: 210, cell: (r) => <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><StatusPill status={shipmentStatusName(r.status)} /><span className="text-ods-small text-ods-slate">{humanStatus(r.status)}</span></span> },
    { id: 'label', header: 'Label', accessor: (r) => (r.labelUrl ? 1 : 0), width: 90, cell: (r) => (r.labelUrl ? <a href={r.labelUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="font-semibold text-ods-blue underline">Label</a> : '—') },
  ];
  const cols = all.filter((c) => allowed.has(c.id));

  const readyCols: GridColumn<ReadyRow>[] = [
    { id: 'code', header: 'Order', accessor: (r) => r.code, width: 220, cell: (r) => <span className="flex min-w-0 flex-col leading-tight"><span className="font-mono font-semibold">{r.code}</span><span className="truncate text-ods-small text-ods-slate">{r.title}</span></span> },
    { id: 'buyer', header: 'Buyer', accessor: (r) => r.buyer ?? '', width: 200, cell: (r) => <span className="truncate">{r.buyer ?? '—'} <span className="text-ods-slate">{r.buyerCountry ?? ''}</span></span> },
    ...(a.canSeeSuppliers ? [{ id: 'supplier', header: 'Supplier', accessor: (r: ReadyRow) => r.supplierCode ?? '', width: 120, cell: (r: ReadyRow) => <span className="font-mono">{r.supplierCode ?? '—'}</span> }] : []),
    { id: 'value', header: 'Value', accessor: (r) => r.totalCents, numeric: true, width: 130, cell: (r) => money(r.totalCents, r.currency) },
    { id: 'incoterm', header: 'Incoterm', accessor: (r) => r.incoterm ?? '', width: 100, cell: (r) => r.incoterm ?? '—' },
    { id: 'since', header: 'Ready since', accessor: (r) => r.readySince, width: 130, cell: (r) => formatDate(r.readySince) },
    ...(a.canEdit ? [{ id: 'create', header: 'Action', accessor: () => '', width: 160, sortable: false, cell: (r: ReadyRow) => <Button size="sm" intent="create" appearance="soft" iconStart={Truck} href={createHref(r.id)}>Create shipment</Button> }] : []),
  ];

  const tabs = [
    { id: 'shipments', label: 'Shipments', count: shipments.length },
    { id: 'exceptions', label: 'Exceptions', count: exceptions.length },
    ...(a.canSeeReadyToShip ? [{ id: 'ready', label: 'Ready to ship', count: ready.length }] : []),
  ];

  const readySection = a.canSeeReadyToShip && view !== 'exceptions' ? (
    <section data-testid="b2b-ready" aria-label="Ready to ship" className="min-w-0">
      <OctopusDataGrid
        label="Ready to ship"
        rows={ready}
        columns={readyCols}
        getRowId={(r) => r.id}
        rowNumber={(r) => r.code}
        loading={loading || pending}
        error={error ? 'We couldn’t load the orders ready to ship.' : undefined}
        onRetry={sample ? undefined : () => router.refresh()}
        emptyTitle="No orders ready to ship"
        emptyDescription="Orders appear here once the balance is paid (or when FOB/CIF orders are ready for Order BL shipment)."
        onOpenRow={a.canEdit ? (r) => (sample ? undefined : router.push(createHref(r.id))) : undefined}
        defaultSort={{ id: 'since', desc: false }}
        defaultPageSize={25}
        pagination
        hotkeys={view === 'ready'}
        headingLevel={2}
        data-testid="b2b-ready-grid"
      />
    </section>
  ) : null;

  const openHasBl = Boolean(open && (isOrderBlIncoterm(open.orderIncoterm) || open.blType || (open.blReleaseState && open.blReleaseState !== 'not_applicable')));
  const openRel = (open?.blReleaseState ?? 'held') as BlReleaseState;
  const openReleased = openRel === 'released' || openRel === 'telex_released' || openRel === 'surrendered';

  return (
    <div className="grid min-w-0 gap-3">
      <KpiStrip
        variant="strip"
        label="B2B shipping"
        loading={loading}
        items={[
          ...(a.canSeeReadyToShip ? [{ label: 'Ready to ship', value: ready.length }] : []),
          { label: 'In transit', value: shipments.filter((x) => shipmentStatusName(x.status) === 'Shipped').length },
          { label: 'Exceptions', value: exceptions.length },
          { label: 'Delivered', value: shipments.filter((x) => x.status === 'delivered').length, hint: 'of the latest 50' },
        ]}
        data-testid="b2b-kpis"
      />
      {exceptions.length > 0 && view !== 'exceptions' ? (
        <InlineNotice tone="danger" role="status" testId="b2b-exceptions">
          <b>{exceptions.length} exception{exceptions.length === 1 ? '' : 's'}:</b> {exceptions.map((x) => `${x.trackingNo ?? x.code}${x.order?.code ? ` (${x.order.code})` : x.dropshipOrder ? ` (${x.dropshipOrder})` : ''}: ${x.events[0]?.description ?? 'exception'}`).join(' · ')}
        </InlineNotice>
      ) : null}
      <FilterPills label="View" mode="single" allowEmpty={false} value={[view]} onChange={(ids) => go(ids[0] === 'shipments' ? base : at(`view=${ids[0]}`))} items={tabs} data-testid="b2b-tabs" />
      {view === 'ready' ? (
        readySection
      ) : (
        <>
          {readySection}
          <section data-testid="b2b-shipments" aria-label={view === 'exceptions' ? 'Exceptions' : 'Shipments'} className="min-w-0">
            <OctopusDataGrid
              label={view === 'exceptions' ? 'Exceptions' : 'Shipments'}
              rows={rows}
              columns={cols}
              getRowId={(r) => r.id}
              rowNumber={(r) => r.code}
              loading={loading || pending}
              error={error ? 'We couldn’t load the shipments.' : undefined}
              onRetry={sample ? undefined : () => router.refresh()}
              emptyTitle={view === 'exceptions' ? 'No exceptions' : 'No shipments yet'}
              emptyDescription="Tracking events come from the carrier (webhook, with an hourly check)."
              onOpenRow={(r) => openDrawer(r)}
              onOpenInDrawer={(r) => openDrawer(r)}
              defaultSort={{ id: 'last', desc: true }}
              defaultPageSize={50}
              pageSizes={[25, 50, 100]}
              pagination
              headingLevel={2}
              data-testid="b2b-shipments-grid"
            />
          </section>
        </>
      )}
      <p className="m-0 text-ods-small text-ods-slate">Tracking events come from the carrier (webhook, with an hourly check). Older shipments of Dropship orders are listed for reference; new warehouse parcels are tracked in Dispatch and freight.</p>
      {open ? (
        <Drawer
          open
          onClose={() => setOpenId(null)}
          width={460}
          title={`Shipment ${open.code}`}
          description={`Waybill ${open.trackingNo ?? '—'}`}
          data-testid="b2b-shipment-drawer"
          footer={open.labelUrl ? <div className="flex justify-end"><Button size="sm" intent="utility" appearance="solid" iconStart={Printer} href={open.labelUrl} target="_blank">Print label (10 × 15 cm)</Button></div> : undefined}
        >
          <div className="grid gap-3">
            <div className="flex items-center gap-2"><StatusPill status={shipmentStatusName(open.status)} /><span className="text-ods-small text-ods-slate">{humanStatus(open.status)}</span></div>
            <KeyValueList columns={1} rows={[
              ['Order', (() => { const l = orderLink(open, whMember, packFallback); return l.href ? <a href={l.href} className="font-mono text-ods-blue underline">{l.label}</a> : l.label; })()],
              ...(a.canSeeCarrier ? [['Carrier', open.carrierName], ['Service', open.serviceCode]] as [string, string | null][] : []),
              ...(a.canSeeRates ? [['Rate', open.rateCents == null ? null : money(open.rateCents, open.rateCurrency)]] as [string, string | null][] : []),
              ['Last update', formatDate(open.at)],
            ]} />
            {openHasBl ? (
              <div className="grid gap-2 rounded-ods-control border border-ods-line bg-ods-canvas p-3 text-ods-small" data-testid="drawer-bl-panel">
                <div className="flex items-center justify-between gap-2">
                  <b className="text-ods-navy">Bill of Lading</b>
                  <StatusPill tone={openReleased ? 'success' : open.orderBalanceCleared ? 'info' : 'warning'}>
                    {BL_RELEASE_STATE_LABEL[openRel] ?? openRel}
                  </StatusPill>
                </div>
                <div>Type: <b>{BL_TYPE_LABEL[(open.blType ?? 'order') as BlType] ?? open.blType ?? 'Order BL'}</b> · Consignee: <b>{open.blConsignee ?? 'To order'}</b></div>
                <div>BL number: <span className="font-mono font-semibold">{open.blNumber ?? 'Pending'}</span></div>
                {a.canEdit && !openReleased && releaseBl ? (
                  <div className="grid gap-2 border-t border-ods-line pt-2">
                    <Field label="BL number">
                      <Input value={blNum} onChange={(e) => setBlNum(e.target.value)} placeholder="OOLU202611001" className="font-mono" data-testid="drawer-bl-number" />
                    </Field>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" intent="success" appearance="solid" iconStart={CircleCheck} loading={pending} onClick={() => triggerReleaseBl(open, 'released')} data-testid="drawer-release-bl-btn">Release BL</Button>
                      <Button size="sm" variant="secondary" intent="success" appearance="outline" iconStart={Send} loading={pending} onClick={() => triggerReleaseBl(open, 'telex_released')} data-testid="drawer-telex-bl-btn">Telex release</Button>
                      <Button size="sm" variant="secondary" intent="success" appearance="outline" iconStart={CircleCheck} loading={pending} onClick={() => triggerReleaseBl(open, 'surrendered')} data-testid="drawer-surrender-bl-btn">Surrender</Button>
                    </div>
                  </div>
                ) : null}
                {blMsg ? <InlineNotice tone="success">{blMsg}</InlineNotice> : null}
                {blErr ? <InlineNotice tone="danger" role="alert">{blErr}</InlineNotice> : null}
              </div>
            ) : null}
            <section aria-labelledby="b2b-ev">
              <h3 id="b2b-ev" className="m-0 mb-1 text-ods-body font-semibold text-ods-navy">Tracking events ({open.events.length})</h3>
              <ActivityFeed label="Tracking events" showTime emptyTitle="No tracking events yet"
                items={open.events.map((e, i) => ({ id: `e${i}`, title: `${humanStatus(e.status)}${e.description ? ` · ${e.description}` : ''}`, date: e.occurred_at, tone: e.status === 'delivered' ? 'success' : e.status === 'exception' || e.status === 'returned' ? 'danger' : 'info' }))} />
            </section>
          </div>
        </Drawer>
      ) : null}
    </div>
  );
}

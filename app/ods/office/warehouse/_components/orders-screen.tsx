'use client';
// ODS T9 · Warehouse OS Orders board (Part B).
import { FileInput, RefreshCw } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { importDropshipAction, retryAllocationAction } from '@/app/office/warehouse/order-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import { ORDER_STATUS, SOURCE_TEXT, selfShipText, type OrdersBoard } from '@/lib/warehouse-orders';
import { DgBadge, OrderLink, OrderStatusBadge } from './wh-header-ods';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, WhTileGrid, useRun } from './wh-ods';

const TILES: [string, string[]][] = [
  ['Waiting for stock', ['new']],
  ['Ready to pick', ['allocated']],
  ['Picking', ['picking']],
  ['Ready to pack', ['picked', 'packing']],
  ['Exceptions', ['exception']],
];

export function OrdersScreen({ board }: { board: OrdersBoard }) {
  const { pending, msg, run } = useRun();
  const t = useRun();

  return (
    <div className="grid min-w-0 gap-4">
      <WhTileGrid
        label="Orders by step"
        colsClass="grid-cols-2 sm:grid-cols-5"
        items={TILES.map(([label, keys]) => ({
          label,
          value: keys.reduce((n, k) => n + (board.counts[k] ?? 0), 0),
          testId: `wh-orders-tile-${keys[0]}`,
        }))}
      />

      {board.can_import ? (
        <WhPanel
          title="Dropship orders handed to the warehouse"
          subtitle="Paid Octopus Dropship orders whose stock is reserved (or received from sourcing). Bring them in to pick and pack here."
          testId="wh-dropship-ready"
        >
          {board.dropship_ready.length === 0 ? (
            <p className="m-0 text-ods-small text-ods-slate" data-testid="wh-dropship-none">No Dropship order is waiting.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {board.dropship_ready.map((d) => (
                <li
                  key={d.id}
                  className="flex flex-wrap items-center gap-3 rounded-ods-card border border-ods-line bg-ods-canvas p-3"
                  data-testid={`wh-dropship-${d.order_number}`}
                >
                  <span className="font-mono font-semibold text-ods-navy">{d.order_number}</span>
                  <span className="text-ods-small text-ods-slate">
                    {d.items} item(s) · {d.units} unit(s) · paid order from {fmtWh(d.created_at)}
                  </span>
                  <Button
                    variant="secondary"
                    intent="utility"
                    appearance="soft"
                    iconStart={FileInput}
                    size="sm"
                    disabled={pending}
                    className="ml-auto"
                    data-testid={`wh-dropship-import-${d.order_number}`}
                    onClick={() => run(() => importDropshipAction(d.id))}
                  >
                    Bring in
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2">
            <MsgLine msg={msg} testId="wh-dropship-msg" />
          </div>
        </WhPanel>
      ) : null}

      {board.orders.length === 0 ? (
        <div data-testid="wh-orders-empty">
          <WhPanel>
            <EmptyState
              title="No orders here"
              description="Client orders arrive from the portal (form or CSV); Dropship orders are brought in above."
              headingLevel={2}
            />
          </WhPanel>
        </div>
      ) : (
        <WhPanel title="Orders" noPadding testId="wh-orders-table">
          <WhScrollRegion label="Warehouse orders">
            <table className="ds-tbl min-w-[900px]">
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Source</th>
                  <th scope="col">Ship to</th>
                  <th scope="col">Units</th>
                  <th scope="col">Warehouse</th>
                  <th scope="col">Status</th>
                  <th scope="col">Received</th>
                </tr>
              </thead>
              <tbody>
                {board.orders.map((o) => (
                  <tr key={o.id} data-testid={`wh-order-row-${o.code}`}>
                    <td>
                      <OrderLink code={o.code} />
                      {(o.external_ref || o.store_order) ? (
                        <div className="text-ods-small text-ods-slate">{o.store_order ?? o.external_ref}</div>
                      ) : null}
                    </td>
                    <td>{o.owner}</td>
                    <td>{SOURCE_TEXT[o.source] ?? o.source}</td>
                    <td>{o.ship_name} · {o.ship_country}</td>
                    <td className="tabular-nums">
                      {o.units}
                      {o.picked > 0 && o.status !== 'packed' ? (
                        <div className="text-ods-small text-ods-slate">{o.picked} picked</div>
                      ) : null}
                    </td>
                    <td className="font-mono">{o.warehouse_code}</td>
                    <td>
                      <div className="flex flex-col items-start gap-1">
                        <OrderStatusBadge status={o.status} />
                        <DgBadge kinds={o.dg_kinds} />
                        {o.override_locked ? <WhStatus tone="danger">Override locked</WhStatus> : null}
                        {o.store_order_cancelled ? <WhStatus tone="danger">Dropship order cancelled</WhStatus> : null}
                        {selfShipText(o) ? <WhStatus tone="info" testId={`wh-self-ship-${o.code}`}>{selfShipText(o)}</WhStatus> : null}
                        {o.status === 'new' ? (
                          <Button
                            variant="link"
                            intent="utility"
                            appearance="soft"
                            iconStart={RefreshCw}
                            size="sm"
                            disabled={t.pending}
                            onClick={() => t.run(() => retryAllocationAction(o.id, o.code))}
                            data-testid={`wh-retry-${o.code}`}
                          >
                            Check stock again
                          </Button>
                        ) : null}
                      </div>
                    </td>
                    <td>{fmtWh(o.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </WhScrollRegion>
        </WhPanel>
      )}

      <MsgLine msg={t.msg} testId="wh-orders-msg" />

      <p className="m-0 text-ods-small text-ods-slate">
        Status words:{' '}
        {Object.entries(ORDER_STATUS)
          .filter(([k]) => !['labelled', 'shipped'].includes(k))
          .map(([, v]) => v[0])
          .join(' · ')}
        . Labels and hand-over come with dispatch.
      </p>
    </div>
  );
}

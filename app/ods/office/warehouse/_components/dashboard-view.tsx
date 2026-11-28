// ODS T9 · Warehouse OS Dashboard view (server/client-safe, Part B).
import { fmtDate } from '@/lib/format';
import { WhStatusPill } from './wh-header-ods';
import { WhPanel, WhTileGrid } from './wh-ods';
import { whKpiSlug, type WhTone } from '../_lib/wh-core';

export type Dash = {
  units_on_hand: number;
  units_reserved: number;
  movements_today: number;
  handoffs_open: number;
  handoffs_exception: number;
  shipments_open: number;
  shipments_exception: number;
  outbox: { pending: number; dead: number; last_processed_at: string | null };
};

export function WarehouseDashboardView({ accessLabel, dash, yunMode }: { accessLabel: string; dash: Dash; yunMode: string }) {
  const tiles = [
    {
      label: 'Units in stock',
      value: Number(dash.units_on_hand).toLocaleString('en-US'),
      hint: `${Number(dash.units_reserved)} reserved`,
      testId: `wh-tile-${whKpiSlug('Units in stock')}`,
    },
    {
      label: 'Stock movements today',
      value: Number(dash.movements_today).toLocaleString('en-US'),
      hint: 'China time',
      testId: `wh-tile-${whKpiSlug('Stock movements today')}`,
    },
    {
      label: 'Open handoffs',
      value: Number(dash.handoffs_open).toLocaleString('en-US'),
      hint: `${Number(dash.handoffs_exception)} with a problem`,
      testId: `wh-tile-${whKpiSlug('Open handoffs')}`,
    },
    {
      label: 'Shipments on the way',
      value: Number(dash.shipments_open).toLocaleString('en-US'),
      hint: `${Number(dash.shipments_exception)} exceptions · all warehouses`,
      testId: `wh-tile-${whKpiSlug('Shipments on the way')}`,
    },
  ];

  const outboxOk = Number(dash.outbox.dead) === 0;
  const connections: { name: string; what: string; tone: WhTone; state: string }[] = [
    { name: 'Octopus B2B (sourcing)', what: 'Stock notices and quality reports', tone: outboxOk ? 'success' : 'warning', state: outboxOk ? 'Connected' : `${dash.outbox.dead} failed event(s)` },
    { name: 'Make My Brand', what: 'Branded products and packaging', tone: outboxOk ? 'success' : 'warning', state: outboxOk ? 'Connected' : 'Check events' },
    { name: 'Octopus Dropship', what: 'Store orders in, tracking back', tone: outboxOk ? 'success' : 'warning', state: outboxOk ? `Connected · ${dash.outbox.pending} waiting` : 'Check events' },
    { name: 'YunExpress', what: 'Labels and tracking · accounts per warehouse in Carriers and rules', tone: 'info', state: yunMode },
    { name: '4PX', what: 'Labels and tracking · accounts per warehouse in Carriers and rules', tone: 'info', state: 'Per warehouse' },
  ];

  return (
    <div className="grid min-w-0 gap-4">
      <WhTileGrid label="Today" items={tiles} />

      <WhPanel title="Connections" subtitle="What reaches the warehouse and what goes back." testId="wh-connections">
        <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-2 xl:grid-cols-3">
          {connections.map((c) => (
            <li
              key={c.name}
              className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2 rounded-ods-card border border-ods-line bg-ods-canvas p-3"
            >
              <div className="min-w-0 flex-[1_1_140px]">
                <div className="text-ods-body font-semibold text-ods-navy">{c.name}</div>
                <div className="text-ods-small text-ods-slate">{c.what}</div>
              </div>
              <WhStatusPill tone={c.tone}>{c.state}</WhStatusPill>
            </li>
          ))}
        </ul>
        <p className="mt-3 mb-0 text-ods-small text-ods-slate">
          Last event processed: {dash.outbox.last_processed_at ? fmtDate(dash.outbox.last_processed_at, true) : 'none yet'}
        </p>
        <p className="sr-only">{accessLabel}</p>
      </WhPanel>
    </div>
  );
}

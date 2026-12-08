'use client';
// ODS T9 · Warehouse OS Inbound stock notices screen (Part B).
import { useState } from 'react';
import { CirclePlus } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { ASN_STATUS, SOURCE_LABEL, fmtDay, fmtWh, loadText, type AsnRow } from '@/lib/warehouse-inbound';
import { WhInlineLink } from './wh-header-ods';
import { WhPanel, WhScrollRegion, WhStatus } from './wh-ods';

const FILTERS: [string, string, string[]][] = [
  ['open', 'Coming in', ['submitted', 'booked']],
  ['dock', 'At the dock', ['arrived', 'receiving']],
  ['received', 'Received', ['received']],
  ['cancelled', 'Cancelled', ['cancelled']],
];

export function InboundScreen({ asns, warehouseNames, canCreate = false }: { asns: AsnRow[]; warehouseNames: Record<string, string>; canCreate?: boolean }) {
  const [filter, setFilter] = useState('open');
  const statuses = FILTERS.find((f) => f[0] === filter)?.[2] ?? [];
  const list = asns.filter((a) => statuses.includes(a.status));

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter stock notices">
        {FILTERS.map(([k, label, st]) => {
          const active = filter === k;
          return (
            <button
              key={k}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(k)}
              data-testid={`wh-inbound-filter-${k}`}
              className={`inline-flex min-h-ods-control items-center gap-1.5 rounded-ods-pill border px-3.5 text-ods-table font-semibold whitespace-nowrap transition-colors ${
                active
                  ? 'border-ods-navy bg-ods-navy text-white hover:bg-ods-navy-hover'
                  : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:bg-ods-canvas'
              }`}
            >
              {label} ({asns.filter((a) => st.includes(a.status)).length})
            </button>
          );
        })}
      </div>

      <WhPanel title="Stock notices" noPadding testId="wh-inbound-list">
        {list.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="No stock notices here"
              description={canCreate
                ? 'Clients send notices from the Send stock tab of their portal. For our own stock, or a delivery a client told you about, create one here.'
                : 'Clients send notices from the Send stock tab of their portal.'}
              action={canCreate ? (
                <Button href="/office/warehouse/inbound/new" variant="secondary" intent="create" appearance="solid" size="lg" iconStart={CirclePlus} data-testid="wh-inbound-empty-new">New stock notice</Button>
              ) : undefined}
              headingLevel={3}
            />
          </div>
        ) : (
          <WhScrollRegion label="Stock notices">
            <table className="ds-tbl min-w-[860px]">
              <thead>
                <tr>
                  <th scope="col">Notice</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Warehouse</th>
                  <th scope="col">Arrives</th>
                  <th scope="col">Load</th>
                  <th scope="col">Products</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {list.map((a) => {
                  const [label, tone] = ASN_STATUS[a.status] ?? [a.status, 'neutral'];
                  return (
                    <tr key={a.id} data-testid={`wh-inbound-row-${a.code}`}>
                      <td>
                        <WhInlineLink href={`/office/warehouse/receive/${a.code}`} className="font-mono">
                          {a.code}
                        </WhInlineLink>
                        {a.client_note ? (
                          <div className="max-w-[220px] truncate text-ods-small text-ods-slate" title={a.client_note}>
                            {a.client_note}
                          </div>
                        ) : null}
                      </td>
                      <td>{a.org_name ?? SOURCE_LABEL[a.source] ?? a.source}</td>
                      <td>{warehouseNames[a.warehouse_code] ?? a.warehouse_code}</td>
                      <td>
                        <div>{fmtDay(a.expected_date)}</div>
                        {a.booked_slot_at ? (
                          <div className="text-ods-small text-ods-slate">Slot {fmtWh(a.booked_slot_at)} China time</div>
                        ) : null}
                      </td>
                      <td>{loadText(a.cartons, a.pallets) || '—'}</td>
                      <td className="tabular-nums">
                        {a.lines} · {a.units == null ? '—' : Number(a.units).toLocaleString('en-US')} units
                      </td>
                      <td className="whitespace-nowrap">
                        <WhStatus tone={tone}>{label}</WhStatus>
                        {a.attention > 0 ? (
                          <div className="mt-1">
                            <WhStatus tone="warning">{a.attention} to check</WhStatus>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </WhScrollRegion>
        )}
      </WhPanel>
    </div>
  );
}

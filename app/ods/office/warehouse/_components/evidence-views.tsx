// ODS T9 · Warehouse OS Packing Evidence list & detail views (server/client-safe, Part B).
import { Search } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Panel } from '@octopus/ui/components/card';
import { fmtWh } from '@/lib/warehouse-inbound';
import { EVIDENCE_KINDS, SCAN_RESULT, grams, type EvidenceBoard, type OrderDetail } from '@/lib/warehouse-orders';
import {
  DgBadge,
  EvidenceGallery,
  KeyValueList,
  OrderLink,
  OrderStatusBadge,
  WhInlineLink,
  WhStatusPill,
} from './wh-header-ods';

export function EvidenceListView({ board, q }: { board: EvidenceBoard; q: string }) {
  return (
    <div className="grid min-w-0 gap-4">
      <Panel headingLevel={2} data-testid="wh-evidence-retention">
        <p className="m-0 text-ods-body text-ods-text">
          Packing photos are kept for{' '}
          {board.retention.map((r) => `${r.days} days at ${r.name}`).join(', ') || 'the set period'}, then removed.
          Clients see the photos of their own orders in the portal.
        </p>
        <form method="get" className="mt-3 flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy">
            <span>Order number</span>
            <input
              name="q"
              defaultValue={q}
              placeholder="WO-000123 or client ref"
              autoComplete="off"
              className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text"
            />
          </label>
          <Button type="submit" variant="secondary" intent="secondary" appearance="outline" iconStart={<Search className="act-i" aria-hidden="true" />} size="sm">Find</Button>
        </form>
      </Panel>

      {board.orders.length === 0 ? (
        <div data-testid="wh-evidence-empty">
          <Panel headingLevel={2}>
            <EmptyState
              title="No packed parcels yet"
              description="Every parcel closed at the packing station shows here with its proof."
              headingLevel={2}
            />
          </Panel>
        </div>
      ) : (
        <Panel title="Packed parcels" headingLevel={2} bodyClassName="p-0" data-testid="wh-evidence-table">
          <div tabIndex={0} role="region" aria-label="Packed parcels" className="ds-scroll overflow-x-auto">
            <table className="ds-tbl min-w-[860px]">
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Packed</th>
                  <th scope="col">Weight</th>
                  <th scope="col">Photos</th>
                  <th scope="col">Kept until</th>
                </tr>
              </thead>
              <tbody>
                {board.orders.map((o) => {
                  const diff = o.expected_weight_g != null && o.measured_weight_g != null ? o.measured_weight_g - o.expected_weight_g : null;
                  const complete = EVIDENCE_KINDS.every((k) => o.kinds.includes(k));
                  return (
                    <tr key={o.id} data-testid={`wh-evidence-row-${o.code}`}>
                      <td>
                        <OrderLink code={o.code} href={`/office/warehouse/evidence/${o.code}`} />
                        {o.external_ref ? <div className="text-ods-small text-ods-slate">{o.external_ref}</div> : null}
                      </td>
                      <td>{o.owner}</td>
                      <td>{fmtWh(o.packed_at)}</td>
                      <td>
                        <div>{grams(o.measured_weight_g)}</div>
                        {o.expected_weight_g != null ? (
                          <div className="text-ods-small text-ods-slate">
                            expected {grams(o.expected_weight_g)}{diff != null ? ` (${diff > 0 ? '+' : ''}${diff} g)` : ''}
                          </div>
                        ) : null}
                        {o.override ? <div className="mt-1"><WhStatusPill tone="warning">Supervisor approved</WhStatusPill></div> : null}
                      </td>
                      <td>
                        <span className="mr-2 tabular-nums">{o.photos} ·</span>
                        <WhStatusPill tone={complete ? 'success' : 'danger'}>
                          {complete ? 'Complete' : 'Missing'}
                        </WhStatusPill>
                      </td>
                      <td>{fmtWh(o.retention_until)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}

export function EvidenceDetailView({ detail: d }: { detail: OrderDetail }) {
  const o = d.order;
  const packScans = d.scans.filter((s) => s.station === 'pack').reverse();
  const diff = o.expected_weight_g != null && o.measured_weight_g != null ? o.measured_weight_g - o.expected_weight_g : null;
  const kept = d.evidence.length ? d.evidence.map((e) => e.retention_until).sort()[0] : null;

  return (
    <div className="grid min-w-0 gap-4">
      <Panel
        title="Weight check"
        headingLevel={2}
        data-testid="wh-evidence-weights"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <OrderStatusBadge status={o.status} />
            <DgBadge kinds={o.dg_kinds} />
          </div>
        }
      >
        <KeyValueList
          rows={[
            { label: 'Box', value: o.box ? `${o.box.name} · empty ${grams(o.box.tare_g)}` : '—' },
            { label: 'Expected', value: o.expected_weight_g == null ? 'Unknown' : `${grams(o.expected_weight_g)} ± ${o.tolerance_g} g` },
            {
              label: 'Measured',
              value: (
                <span data-testid="wh-evidence-measured">
                  {grams(o.measured_weight_g)}{diff != null ? ` (${diff > 0 ? '+' : ''}${diff} g)` : ''}
                </span>
              ),
            },
            {
              label: 'Result',
              value: o.override_by_name ? (
                <WhStatusPill tone="warning">Approved by {o.override_by_name}: “{o.override_reason}”</WhStatusPill>
              ) : o.measured_weight_g != null ? (
                <WhStatusPill tone="success">Inside tolerance</WhStatusPill>
              ) : (
                '—'
              ),
            },
            ...(o.has_dangerous_goods ? [{ label: 'Battery mark', value: o.battery_mark ? 'Applied' : 'Not applied' }] : []),
            { label: 'Packed', value: `${fmtWh(o.packed_at)}${o.packed_by_name ? ` · ${o.packed_by_name}` : ''}` },
            {
              label: 'Proof kept until',
              value: (
                <span data-testid="wh-evidence-kept">
                  {kept ? fmtWh(kept) : '—'} ({d.settings.retention_days} days at this warehouse)
                </span>
              ),
            },
          ]}
        />
        <p className="mt-3 mb-0">
          <WhInlineLink href={`/office/warehouse/orders/${o.code}`}>Order detail and history</WhInlineLink>
        </p>
      </Panel>

      <Panel title="Photos" headingLevel={2} data-testid="wh-evidence-photos">
        <EvidenceGallery items={d.evidence} />
      </Panel>

      <Panel title="Packing scan log" headingLevel={2} bodyClassName="p-0" data-testid="wh-evidence-scans">
        <div tabIndex={0} role="region" aria-label="Packing scan log" className="ds-scroll overflow-x-auto">
          <table className="ds-tbl min-w-[520px]">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Scanned</th>
                <th scope="col">Result</th>
                <th scope="col">By</th>
              </tr>
            </thead>
            <tbody>
              {packScans.length === 0 ? (
                <tr><td colSpan={4} className="text-ods-slate">No scans.</td></tr>
              ) : (
                packScans.map((s, i) => (
                  <tr key={i}>
                    <td>{fmtWh(s.at)}</td>
                    <td className="font-mono">{s.code}</td>
                    <td>
                      <WhStatusPill tone={s.result === 'ok' ? 'success' : 'danger'}>
                        {s.result === 'ok' ? SCAN_RESULT.ok : (SCAN_RESULT[s.result] ?? s.result)}
                      </WhStatusPill>
                    </td>
                    <td>{s.by_name ?? '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

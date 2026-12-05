'use client';
// Shipping › Dropshipping queues (migration 306): one read-only view of both shipping options. Shipping coordinates and
// observes; every row links to the warehouse screen where the physical step is done. No action is performed here.
import Link from 'next/link';
import { DsBadge, DsCard, DsEmptyState } from '@/components/dropship-ui';
import type { DropshipQueues, OctopusRow, SelfShipRow } from '@/lib/shipping-queues';

const SELF_STAGE: Record<SelfShipRow['stage'], { label: string; tone: 'warn' | 'info' | 'ok' | 'neutral' | 'bad' }> = {
  awaiting_payment: { label: 'Awaiting payment', tone: 'neutral' },
  awaiting_ready: { label: 'Awaiting ready (pick and pack)', tone: 'warn' },
  ready: { label: 'Ready for collection', tone: 'info' },
  booked: { label: 'Collection booked', tone: 'info' },
  collected: { label: 'Collected', tone: 'ok' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};
const OCT_STAGE: Record<OctopusRow['stage'], { label: string; tone: 'warn' | 'info' | 'ok' | 'neutral' | 'bad' }> = {
  awaiting_pick_pack: { label: 'Awaiting pick and pack', tone: 'warn' },
  packed: { label: 'Packed · needs a label', tone: 'info' },
  labelled: { label: 'Labelled · to hand over', tone: 'info' },
  dispatched: { label: 'Dispatched', tone: 'ok' },
  exception: { label: 'Exception', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—');

export function DropshipQueuesScreen({ data }: { data: DropshipQueues }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2" data-testid="ship-queues">
      <DsCard noPadding title={`Self ship · ${data.self_ship.length}`} subtitle="The customer's courier collects from our warehouse (FCA)." testId="ship-queue-self">
        {data.self_ship.length === 0 ? <DsEmptyState icon="package" title="No self-ship orders" description="Orders the customer's courier collects appear here." /> : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Self ship queue">
            <table className="ds-tbl min-w-[560px] w-full text-[13px]">
              <thead><tr><th scope="col">Order</th><th scope="col">Stage</th><th scope="col">Courier · date</th><th scope="col">Next step</th></tr></thead>
              <tbody>
                {data.self_ship.map((r) => (
                  <tr key={r.store_order_id} data-testid={`ship-self-${r.order_number}`}>
                    <td><span className="font-mono font-semibold">{r.order_number}</span>{r.wh_order_code ? <span className="block text-muted">{r.wh_order_code}</span> : null}</td>
                    <td><DsBadge tone={SELF_STAGE[r.stage].tone}>{SELF_STAGE[r.stage].label}</DsBadge>
                      {r.stage === 'collected' && r.collected_by_name ? <span className="block text-muted">{`by ${r.collected_by_name}${r.has_proof ? ' · proof on file' : ''}`}</span> : null}</td>
                    <td>{r.carrier_name ? `${r.carrier_name}${r.carrier_ref ? ` · ${r.carrier_ref}` : ''}` : 'Not booked'}<span className="block text-muted">{day(r.collection_date)}</span></td>
                    <td><Link href={r.next_href} className="font-semibold text-coral-text underline" data-testid={`ship-self-next-${r.order_number}`}>
                      {r.next_href.startsWith('/office/warehouse/collections') ? 'Collections' : 'Warehouse order'}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DsCard>
      <DsCard noPadding title={`Octopus shipping · ${data.octopus_shipping.length}`} subtitle="Octopus ships through its carrier partners." testId="ship-queue-octopus">
        {data.octopus_shipping.length === 0 ? <DsEmptyState icon="truck" title="No Octopus-shipping orders" description="Dropship orders Octopus ships appear here." /> : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Octopus shipping queue">
            <table className="ds-tbl min-w-[560px] w-full text-[13px]">
              <thead><tr><th scope="col">Order</th><th scope="col">Stage</th><th scope="col">Service · manifest</th><th scope="col">Next step</th></tr></thead>
              <tbody>
                {data.octopus_shipping.map((r) => (
                  <tr key={r.store_order_id} data-testid={`ship-oct-${r.order_number}`}>
                    <td><span className="font-mono font-semibold">{r.order_number}</span><span className="block text-muted">{r.wh_order_code}</span></td>
                    <td><DsBadge tone={OCT_STAGE[r.stage].tone}>{OCT_STAGE[r.stage].label}</DsBadge>
                      {r.stage === 'dispatched' ? <span className="block text-muted">{day(r.dispatched_at)}</span> : null}</td>
                    <td>{r.carrier_service ?? '—'}<span className="block text-muted">{r.manifest_no ?? r.dispatch_code ?? ''}</span></td>
                    <td><Link href={r.next_href} className="font-semibold text-coral-text underline" data-testid={`ship-oct-next-${r.order_number}`}>
                      {r.next_href.startsWith('/office/shipping/dispatch') ? 'Dispatch' : 'Warehouse order'}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DsCard>
    </div>
  );
}

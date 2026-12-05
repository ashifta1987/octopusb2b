// 307 · Shipping › Shipping rates: route coverage by destination and method — not per product. Shows where dropship
// products have an active route, whether an active rate card prices it (if not, Octopus shipping is not offered there and
// customers can only self ship), and whether duties-paid routes have a duty table entry.
import { DsCard } from '@/components/dropship-ui';
import { createClient } from '@/lib/supabase/server';

type Lane = { country: string; method: string; products: number; live_products: number; ddp_routes: number; rate_card: boolean; duty_entry: boolean };

export async function RouteCoverageCard() {
  const sb = await createClient();
  const { data, error } = await sb.rpc('ship_route_coverage');
  if (error) return null;
  const lanes = (data ?? []) as Lane[];
  const gaps = lanes.filter((l) => !l.rate_card).length;
  return (
    <DsCard noPadding title="Route coverage" testId="route-coverage"
      subtitle={lanes.length === 0 ? 'No dropship product has an active route yet.'
        : gaps ? `${gaps} of ${lanes.length} destination-and-method lanes have products but no active rate card — Octopus shipping is not offered there.`
        : `All ${lanes.length} lanes with products have an active rate card.`}>
      {lanes.length ? (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Route coverage">
          <table className="ds-tbl w-full min-w-[560px] text-[13px]">
            <thead><tr><th scope="col">Destination</th><th scope="col">Method</th><th scope="col">Products (live)</th><th scope="col">Rate card</th><th scope="col">Duty table (DDP routes)</th></tr></thead>
            <tbody>
              {lanes.map((l) => (
                <tr key={`${l.country}-${l.method}`} data-testid={`route-coverage-${l.country}-${l.method}`}>
                  <td className="font-mono">{l.country}</td>
                  <td>{l.method}</td>
                  <td>{`${l.products} (${l.live_products})`}</td>
                  <td>{l.rate_card ? <span className="ds-badge ds-badge-ok">Active</span> : <span className="ds-badge ds-badge-warn">No rate card</span>}</td>
                  <td>{l.ddp_routes === 0 ? <span className="text-muted">No DDP routes</span> : l.duty_entry ? 'Entry on file' : <span className="text-muted">No entry (duty is the carrier&rsquo;s)</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </DsCard>
  );
}

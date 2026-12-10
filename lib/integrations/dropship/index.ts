import { createAdminClient } from '@/lib/supabase/server';
import type { DropshipReadiness, ReadinessCheck } from './types';

export type { DropshipReadiness, ReadinessCheck } from './types';

/** Events the pump has not cleared within this long mean the reservation path is not running. */
const OUTBOX_STALE_MINUTES = 10;

/**
 * Octopus Dropship is our own module, not an outside service: there is no host to call and no
 * credential to present. "Connected" here therefore means ready — every piece an order needs is
 * in place — and the test is a read-only probe of those pieces.
 *
 * Reads go through the admin client on purpose. The probe reports on the division as a whole, not
 * on what the signed-in member of staff happens to be allowed to see, so a narrower account cannot
 * make the platform look broken. Nothing is written here; the caller records the outcome through
 * record_integration_test.
 */
export async function checkDropshipReadiness(): Promise<DropshipReadiness> {
  const sb = createAdminClient();

  const [products, routes, rateCards, feeVersions, markets, stock, staleEvents] = await Promise.all([
    sb.from('dropship_products').select('id', { count: 'exact', head: true }).eq('status', 'active'),
    sb.from('dropship_routes').select('destination_country', { count: 'exact', head: true }).eq('is_active', true),
    sb.from('shipping_rate_cards').select('id', { count: 'exact', head: true }).eq('active', true),
    sb.from('fee_versions').select('id', { count: 'exact', head: true }).eq('status', 'active'),
    sb.from('dropship_markets').select('country', { count: 'exact', head: true }),
    sb.from('warehouse_stock').select('item_id', { count: 'exact', head: true }).gt('on_hand_qty', 0),
    sb
      .from('domain_events')
      .select('id', { count: 'exact', head: true })
      .in('db_status', ['pending', 'retry'])
      .lt('available_at', new Date(Date.now() - OUTBOX_STALE_MINUTES * 60_000).toISOString()),
  ]);

  // A query that errors is reported as a failed check rather than silently counted as zero: an
  // unreadable table is itself a reason the module is not ready.
  const n = (r: { count: number | null; error: unknown }) => (r.error ? null : (r.count ?? 0));
  const unreadable = (what: string) => `${what} could not be read.`;

  const nProducts = n(products);
  const nRoutes = n(routes);
  const nCards = n(rateCards);
  const nFees = n(feeVersions);
  const nMarkets = n(markets);
  const nStock = n(stock);
  const nStale = n(staleEvents);

  const checks: ReadinessCheck[] = [
    {
      key: 'catalogue',
      label: 'Products published',
      ok: (nProducts ?? 0) > 0,
      blocking: true,
      detail:
        nProducts === null
          ? unreadable('The catalogue')
          : nProducts > 0
            ? `${nProducts} active product${nProducts === 1 ? '' : 's'}.`
            : 'No active product: every product is still a draft, so merchants see an empty catalogue.',
    },
    {
      key: 'routes',
      label: 'Shipping routes open',
      ok: (nRoutes ?? 0) > 0,
      blocking: true,
      detail:
        nRoutes === null
          ? unreadable('Shipping routes')
          : nRoutes > 0
            ? `${nRoutes} active route${nRoutes === 1 ? '' : 's'}.`
            : 'No active route, so nothing can be quoted to any destination.',
    },
    {
      key: 'rate_cards',
      label: 'Carrier rate card in force',
      ok: (nCards ?? 0) > 0,
      blocking: true,
      detail:
        nCards === null
          ? unreadable('Rate cards')
          : nCards > 0
            ? `${nCards} active rate card${nCards === 1 ? '' : 's'}.`
            : 'No active rate card, so landed cost cannot be worked out.',
    },
    {
      key: 'fees',
      label: 'Fee version active',
      ok: (nFees ?? 0) > 0,
      blocking: true,
      detail:
        nFees === null
          ? unreadable('Fee versions')
          : nFees > 0
            ? 'A fee version is active.'
            : 'No active fee version: pick, pack and packaging would be left out of every quote.',
    },
    {
      key: 'markets',
      label: 'Selling countries set',
      ok: (nMarkets ?? 0) > 0,
      blocking: true,
      detail:
        nMarkets === null
          ? unreadable('Selling countries')
          : nMarkets > 0
            ? `${nMarkets} merchant market row${nMarkets === 1 ? '' : 's'}.`
            : 'No merchant has a selling country, so the catalogue has nowhere to quote to.',
    },
    {
      key: 'outbox',
      label: 'Order event pump running',
      // Stock is reserved when store_order.paid is processed. A backlog means paid orders are not
      // reserving stock, which is why this blocks rather than warns.
      ok: (nStale ?? 1) === 0,
      blocking: true,
      detail:
        nStale === null
          ? unreadable('The order event queue')
          : nStale === 0
            ? 'No event waiting longer than ten minutes.'
            : `${nStale} order event${nStale === 1 ? '' : 's'} stuck for over ${OUTBOX_STALE_MINUTES} minutes: paid orders are not reserving stock.`,
    },
    {
      // Self-ship and supplier-fulfilled lines do not draw on our own stock, so an empty warehouse
      // is a warning rather than a fault.
      key: 'stock',
      label: 'Stock on hand',
      ok: (nStock ?? 0) > 0,
      blocking: false,
      detail:
        nStock === null
          ? unreadable('Warehouse stock')
          : nStock > 0
            ? `${nStock} item${nStock === 1 ? '' : 's'} with stock on hand.`
            : 'Nothing on hand: only self-ship and supplier-fulfilled lines can be sold.',
    },
  ];

  const failed = checks.filter((c) => c.blocking && !c.ok);
  const warned = checks.filter((c) => !c.blocking && !c.ok);

  const summary = failed.length
    ? `Not ready. ${failed.map((c) => c.detail).join(' ')}`
    : `Ready. ${nProducts} active product${nProducts === 1 ? '' : 's'}, ${nRoutes} route${nRoutes === 1 ? '' : 's'}, ${nCards} rate card${nCards === 1 ? '' : 's'}.${warned.length ? ` Warning: ${warned.map((c) => c.detail).join(' ')}` : ''}`;

  return { ok: failed.length === 0, summary, checks };
}

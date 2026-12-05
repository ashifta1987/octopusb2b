import { Suspense } from 'react';
import { createClient } from '@/lib/supabase/server';
import { DsEmptyState, DsPageHeader, DsSkeleton, DsCard } from '@/components/dropship-ui';
import { requireDropshipV2Merchant } from '@/lib/dropship';
import { PrivateStockList, type MerchantPool } from './private-stock-client';

export const metadata = { title: 'Private stock · Octopus Dropship' };

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="ds-card">
          <DsSkeleton immediate />
        </div>
      }
    >
      <PrivateStockPage />
    </Suspense>
  );
}

const one = <T,>(x: unknown) => ((Array.isArray(x) ? x[0] : x) as T | null | undefined) ?? null;
const num = (x: unknown) => (x == null ? null : Number(x));

/**
 * 298 · the merchant's private stock pools: stock they buy up front, kept in our warehouse, sold only by them.
 * Reads private_pools / stock_purchases under the merchant's own session (row-level security: their company only).
 * No supplier or factory is ever named here.
 */
async function PrivateStockPage() {
  const { session } = await requireDropshipV2Merchant('/account/dropship/private-stock');
  const sb = await createClient();
  const orgId = session.org!.id;
  const [pools, purchases, stock] = await Promise.all([
    sb.from('private_pools')
      .select('id, code, status, requested_qty, wants_branding, target_market, agreed_unit_cost_cents, agreed_qty, storage_free_days, storage_terms, abandonment_clause, quote_note, storage_free_until, created_at, products(title)')
      .eq('merchant_id', orgId)
      .order('created_at', { ascending: false })
      .limit(100),
    sb.from('stock_purchases')
      .select('id, private_pool_id, qty, total_cents, paid_at, title_transferred_at, created_at, documents(number, status)')
      .eq('merchant_id', orgId)
      .order('created_at', { ascending: false }),
    sb.rpc('pp_my_private_stock'),
  ]);
  const onHand = ((stock.data ?? []) as { variant_id: string; model_no: string; title: string; on_hand: number; reserved: number }[]);
  if (pools.error) throw new Error(`Could not load your private stock: ${pools.error.message}`);

  const byPool = new Map<string, MerchantPool['purchase']>();
  for (const p of purchases.data ?? []) {
    const k = p.private_pool_id as string;
    if (byPool.has(k)) continue; // newest first
    byPool.set(k, {
      totalCents: Number(p.total_cents),
      invoiceNumber: one<{ number?: string }>(p.documents)?.number ?? null,
      paidAt: (p.paid_at as string | null) ?? null,
      titleAt: (p.title_transferred_at as string | null) ?? null,
    });
  }
  const rows: MerchantPool[] = (pools.data ?? []).map((r) => {
    // a quote waiting for internal approval is kept out of the merchant's reach by the database (299: pending_quote); the
    // status check is a second guard
    const shown = r.status !== 'requested';
    return {
      id: r.id as string,
      code: r.code as string,
      status: r.status as string,
      product: one<{ title?: string }>(r.products)?.title ?? null,
      requestedQty: num(r.requested_qty),
      wantsBranding: Boolean(r.wants_branding),
      targetMarket: (r.target_market as string | null) ?? null,
      unitCents: shown ? num(r.agreed_unit_cost_cents) : null,
      qty: shown ? num(r.agreed_qty) : null,
      freeDays: shown ? num(r.storage_free_days) : null,
      storageTerms: shown ? (r.storage_terms as string | null) ?? null : null,
      abandonment: shown ? (r.abandonment_clause as string | null) ?? null : null,
      quoteNote: shown ? (r.quote_note as string | null) ?? null : null,
      freeUntil: (r.storage_free_until as string | null) ?? null,
      createdAt: r.created_at as string,
      purchase: byPool.get(r.id as string) ?? null,
    };
  });

  return (
    <div className="flex flex-col gap-5" data-testid="dropship-private-stock-page">
      <DsPageHeader
        title="Private stock"
        subtitle="Stock you buy up front. We keep it in our warehouse and ship your orders from it. Only you can see and sell it."
        icon="package"
      />
      {rows.length === 0 ? (
        <DsCard>
          <DsEmptyState
            title="No private stock yet"
            description="Open a product in the Shop and choose “Request private dropshipping”. We send you a price for your quantity and the storage terms."
            icon="package"
            actionLabel="Browse the Shop"
            actionHref="/shop"
          />
        </DsCard>
      ) : (
        <PrivateStockList rows={rows} />
      )}
      {onHand.length > 0 && (
        <DsCard title="On hand in our warehouse" testId="private-stock-on-hand">
          <table className="ds-tbl">
            <thead><tr><th scope="col">Product</th><th scope="col">Model</th><th scope="col">On hand</th><th scope="col">Reserved for orders</th></tr></thead>
            <tbody>
              {onHand.map((r) => (
                <tr key={r.variant_id}><td>{r.title}</td><td className="font-mono">{r.model_no}</td><td>{r.on_hand}</td><td>{r.reserved}</td></tr>
              ))}
            </tbody>
          </table>
        </DsCard>
      )}
    </div>
  );
}

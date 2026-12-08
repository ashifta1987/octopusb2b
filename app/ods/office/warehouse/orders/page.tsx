// ODS T9 · Warehouse OS Orders route in the ODS Back Office frame (Part B).
import { Suspense } from 'react';
import { Button } from '@octopus/ui/components/button';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { ORDER_STATUS, SOURCE_TEXT, type OrdersBoard } from '@/lib/warehouse-orders';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { WhPanel } from '../_components/wh-ods';
import { OrdersScreen } from '../_components/orders-screen';

export const metadata = { title: 'Orders · Warehouse' };

const STATUSES = ['open', 'new', 'allocated', 'picking', 'picked', 'packing', 'exception', 'packed', 'cancelled'];
const SOURCES = ['client', 'dropship', 'client_portal', 'client_csv'];

async function Content({ searchParams }: { searchParams: Promise<{ status?: string; source?: string; q?: string }> }) {
  const access = await requireWarehouseStaff('/office/warehouse/orders');
  const sp = await searchParams;
  const status = sp.status && STATUSES.includes(sp.status) ? sp.status : 'open';
  const source = sp.source && SOURCES.includes(sp.source) ? sp.source : '';
  const q = (sp.q ?? '').trim().slice(0, 64);
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_orders_board', {
    p_warehouse: access.current?.code ?? null,
    p_status: status,
    p_source: source || null,
    p_q: q || null,
  });
  if (error) throw new Error(`Could not load orders: ${error.message}`);
  const board = data as OrdersBoard;

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-orders-page">
      <WhOdsHeader
        access={access}
        title="Orders"
        subtitle={`${access.current ? access.current.name : 'All warehouses'} · client orders and Octopus Dropship orders, from received to packed.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button href="/office/warehouse/pick" variant="secondary" intent="secondary" appearance="outline" size="sm" data-testid="wh-go-pick">Picking</Button>
            <Button href="/office/warehouse/pack" variant="secondary" intent="secondary" appearance="outline" size="sm" data-testid="wh-go-pack">Packing station</Button>
          </div>
        }
      />

      <WhPanel testId="wh-orders-filters">
        <form method="get" className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4">
          <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy">
            <span>Status</span>
            <select name="status" defaultValue={status} className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text">
              <option value="open">All open</option>
              {STATUSES.filter((s) => s !== 'open').map((s) => (
                <option key={s} value={s}>{ORDER_STATUS[s]?.[0] ?? s}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy">
            <span>Source</span>
            <select name="source" defaultValue={source} className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text">
              <option value="">All sources</option>
              <option value="client">3PL clients</option>
              {SOURCES.filter((s) => s !== 'client').map((s) => (
                <option key={s} value={s}>{SOURCE_TEXT[s]}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-ods-label font-semibold text-ods-navy">
            <span>Order number</span>
            <input
              name="q"
              defaultValue={q}
              placeholder="WO-000123, client ref or DSO-…"
              autoComplete="off"
              className="h-ods-control rounded-ods-control border border-ods-line-strong bg-ods-surface px-2.5 text-ods-body text-ods-text"
            />
          </label>
          <div>
            <Button type="submit" variant="secondary" intent="secondary" appearance="outline" size="sm" data-testid="wh-orders-filter">Show</Button>
          </div>
        </form>
      </WhPanel>

      <OrdersScreen board={board} />
    </div>
  );
}

export default function Page(props: { searchParams: Promise<{ status?: string; source?: string; q?: string }> }) {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content {...props} />
    </Suspense>
  );
}

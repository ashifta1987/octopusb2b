// Stock flow · Receive stock: a staff stock notice. Writes no stock (quantity is created at count-in).
import { Suspense } from 'react';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../../_components/wh-header-ods';
import { ReceiveStockForm, type NoticeOwner } from '../../_components/receive-stock-form';

export const metadata = { title: 'Receive stock · Warehouse' };

const RECEIVING_ROLES = new Set(['receiver', 'supervisor', 'admin']);

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/inbound/new');
  const sb = await createClient();
  const { data, error } = await sb.rpc('wh_stock_notice_owners');
  const warehouses = access.warehouses
    .filter((w) => w.status === 'active' && (access.isAdmin || RECEIVING_ROLES.has(w.role ?? '')))
    .map((w) => ({ code: w.code, name: w.name }));
  const crumbs = [
    { label: 'Warehouse OS', href: '/office/warehouse' },
    { label: 'Inbound', href: '/office/warehouse/inbound' },
    { label: 'Receive stock' },
  ];

  if ((error && /FORBIDDEN/.test(error.message)) || warehouses.length === 0) {
    return (
      <div className="grid min-w-0 gap-4" data-testid="wh-new-notice-page">
        <WhOdsHeader access={access} crumbs={crumbs} title="Receive stock" subtitle="Create a stock notice for a delivery that is on its way." />
        <EmptyState
          title="Receivers, supervisors and admins create stock notices"
          description="Ask a warehouse supervisor to give you the receiver role for this warehouse."
          headingLevel={2}
        />
      </div>
    );
  }
  if (error) throw new Error(`Could not load the stock owners: ${error.message}`);

  // the expected date is a day at the warehouse (China time), never in the past
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  const preferred = access.current && warehouses.some((w) => w.code === access.current!.code) ? access.current.code : warehouses[0].code;

  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-new-notice-page">
      <WhOdsHeader
        access={access}
        crumbs={crumbs}
        title="Receive stock"
        subtitle="Create a stock notice for a delivery that is on its way. Nothing is on hand until it is counted in."
      />
      <ReceiveStockForm warehouses={warehouses} defaultWarehouse={preferred} owners={(data ?? []) as NoticeOwner[]} today={today} />
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Skeleton lines={5} label="Loading…" />}>
      <Content />
    </Suspense>
  );
}

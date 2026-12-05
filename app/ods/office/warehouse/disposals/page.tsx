// Warehouse OS · Stock disposal (return to supplier, write off). Catalogue state is never touched here.
import { Suspense } from 'react';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { requireWarehouseStaff } from '@/lib/warehouse';
import { WhOdsHeader } from '../_components/wh-header-ods';
import { DisposalsScreen, type DisposalRow } from '../_components/disposals-screen';

export const metadata = { title: 'Stock disposal · Warehouse' };

async function Content() {
  const access = await requireWarehouseStaff('/office/warehouse/disposals');
  const sb = await createClient();
  let q = sb.from('wh_stock_disposals')
    .select('id, code, kind, warehouse_code, qty, reason_code, supplier_ref, carrier_name, tracking_ref, status, raised_by, approved_by, raised_at, item_id')
    .order('raised_at', { ascending: false }).limit(100);
  if (access.current) q = q.eq('warehouse_code', access.current.code);
  const { data, error } = await q;
  if (error) throw new Error(`Could not load disposals: ${error.message}`);
  const raw = (data ?? []) as Record<string, unknown>[];
  const people = [...new Set(raw.flatMap((r) => [r.raised_by, r.approved_by]).filter(Boolean))] as string[];
  const items = [...new Set(raw.map((r) => r.item_id))] as string[];
  const [{ data: profs }, labels] = await Promise.all([
    people.length ? sb.from('profiles').select('id, full_name').in('id', people) : Promise.resolve({ data: [] as { id: string; full_name: string }[] }),
    Promise.all(items.map(async (id) => [id, (await sb.rpc('wh_item_label', { p_item: id })).data] as const)),
  ]);
  const name = new Map((profs ?? []).map((p) => [p.id as string, p.full_name as string]));
  const label = new Map(labels.map(([id, l]) => [id, l as { sku: string | null; name: string | null } | null]));
  const rows: DisposalRow[] = raw.map((r) => {
    const l = label.get(r.item_id as string);
    return {
      ...(r as unknown as DisposalRow),
      raised_by_name: name.get(r.raised_by as string) ?? null,
      approved_by_name: name.get(r.approved_by as string) ?? null,
      item: [l?.sku, l?.name].filter(Boolean).join(' · ') || String(r.item_id).slice(0, 8),
    };
  });
  const warehouses = access.warehouses.filter((w) => w.status === 'active').map((w) => ({ code: w.code, name: w.name }));
  return (
    <div className="grid min-w-0 gap-4" data-testid="wh-disposals-page">
      <WhOdsHeader access={access} title="Stock disposal" subtitle="Return to supplier or write off. Stock reaches zero only through a ledger movement." />
      <DisposalsScreen rows={rows} me={access.session.userId} warehouses={warehouses} />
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

import 'server-only';
import { createClient } from '@/lib/supabase/server';

export type PickOption = { value: string; label: string };

/** Customers for the "add" drawers. RLS limits this to what the signed-in staff member may see. */
export async function loadCustomerOptions(): Promise<PickOption[]> {
  const sb = await createClient();
  const { data, error } = await sb.from('organizations').select('id, name, country').order('name').limit(1000);
  if (error) return [];
  return (data ?? []).map((o) => ({ value: o.id as string, label: `${(o.name as string) ?? '—'}${o.country ? ` · ${o.country}` : ''}` }));
}

/** Orders that still have money outstanding — the only ones record_payment accepts a payment against. */
export async function loadOpenOrderOptions(): Promise<PickOption[]> {
  const sb = await createClient();
  const [{ data: orders, error }, { data: orgs }] = await Promise.all([
    sb.from('orders').select('id, code, org_id, total_cents, paid_cents, currency, status').not('status', 'in', '(cancelled,closed)').order('created_at', { ascending: false }).limit(200),
    sb.from('organizations').select('id, name').limit(1000),
  ]);
  if (error) return [];
  const name = new Map((orgs ?? []).map((o) => [o.id as string, (o.name as string) ?? '—']));
  return (orders ?? [])
    .filter((o) => Number(o.total_cents ?? 0) - Number(o.paid_cents ?? 0) > 0)
    .map((o) => {
      const open = (Number(o.total_cents ?? 0) - Number(o.paid_cents ?? 0)) / 100;
      const due = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(open);
      return { value: o.id as string, label: `${o.code} · ${name.get(o.org_id as string) ?? '—'} · ${o.currency} ${due} due` };
    });
}

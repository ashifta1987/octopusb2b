// 298 · /office/dropship/private-pools — merchants' private stock pools (request → quote → paid → in production → in stock).
// Same guard as the other Dropshipping staff screens (requireDropshipV2Staff); reads private_pools under the staff session.
import { Suspense } from 'react';
import Link from 'next/link';
import { Panel } from '@octopus/ui/components/card';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { fmtDate } from '@/lib/format';
import { nowIso } from '@/lib/core/account';
import { requireDropshipV2Staff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';
import { POOL_STATUS_STAFF, POOL_STATUS_TONE, poolStatusOf } from '@/lib/core/private-pools';
import { DsScrollRegion, SalesPageHead } from '../_components/ds-ods-ui';

export const metadata = { title: 'Private stock · Back office' };

type SP = Promise<{ view?: string }>;

export default function PrivatePoolsPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<Skeleton lines={6} label="Loading private stock…" />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

const one = <T,>(x: unknown) => ((Array.isArray(x) ? x[0] : x) as T | null | undefined) ?? null;

async function Content({ searchParams }: { searchParams: SP }) {
  const { view } = await searchParams;
  const all = view === 'all';
  await requireDropshipV2Staff(false, '/office/dropship/private-pools');
  const sb = await createClient();
  let q = sb.from('private_pools')
    .select('id, code, status, requested_qty, agreed_qty, due_at, created_at, assigned_to, organizations(name), products(title)')
    .order('created_at', { ascending: false })
    .limit(300);
  if (!all) q = q.neq('status', 'closed');
  const { data, error } = await q;
  if (error) throw new Error(`Could not load private stock pools: ${error.message}`);
  const rows = data ?? [];
  const assignees = [...new Set(rows.map((r) => r.assigned_to as string | null).filter(Boolean))] as string[];
  const { data: people } = assignees.length
    ? await sb.from('profiles').select('id, full_name').in('id', assignees)
    : { data: [] as { id: string; full_name: string | null }[] };
  const nameOf = new Map((people ?? []).map((p) => [p.id as string, (p.full_name as string | null) ?? 'Staff']));
  const now = Date.parse(nowIso());

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-private-pools-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Private stock' }]}
        title="Private stock"
        subtitle="Merchants who buy their own stock up front. We quote, they pay, the stock becomes theirs, we receive it and only they can sell it."
        actions={
          <nav aria-label="Which requests" className="flex gap-3 text-ods-small">
            <Link href="/office/dropship/private-pools" aria-current={!all ? 'page' : undefined} className={!all ? 'font-semibold text-ods-navy' : 'text-ods-info underline'}>Open</Link>
            <Link href="/office/dropship/private-pools?view=all" aria-current={all ? 'page' : undefined} className={all ? 'font-semibold text-ods-navy' : 'text-ods-info underline'}>All, including closed</Link>
          </nav>
        }
      />
      <Panel title={all ? 'All private stock' : 'Open private stock'} headingLevel={2} bodyClassName="p-0">
        {rows.length === 0 ? (
          <EmptyState
            title="No private stock requests yet"
            description="When a merchant approved for dropshipping asks for their own stock of a product, the request appears here with its PP code."
            headingLevel={3}
          />
        ) : (
          <DsScrollRegion label="Private stock requests">
            <table className="ds-tbl min-w-[860px]" data-testid="staff-private-pools-table">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Merchant</th>
                  <th scope="col">Product</th>
                  <th scope="col" className="text-end">Quantity</th>
                  <th scope="col">Status</th>
                  <th scope="col">Due</th>
                  <th scope="col">Assigned to</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const st = poolStatusOf(r.status as string);
                  const due = r.due_at as string | null;
                  const late = !!due && (st === 'requested' || st === 'paid') && Date.parse(due) < now;
                  const qty = (r.agreed_qty ?? r.requested_qty) as number | null;
                  return (
                    <tr key={r.id as string} data-testid={`staff-pool-row-${r.code}`}>
                      <td>
                        <Link href={`/office/dropship/private-pools/${r.id}`} className="font-mono font-semibold text-ods-info underline">{r.code as string}</Link>
                      </td>
                      <td>{one<{ name?: string }>(r.organizations)?.name ?? 'Merchant'}</td>
                      <td className="font-medium text-ods-navy">{one<{ title?: string }>(r.products)?.title ?? '—'}</td>
                      <td className="num font-mono">{qty != null ? Number(qty).toLocaleString('en-US') : '—'}</td>
                      <td><StatusPill tone={POOL_STATUS_TONE[st]}>{POOL_STATUS_STAFF[st]}</StatusPill></td>
                      <td className={late ? 'font-semibold text-ods-danger' : undefined}>{due ? `${fmtDate(due)}${late ? ' · late' : ''}` : '—'}</td>
                      <td>{r.assigned_to ? nameOf.get(r.assigned_to as string) ?? 'Staff' : 'Nobody yet'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DsScrollRegion>
        )}
      </Panel>
    </div>
  );
}

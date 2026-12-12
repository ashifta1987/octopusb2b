import { AccessReview } from '../_components/access-review';
import Link from 'next/link';
import { z } from 'zod';
import { can, type Session } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { getDivisionScope } from '@/lib/divisions/scope';
import { settle } from '../_lib/dashboard-data';

const labels: Record<string, string> = {
  'sales.rfq_review': 'Sales · Review RFQ',
  'catalog.sourcing': 'Catalogue · Nominate supplier',
  'logistics.freight_quote': 'Logistics · Calculate freight',
  'sales.prepare_quote': 'Sales · Review quotation',
  'support.aftercare': 'Support · Claims and closure',
  'logistics.dispatch': 'Logistics · Dispatch and tracking',
  'warehouse.receive': 'Warehouse · Receive inspected goods',
  'qc.inspect': 'Quality Control · Inspect production',
  'procurement.review': 'Procurement · Review cleared order',
  'finance.clearance': 'Finance · Check payment',
};
const cursor = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(v => v.length < 19 || v <= '9223372036854775807');
const page = z.object({
  data: z.array(z.object({
    reference: z.string(), reference_id: z.string().uuid(),
    kind: z.string(), status: z.string(), owner: z.string(),
    due_at: z.string().nullable(),
  })),
  next_cursor: cursor.nullable(),
});

export async function DepartmentWork({ session, before, service, owner }: {
  session: Session; before?: string; service?: string; owner?: string;
}) {
  const now = new Date();
  const parsed = cursor.safeParse(before);
  const response = await settle(async () => {
    const scope = await getDivisionScope(session);
    const sb = await createClient();
    const { data, error } = await sb.rpc('ops_v1_open_work', {
      p_division: scope.all ? null : scope.division.id,
      p_before: parsed.success ? parsed.data : null,
    });
    if (error) {
      if (error.message === 'WORKFLOW_DISABLED' && session.isAdmin) return 'disabled' as const;
      if (['WORKFLOW_DISABLED', 'FORBIDDEN'].includes(error.message)) return null;
      throw new Error('Department queue unavailable');
    }
    return page.parse(data);
  });
  if (!response.ok) return <p role="status">Department tasks could not load. Refresh to retry.</p>;
  const list = response.data;
  if (list === 'disabled') return (
    <aside className="rounded-md border border-current/15 p-3 text-ods-small text-ods-navy">
      <strong>Department tasks are off.</strong> Set up branch routing and staff assignments before enabling automatic RFQ handoffs. Your existing work queue is unchanged.
    </aside>
  );
  const coverage = session.isAdmin && can(session, 'audit', 'view') ? <AccessReview /> : null;
  if (!list) return null;
  if (!list.data.length && !parsed.success) return coverage;
  const href = (key?: string) => {
    const query = new URLSearchParams();
    if (service) query.set('s', service);
    if (owner === '1') query.set('owner', '1');
    if (key) query.set('before', key);
    return '/office/my-work' + (query.size ? '?' + query.toString() : '');
  };
  return (
    <>{coverage}<details className="rounded-md border border-current/15 p-3 text-ods-small text-ods-navy" open>
      <summary className="cursor-pointer font-bold">Active department tasks · newest first</summary>
      <div className="mt-2 max-h-72 overflow-auto">
        <table className="w-full text-left">
          <caption className="sr-only">Department tasks in your selected division scope</caption>
          <thead className="sticky top-0 bg-white"><tr>{['Task', 'Next step', 'Status', 'Assigned to', 'Due (UTC)'].map(h =>
            <th key={h} scope="col" className="whitespace-nowrap px-2 py-1">{h}</th>)}</tr></thead>
          <tbody>{list.data.map(row => (
            <tr key={row.reference} className="border-t border-current/10">
              <th scope="row" className="whitespace-nowrap p-2">
                {can(session, 'requests', 'view')
                  ? <Link className="text-ods-blue underline" href={`/office/rfqs/${row.reference_id}?stage=${encodeURIComponent(row.kind)}#workflow`} aria-label={row.reference+' · '+(labels[row.kind]??row.kind)}>{row.reference}</Link>
                  : row.reference}
              </th>
              <td className="p-2">{labels[row.kind] ?? row.kind}</td>
              <td className="p-2 capitalize">{row.status.replaceAll('_', ' ')}</td>
              <td className="p-2">{row.owner}</td>
              <td className="whitespace-nowrap p-2">{row.due_at ? <>
                {new Date(row.due_at)<now ? <strong className="text-ods-danger">Overdue · </strong> :
                  row.due_at.slice(0,10)===now.toISOString().slice(0,10) ? <strong>Today · </strong> : null}
                {new Date(row.due_at).toISOString().slice(0,16).replace('T',' ')} UTC
              </> : 'No due date'}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="flex gap-4">
        {parsed.success && <Link href={href()} className="text-ods-blue underline">Newest tasks</Link>}
        {list.next_cursor && <Link href={href(list.next_cursor)} className="text-ods-blue underline">Older tasks</Link>}
      </div>
    </details></>
  );
}

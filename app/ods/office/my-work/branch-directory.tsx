import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { settle } from '../_lib/dashboard-data';

const directory = z.array(z.object({
  parent: z.string(),
  city: z.string(),
  active: z.boolean(),
  receiving: z.boolean(),
}));

/** Operational routing is independent of the legal entity used on documents. */
export async function BranchDirectory() {
  const result = await settle(async () => {
    const sb = await createClient();
    const { data, error } = await sb.rpc('ops_v1_branch_directory');
    if (error) throw new Error('Branch directory unavailable');
    return directory.parse(data);
  });
  if (!result.ok) return <p role="status">Branch routing could not load. Refresh to retry.</p>;
  const rows = result.data;
  if (!rows.length) return null;
  const parents = [...new Set(rows.map(row => row.parent))];
  return (
    <section className="rounded-md border border-current/15 p-3 text-ods-small text-ods-navy" aria-label="Sourcing branches">
      {parents.map(parent => (
        <div key={parent}>
          <h2 className="m-0 font-bold">{parent}</h2>
          <p className="mt-1 text-ods-slate">Sourcing branches · New RFQs</p>
          <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2 lg:grid-cols-4">
            {rows.filter(row => row.parent === parent).map(row => (
              <li key={row.city} className="rounded border border-current/10 px-3 py-2">
                <strong>{row.city}</strong>
                <span className="block text-ods-slate">{row.receiving ? 'Receives new RFQs' : row.active ? 'Active' : 'Inactive'}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

import Link from 'next/link';
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { NAV_GROUPS } from '../../_lib/nav';

export const metadata = { title: 'HR & Payroll' };
type Props = { params: Promise<{ section: string }>; searchParams: Promise<{ page?: string }> };
type Row = Record<string, string | number | boolean | null>;
const items = NAV_GROUPS.find(group => group.id === 'hr-payroll')!.items;

export default function HRPage(props: Props) {
  return <Suspense fallback={<p>Loading HR &amp; Payroll…</p>}><Report {...props}/></Suspense>;
}

async function Report({ params, searchParams }: Props) {
  const { section } = await params;
  const item = items.find(i => i.id === 'hr-' + section);
  if (!item) notFound();
  await requireRole('admin', '/office/hr/' + section);
  const page = Number((await searchParams).page ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 100000) notFound();
  const sb = await createClient();
  const { data, error } = await sb.rpc('hr_admin_overview', { section, page_no: page });
  const rows = (data ?? []) as Row[];
  const keys = Object.keys(rows[0] ?? {});
  const cards = section === 'overview' || section === 'access';
  return <main className="grid min-w-0 gap-4 p-4 text-ods-navy">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-sm">HR &amp; Payroll · All divisions</p>
        <h1 className="text-xl font-semibold">{item.label}</h1></div>
      <Link className="rounded bg-ods-navy px-3 py-2 text-white" href="/office/my-work">My Work &amp; Pay</Link>
    </header>
    {error ? <p role="alert">Report unavailable. Verify your staff sign-in and try again.</p> :
      !rows.length ? <p className="rounded border p-5">No records to display for {item.label.toLowerCase()}.</p> :
      cards ? <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {keys.map(key => <div key={key} className="rounded-md border bg-white p-4">
          <dt className="capitalize">{key}</dt><dd className="text-2xl font-semibold">{String(rows[0][key])}</dd>
        </div>)}
      </dl> : <div className="max-h-[65vh] overflow-auto rounded-md border bg-white">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="sticky top-0 bg-ods-navy text-white"><tr>{keys.map(k =>
            <th scope="col" className="px-3 py-2 capitalize" key={k}>{k.replaceAll('_',' ')}</th>)}</tr></thead>
          <tbody>{rows.slice(0,50).map((row,index) => <tr key={index} className="border-t">
            {keys.map(k => <td key={k} className="px-3 py-2">{row[k] == null ? '—' :
              typeof row[k] === 'boolean' ? (row[k] ? 'Yes' : 'No') : String(row[k])}</td>)}
          </tr>)}</tbody>
        </table>
      </div>}
    {(page > 1 || rows.length > 50) && <nav className="flex gap-4" aria-label="Report pages">
      {page > 1 && <Link href={item.href + '?page=' + (page - 1)}>Previous</Link>}
      Page {page}
      {rows.length > 50 && <Link href={item.href + '?page=' + (page + 1)}>Next</Link>}
    </nav>}
    {section === 'overview' && <nav className="grid gap-2 sm:grid-cols-3" aria-label="HR reports">
      {items.slice(1).map(i => <Link key={i.id} href={i.href} className="rounded border p-3 font-semibold">{i.label}</Link>)}
    </nav>}
    <p className="text-sm">Administrator reports are read-only. Open My Work &amp; Pay for assigned actions. Individual pay, bank details and documents require separate permissions.</p>
  </main>;
}

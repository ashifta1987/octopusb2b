// ODS T9
import { createClient } from '@/lib/supabase/server';
import { Payroll, type PayHome } from './payroll';
import { WorkPay, type Workspace } from './work-pay';
import { BranchDirectory } from './branch-directory';
import { DepartmentWork } from './department-work';
import { Suspense } from 'react';
import type { Metadata } from 'next';
import { requireStaffOrManager } from '@/lib/auth';
import { loadMyWork, settle } from '../_lib/dashboard-data';
import { MyWorkGridPage } from '../_components/my-work-grid';

/**
 * ODS T9 · /office/my-work (Part 3.5 / 7.1 "My work"): today's work queue as a full grid page. SAME guard and data as
 * today's /admin Work queue: requireStaffOrManager(['dashboard','view'], ['approvals','view'], ['wallet','approve']) +
 * getWorkQueue(s, division scope) — RLS scopes it (owner: everything; account manager: own customers; finance: the
 * transfers to confirm). /admin keeps today's page.
 */
export const metadata: Metadata = { title: 'My Work & Pay' };

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function OdsMyWorkPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<MyWorkGridPage items={[]} stats={null} loading />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const s = await requireStaffOrManager('/office/my-work', ['dashboard', 'view'], ['approvals', 'view'], ['wallet', 'approve']);
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const r = await settle(() => loadMyWork(s));
  return (
    <MyWorkGridPage
      departmentWork={(
        <>
          <Suspense fallback={null}><EmployeeWorkspace /></Suspense>
          <Suspense fallback={null}><PayrollWorkspace /></Suspense>
          {s.isAdmin && <BranchDirectory />}
          <DepartmentWork session={s} before={one(sp.before)} service={one(sp.s)} owner={one(sp.owner)} />
        </>
      )}
      items={r.ok ? r.data.items : []}
      stats={r.ok ? r.data.stats : null}
      initialService={one(sp.s) ?? 'all'}
      initialOwner={one(sp.owner) === '1'}
      error={!r.ok}
    />
  );
}

async function EmployeeWorkspace(){
  const response=await settle(async()=>{
    const sb=await createClient();
    const {data,error}=await sb.rpc('hr_v1_work',{p_action:'read'});
    if(error)throw new Error('Employee workspace unavailable');
    return data as Workspace;
  });
  if(!response.ok)return <p role="status">Employee details unavailable. Your work queue is still available.</p>;
  const data=response.data;
  if(!data.self&&!data.scopes.length)return null;
  return <WorkPay initial={data}/>;
}

async function PayrollWorkspace(){
  const response=await settle(async()=>{
    const sb=await createClient();
    const {data,error}=await sb.rpc('hr_v3_pay',{action_name:'home'});
    if(error)throw new Error('Payroll unavailable');
    return data as PayHome;
  });
  if(!response.ok)return <p role="status">Pay information is unavailable.</p>;
  return <Payroll home={response.data}/>;
}

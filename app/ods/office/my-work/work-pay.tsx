'use client';

import { LoginLinks } from './login-links';
import { Expenses } from './expenses';
import { Attendance } from './attendance';
import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Person={code:string;name:string;position:string;location:string;responsibilities:string};
type Job=Person & {employer:string;branch:string;division:string;department:string;site:string|null;
  employment_type:string;effective:string;manager:string|null;centre:string;status:string;
  sop:string|null;duty:string|null;cadence:string;zone:string};
type Check={code:string;effective:string;label:string};
export type Workspace={
  self:(Person & {department:string;manager:string|null;sop:string|null;duty:string|null;cadence:string;period:string;effective:string;done:boolean})|null;
  team:Person[];directory:Job[];checks:Check[];scopes:{employer:string;branch:string;label:string}[];divisions:{id:string;name:string}[]
};
const input='block w-full min-w-0 rounded border border-current/30 bg-white p-2 text-ods-navy';
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const card='min-w-0 rounded-md border border-current/15 p-3';
const messages:Record<string,string>={
  INVALID_MANAGER:'Use an active manager code for this employer and check the reporting line.',
  INVALID_ASSIGNMENT:'Check the effective date, division, warehouse and time zone.',
  INVALID_LOGIN:'Use an active staff profile ID or leave it blank.',
  CONFLICT:'This record has changed or already has an assignment on that date. Reload before editing.',
  REASSIGN_REPORTS:'Reassign active reports first.',
  FORBIDDEN:'Check your scope and verify your sign-in again.',
  STALE_DUTY:'This duty period has changed. Reload before completing it.',
};

export function WorkPay({initial}:{initial:Workspace}){
  const [data,setData]=useState(initial);
  const [selected,select]=useState('');
  const [busy,lock]=useState(false);
  const [message,show]=useState('');
  const [request,setRequest]=useState('');
  const j=data.directory.find(row=>row.code===selected);
  const me=data.self;
  async function run(action:string,payload:Record<string,unknown>){
    if(busy)return;
    lock(true);show('');
    try{
      const sb=createClient();
      const {data:result,error}=await sb.rpc('hr_v1_work',{p_action:action,p_data:payload});
      if(error){show(messages[error.message]??'Could not save. Check required fields, dates and login links.');return;}
      const {data:next,error:failed}=await sb.rpc('hr_v1_work',{p_action:'read'});
      if(failed||!next){show('Saved. Reload to see the latest records.');return;}
      setData(next as Workspace);
      if(result.code){select(result.code);setRequest('');}
      show(result.code?'Saved '+result.code:'Completed');
    }catch{show('Connection interrupted. Check the latest record before retrying.');}
    finally{lock(false);}
  }
  return <section aria-label="My Work & Pay" className="grid min-w-0 gap-3 text-ods-small text-ods-navy">
    {me&&<div className={card}>
      <h2 className="font-semibold">{me.name} · {me.code}</h2>
      <p>{me.position} · {me.department} · {me.location}</p>
      <p>Reports to {me.manager||'no assigned manager'}</p>
      <p className="whitespace-pre-wrap break-words">{me.responsibilities}</p>
      {me.sop&&<details><summary>Standard operating procedures</summary><p className="whitespace-pre-wrap break-words">{me.sop}</p></details>}
      {me.duty&&<div className="mt-2 flex flex-wrap items-center gap-3 border-t pt-2">
        <span>{me.cadence==='weekly'?'Week of':'Day of'} {me.period} · {me.duty}</span>
        {me.done?<strong>Completed</strong>:<button className={button} disabled={busy} onClick={()=>void run('complete',{period:me.period,effective:me.effective})}>Complete duty</button>}
      </div>}
    </div>}
    {me && <Expenses/>}
    <Attendance workspace={data}/>
    {data.team.length>0&&<details className={card}><summary>My direct reports ({data.team.length})</summary>
      {data.team.map(x=><div key={x.code} className="border-t py-2"><strong>{x.name} · {x.position}</strong><p>{x.location} · {x.responsibilities}</p></div>)}
    </details>}
    {data.scopes.length>0&&<details className={card}>
      <summary className="cursor-pointer font-semibold">Employee master · {data.directory.length} employees</summary>
      <label className="my-3 block">Employee<select disabled={busy} className={input} value={selected} onChange={e=>{select(e.target.value);setRequest('');show('');}}>
        <option value="">New employee</option>{data.directory.map(x=><option key={x.code} value={x.code}>{x.code} · {x.name} · {x.status}</option>)}
      </select></label>
      {j?.status!=='ended'&&<form key={selected+(j?.effective??'')} onSubmit={e=>{
        e.preventDefault();
        const f=Object.fromEntries(new FormData(e.currentTarget));
        const [employer,branch]=String(f.scope).split('/');
        const key=request||crypto.randomUUID();setRequest(key);
        void run(j?'assign':'create',{...f,employer,branch,key,code:j?.code,previous:j?.effective});
      }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {!j&&<><label>Full name<input className={input} required name="name" maxLength={160}/></label>
            <label>Staff profile UUID (optional)<input className={input} name="login" pattern="[a-fA-F0-9-]{36}"/></label></>}
          <label>Employer and branch<select name="scope" className={input} required defaultValue={j?j.employer+'/'+j.branch:''}>
            <option value="">Select branch</option>{data.scopes.filter(x=>!j||x.employer===j.employer).map(x=><option key={x.branch} value={x.employer+'/'+x.branch}>{x.label}</option>)}
          </select></label>
          <label>Division<select className={input} name="division" required defaultValue={j?.division??''}><option value="">Select division</option>{data.divisions.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <label>{j?'Effective after '+j.effective:'Employment start'}<input className={input} type="date" required name="effective"/></label>
          {j&&<label>Status<select name="status" className={input} defaultValue={j.status}><option>active</option><option>suspended</option><option>ended</option></select></label>}
          {([['department','Department',j?.department],['position','Job position',j?.position],['type','Employment type',j?.employment_type],
            ['manager','Manager employee code (optional)',j?.manager],['location','Work location',j?.location],['site','Warehouse code (optional)',j?.site],
            ['zone','Time zone',j?.zone],['duty','Recurring duty (optional)',j?.duty],['reason','Reason for change','']] as const).map(([key,label,value])=>
            <label key={key}>{label}<input className={input} name={key} required={!['manager','site','duty'].includes(key)} defaultValue={value??''} placeholder={key==='zone'?'Asia/Shanghai':undefined}/></label>)}
          <label>Frequency<select className={input} name="cadence" defaultValue={j?.cadence}><option>daily</option><option>weekly</option></select></label>
          <label>Default cost centre<select className={input} name="centre" required defaultValue={j?.centre??''}><option value="">Select centre</option><option>warehousing</option><option>shipping</option><option>dropshipping</option></select></label>
          <label>Responsibilities<textarea className={input} required name="responsibilities" defaultValue={j?.responsibilities}/></label>
          <label>SOP instructions (optional)<textarea className={input} name="sop" defaultValue={j?.sop??''}/></label>
        </fieldset>
        <p className="my-2">Job changes do not change system permissions. Review access separately.</p>
        <button className={button} disabled={busy}>{j?'Record new assignment':'Create employee'}</button>
      </form>}
      <LoginLinks/>
      <details className="mt-3"><summary>Open HR checks ({data.checks.length})</summary>
        {data.checks.map(c=><div key={c.code+c.effective+c.label} className="flex flex-wrap items-center justify-between gap-2 border-t py-2">
          {c.code} · {c.effective} · {c.label}
          <button disabled={busy} className="rounded border p-2" onClick={()=>{if(window.confirm('Confirm completed review for '+c.code+' — '+c.label+'?'))void run('check',c);}}>Confirm review</button>
        </div>)}
      </details>
    </details>}
    <span role="status">{busy?'Saving…':message}</span>
  </section>;
}

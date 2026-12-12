'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Scope={employer:string;branch:string;division:string;roles:string[];label:string};
type Slip={id:string;code:string;employer:string;from:string;until:string;gross:number;deductions:number;net:number;paid:number;payment_date:string|null;status:string;currency:string;base:number;allowance:number;overtime:number;inputs:Record<string,number>};
export type PayHome={scopes:Scope[];slips:Slip[]};
type Batch={id:string;pay_group:string;first_day:string;last_day:string;status:string;currency:string;net:number;outstanding:number;paid:number;failures:number;totals:Record<string,number>|null;ledger_totals:Record<string,number>|null;mismatch:boolean;journal:string|null};
type Desk={batches:Batch[];accounts:{id:string;code:string;kind:string;currency:string;centre:string|null}[];
 configs:{id:string;kind:string;effective:string;group:string;code:string|null;approved:boolean;mine:boolean}[];
 issues:{id:string;source:string;kind:string;severity:string;status:string;owner_id:string;history:unknown[]}[]};
type Line={line:string;code:string;gross:number;net:number;deductions:number;paid:number;status:string;allocation:Record<string,number>;calculation:unknown};
const centres=['warehousing','shipping','dropshipping'];
const components=['incentive','reimbursement','deduction','advance','recovery','employer_cost','final_settlement','adjust_plus','adjust_minus'];
const field='block w-full min-w-0 rounded border border-current/30 bg-white p-2 text-ods-navy';
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const row='grid min-w-0 items-end gap-3 md:grid-cols-2 lg:grid-cols-3';
const card='min-w-0 break-words rounded-md border border-current/15 p-3';
const money=(v:number,c:string)=>new Intl.NumberFormat('en',{style:'currency',currency:c}).format(v/100);
const label=(s:string)=>s.replaceAll('_',' ');
const errors:Record<string,string>={
 FORBIDDEN:'Verify your sign-in and scope.',INVALID_MAPPING:'Select distinct accounts for this currency and cost centre.',
 INVALID_ALLOCATION:'Allocate exactly 10,000 basis points or all approved worked minutes.',
 LOCK_REQUIRED:'Lock attendance for these exact dates and complete any reopening review.',
 OVERLAP:'Another payroll period overlaps these dates.',NO_APPROVED_POLICY:'Approve the pay group policy first.',
 APPROVED_TERMS_REQUIRED:'Check approved pay terms, group, currency and dates.',
 INDEPENDENT_REVIEW:'An independent authorized reviewer is required.',
 PRIOR_LINE_REQUIRED:'Reference a posted line for this employee and explain the adjustment.',
 MISSING_BANK:'An outstanding employee has no approved bank record.',
 EXCESS_PAYMENT:'Amount exceeds wages due.',REFERENCE_CONFLICT:'This reference was already used for different details.',
 STALE_INPUTS:'Return to draft and refresh the inputs before approval.',
 NOT_READY:'Check the batch status and register.',LEDGER_MISMATCH:'Ledger check failed. Posting was rolled back.',
 INVALID_DOCUMENT:'Select a PDF up to 512 KiB.'
};
function download(contents:Blob,name:string){
 const url=URL.createObjectURL(contents);const link=document.createElement('a');
 link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
}
function numbers(keys:string[]){
 return keys.map(k=><label key={k} className="capitalize">{label(k)}<input className={field} type="number" min={0} name={k} defaultValue={0} required/></label>);
}
function Payslip({s}:{s:Slip}){
 const [print,setPrint]=useState(false);
 return <details className={card}><summary>{s.from} – {s.until} · {money(s.net,s.currency)} · {s.status}</summary>
  <article className={print?'pay-print':''}>
   <h3 className="font-semibold">{s.employer} · Payslip · {s.code}</h3>
   <p>{s.from} – {s.until}</p>
   {(['base','allowance','overtime','gross','deductions','net','paid'] as const).map(k=><div key={k} className="flex justify-between border-b py-1 capitalize"><span>{k}</span><strong>{money(s[k],s.currency)}</strong></div>)}
   {Object.entries(s.inputs).filter(([k,v])=>components.includes(k)&&Number(v)>0).map(([k,v])=><p key={k}>{label(k)} · {money(v,s.currency)}</p>)}
   <p>{s.status} · Latest payment {s.payment_date??'pending'} · Line {s.id}</p>
  </article>
  <button className={button} onClick={()=>{setPrint(true);setTimeout(()=>{window.print();setPrint(false);},150);}}>Print payslip</button>
  {print&&<style>{'@media print {body * {visibility:hidden} .pay-print,.pay-print * {visibility:visible} .pay-print {position:absolute;inset:0 auto auto 0;width:100%;background:white;color:black}}'}</style>}
 </details>;
}
export function Payroll({home}:{home:PayHome}){
 const [scopeIndex,choose]=useState(0);
 const scope=home.scopes[scopeIndex];
 const [desk,setDesk]=useState<Desk|null>(null);
 const [kind,change]=useState('');
 const [selected,select]=useState('');
 const [lines,setLines]=useState<Line[]|null>(null);
 const [detail,inspect]=useState<{id:string;text:string}|null>(null);
 const [busy,lock]=useState(false);
 const [message,show]=useState('');
 const [currency,setCurrency]=useState('USD');
 const [mode,setMode]=useState('percent');
 const has=(role:string)=>scope?.roles.includes(role);
 const batch=desk?.batches.find(x=>x.id===selected);
 const kinds=[...(has('prepare')?['policy','terms']:[]),...['bank','documents'].filter(has)];
 async function run(action:string,values:Record<string,unknown>={}){
   if(busy||!scope)return;
   lock(true);show('');inspect(null);setLines(null);
   try{
     const sb=createClient();
     const context={employer:scope.employer,division:scope.division,branch:scope.branch};
     if(action!=='desk'){
       const {data,error}=await sb.rpc('hr_v3_pay',{action_name:action,payload:{...context,batch:selected,...values}});
       if(error||data?.blocked){show(errors[error?.message.split(':')[0]??data?.blocked]??'Check fields, dates, current status and approval rights.');return;}
       if(action==='register'){setLines(data.lines);return;}
       if(action==='inspect'){
         if(data.fields.mime==='application/pdf'){
           download(new Blob([Uint8Array.from(atob(data.fields.content),c=>c.charCodeAt(0))],{type:'application/pdf'}),'employment.pdf');
         }else inspect({id:String(values.id),text:JSON.stringify(data,null,2)});
         return;
       }
       if(action==='export'){download(new Blob([JSON.stringify(data.rows,null,2)],{type:'application/json'}),'payroll-'+selected+'.json');return;}
       if(action==='batch')select(data.id);
       if(action==='config')change('');
     }
     const {data,error}=await sb.rpc('hr_v3_pay',{action_name:'desk',payload:context});
     if(error){setDesk(null);show('Could not reload payroll. Verify your access.');return;}
     setDesk(data as Desk);show(action==='desk'?'':'Updated');
   }catch{show('Connection interrupted. Check the register before retrying.');}
   finally{lock(false);}
 }
 if(!home.slips.length&&!scope)return null;
 return <section className="grid min-w-0 gap-3 text-ods-small">
  {home.slips.length>0&&<details className={card}><summary className="font-semibold">My payslips ({home.slips.length})</summary>{home.slips.map(s=><Payslip s={s} key={s.id}/>)}</details>}
  {scope&&<details className={card} onToggle={e=>{if(!e.currentTarget.open){inspect(null);setLines(null);}}}>
   <summary className="font-semibold">Payroll and Finance</summary>
   <fieldset disabled={busy} className="mt-3 grid min-w-0 gap-4">
    <div className={row}><label>Employer / branch / division<select className={field} value={scopeIndex} onChange={e=>{choose(Number(e.target.value));setDesk(null);select('');change('');inspect(null);setLines(null);show('');}}>
      {home.scopes.map((x,i)=><option key={i} value={i}>{x.label}</option>)}
    </select></label><button className={button} onClick={()=>void run('desk')}>Load payroll</button>
    <button className={button} onClick={()=>void run('audit')} disabled={!has('finance')&&!has('prepare')&&!has('approve')}>Run checks</button></div>
    <p role="status">{busy?'Checking…':message}</p>
    {desk&&<>
     <p>Enter amounts in minor units. For example, 1250 means 12.50. Approval and posting do not transfer money.</p>
     {kinds.length>0&&<details className={card}><summary>New policy, compensation or restricted record</summary>
      <label>Record type<select className={field} value={kind} onChange={e=>change(e.target.value)}><option value="">Select type</option>{kinds.map(x=><option key={x}>{x}</option>)}</select></label>
      {kind&&<form key={kind} className={row} onSubmit={async e=>{
       e.preventDefault();const form=new FormData(e.currentTarget);
       const {code,effective,group,reason,...fields}=Object.fromEntries(form);
       let values:Record<string,unknown>=fields;
       if(kind==='policy'){
         values={currency,period_minutes:fields.period_minutes,jurisdiction:fields.jurisdiction,basis:'scheduled_minutes',accounts:Object.fromEntries(Object.entries(fields).filter(([k])=>k.startsWith('acct-')).map(([k,v])=>[k.slice(5),v]))};
       }
       if(kind==='documents'){
         const file=form.get('file');if(!(file instanceof File)||file.size>524288){show(errors.INVALID_DOCUMENT);return;}
         const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(const v of bytes)binary+=String.fromCharCode(v);
         values={content:btoa(binary),mime:'application/pdf'};
       }
       void run('config',{kind,code,effective,group,reason,fields:values});
      }}>
       {kind!=='policy'&&<label>Employee code<input className={field} name="code" required/></label>}
       <label>Pay group<input className={field} name="group" required/></label>
       <label>Effective date<input className={field} name="effective" type="date" required/></label>
       <label>Reason<input className={field} name="reason" minLength={3} required/></label>
       {['policy','terms'].includes(kind)&&<label>Currency<select className={field} name="currency" value={currency} onChange={e=>setCurrency(e.target.value)}><option>USD</option><option>CNY</option></select></label>}
       {kind==='terms'&&numbers(['base','allowance','overtime_hour'])}
       {kind==='policy'&&<>
        <label>Jurisdiction<input name="jurisdiction" className={field} required/></label>
        <label>Full period scheduled minutes<input name="period_minutes" type="number" min={1} className={field} required/></label>
        {[...centres,'payable','deductions','employer','advances','cash'].map(k=><label key={k}>{k} account<select className={field} name={'acct-'+k} required defaultValue="">
         <option value="">Choose account</option>
         {desk.accounts.filter(x=>x.currency===currency&&(centres.includes(k)?x.centre===k&&x.kind==='expense':!x.centre&&x.kind===(['cash','advances'].includes(k)?'asset':'liability'))).map(x=><option key={x.id} value={x.id}>{x.code}</option>)}
        </select></label>)}
       </>}
       {kind==='bank'&&<><label>Bank<input name="bank" className={field} required autoComplete="off"/></label><label>Account identifier<input name="account" type="password" autoComplete="new-password" className={field} required/></label></>}
       {kind==='documents'&&<label>Employment PDF up to 512 KiB<input name="file" type="file" accept="application/pdf" className={field} required/></label>}
       <button className={button}>Propose for approval</button>
      </form>}
     </details>}
     {desk.configs.length>0&&<details className={card}><summary>Restricted records and approvals</summary>
     {desk.configs.map(c=><div className="border-t py-2" key={c.id}>
      {c.kind} · {c.code} · {c.group} · {c.effective} · {c.approved?'Approved':'Pending'}
      <button className="ml-2 rounded border p-2" onClick={()=>void run('inspect',{id:c.id})}>{c.kind==='documents'?'Download PDF':'Inspect'}</button>
      {!c.approved&&!c.mine&&(has('approve')||has(c.kind))&&<button className={button} onClick={()=>{if(window.confirm('Approve this '+c.kind+' record?'))void run('accept',{id:c.id});}}>Approve record</button>}
      {detail?.id===c.id&&<div><button className="underline" onClick={()=>inspect(null)}>Hide details</button><pre className="whitespace-pre-wrap break-all">{detail.text}</pre></div>}
     </div>)}</details>}
     {has('prepare')&&<details className={card}><summary>Create payroll batch</summary>
      <form className={row} onSubmit={e=>{e.preventDefault();void run('batch',Object.fromEntries(new FormData(e.currentTarget)));}}>
        <label>Pay group<input className={field} name="group" required/></label>
        <label>From<input className={field} type="date" name="from" required/></label>
        <label>Through<input className={field} type="date" name="until" required/></label>
        <button className={button}>Create or load draft</button>
      </form>
     </details>}
     <label>Payroll batch<select className={field} value={selected} onChange={e=>{select(e.target.value);setLines(null);inspect(null);show('');}}>
      <option value="">Choose batch</option>{desk.batches.map(b=><option key={b.id} value={b.id}>{b.pay_group} · {b.first_day} – {b.last_day} · {b.status}</option>)}
     </select></label>
     {batch&&<div className="grid min-w-0 gap-3" key={batch.id}>
       <p>{batch.status==='draft'||batch.status==='review'?'Estimated':'Approved'} · {batch.status} · {batch.id}</p>
       <div className={row}>{(['net','paid','outstanding'] as const).map(k=><div key={k} className={card}><span className="capitalize">{k}</span><p className="text-lg font-semibold">{batch[k]==null?'—':money(batch[k],batch.currency)}</p></div>)}</div>
       <p>Failed confirmations {batch.failures??0} · {batch.mismatch?'Reconciliation mismatch':batch.journal?'Reconciled to journal '+batch.journal:'Awaiting posting'}</p>
       {Object.entries(batch.totals??{}).map(([k,v])=><p key={k}>{k} · Register {money(v,batch.currency)} · Ledger {batch.ledger_totals?money(batch.ledger_totals[k]??0,batch.currency):'—'}</p>)}
       {batch.status==='draft'&&has('prepare')&&<details className={card}><summary>Calculate or replace an employee line</summary>
         <form className={row} onSubmit={e=>{
          e.preventDefault();
          const {code,project,reason,prior_line,...rest}=Object.fromEntries(new FormData(e.currentTarget));
          const split=Object.fromEntries(centres.filter(k=>Number(rest[k])>0).map(k=>[k,rest[k]]));
          const fields={...Object.fromEntries(components.filter(k=>k!=='reimbursement').map(k=>[k,rest[k]])),mode,project,prior_line,reason,...(Object.keys(split).length?{split}:{})};
          void run('line',{code,fields});
         }}>
          <label>Employee code<input name="code" className={field} required/></label>
          <p>Reimbursement comes from approved claims through the period end. Review the calculated register before submitting.</p>
          {numbers(components.filter(k=>k!=='reimbursement'))}
          <label>Adjustment source line<input name="prior_line" className={field}/></label>
          <label>Adjustment reason<input name="reason" className={field}/></label>
          <label>Allocation<select className={field} value={mode} onChange={e=>setMode(e.target.value)}><option value="percent">Basis points</option><option value="time">Approved minutes</option><option value="project">Project basis points</option></select></label>
          {mode==='project'&&<label>Project<input className={field} name="project" required/></label>}
          <p>{mode==='time'?'Enter all worked minutes.':'10,000 = 100%. Leave all zero for the default centre.'}</p>
          {numbers(centres)}
          <button className={button}>Calculate line</button>
         </form>
       </details>}
       <div className="flex flex-wrap gap-2">
        {(has('prepare')||has('approve'))&&<button className={button} onClick={()=>void run('register')}>Review register</button>}
        {batch.status==='draft'&&has('prepare')&&<button className={button} onClick={()=>void run('submit')}>Submit for review</button>}
        {batch.status==='review'&&has('approve')&&<>
          <button className={button} onClick={()=>void run('return')}>Return to draft</button>
          <button className={button} disabled={!lines?.length} onClick={()=>{if(window.confirm('Finalize the reviewed payslips?'))void run('approve');}}>Approve payroll</button>
        </>}
        {batch.status==='approved'&&has('finance')&&<button className={button} onClick={()=>{if(window.confirm('Post the payroll accrual to Accounts?'))void run('post');}}>Post to Accounts</button>}
        {batch.status==='posted'&&has('bank')&&has('export')&&<button className={button} onClick={()=>{if(window.confirm('Download restricted payout details?'))void run('export');}}>Export outstanding payouts</button>}
       </div>
       {lines?.map(x=><details key={x.line} className={card}><summary>{x.code} · Net {money(x.net,batch.currency)} · {x.status}</summary>
         <p>Line {x.line} · Gross {money(x.gross,batch.currency)} · Deductions {money(x.deductions,batch.currency)}</p>
         <pre className="whitespace-pre-wrap break-all">{JSON.stringify(x.calculation,null,2)}</pre>
       </details>)}
       {batch.status==='posted'&&has('reconcile')&&<details className={card}><summary>Reconcile external payment</summary>
         <p>Use a unique bank transaction reference per line. This records a result without sending funds.</p>
         <form className={row} onSubmit={e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));if(window.confirm('Record this external result?'))void run('reconcile',{...f,confirmed:f.confirmed==='yes'});}}>
           <label>Payout line UUID<input className={field} name="line" required/></label>
           <label>External reference<input className={field} name="reference" minLength={4} required/></label>
           <label>Amount in minor units<input className={field} name="amount" type="number" min={1} required/></label>
           <label>Payment date<input className={field} name="date" type="date" required/></label>
           <label>Bank result<select name="confirmed" required className={field} defaultValue=""><option value="">Choose result</option><option value="yes">Confirmed</option><option value="no">Failed</option></select></label>
           <button className={button}>Record result</button>
         </form>
       </details>}
     </div>}
     <details className={card}><summary>Audit exceptions · {desk.issues.filter(i=>i.status==='open').length} open</summary>
       {desk.issues.map(i=><article className="border-t py-2" key={i.id}>
         <strong>{i.kind} · {i.severity} · {i.status}</strong><p>Source {i.source} · Owner {i.owner_id}</p>
         <details><summary>Resolution history</summary><pre className="whitespace-pre-wrap">{JSON.stringify(i.history,null,2)}</pre></details>
         {i.status==='open'&&has('approve')&&<form className={row} onSubmit={e=>{e.preventDefault();void run('resolve',{id:i.id,note:new FormData(e.currentTarget).get('note')});}}>
           <label>Resolution<input className={field} name="note" minLength={3} required/></label><button className={button}>Resolve</button>
         </form>}
       </article>)}
     </details>
    </>}
   </fieldset>
  </details>}
 </section>;
}

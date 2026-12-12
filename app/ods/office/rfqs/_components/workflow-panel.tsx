'use client';

import { useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

export type Stage={id:string;reference:string;kind:string;status:string;version:number;writable:boolean;origin?:string;options:{id:string;label:string;origin?:string;city?:string}[]};
const names:Record<string,string>={
  'sales.rfq_review':'Review request','catalog.sourcing':'Select supplier','logistics.freight_quote':'Calculate freight',
  'sales.prepare_quote':'Sales quotation','finance.clearance':'Finance','procurement.review':'Procurement',
  'qc.inspect':'Quality Control','warehouse.receive':'Warehouse','logistics.dispatch':'Dispatch','support.aftercare':'After-sales',
};
const intake=['sales.rfq_review','catalog.sourcing','logistics.freight_quote'];
const field='mt-1 block w-full min-w-0 rounded border border-current/30 bg-transparent p-2';
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const errors:Record<string,string>={
  VERSION_CONFLICT:'This task changed. Refresh to see the current stage.',
  FORBIDDEN:'Check your assignment and verify your staff login.',
  RATE_UNAVAILABLE:'This rate is no longer available. Ask Logistics to review the rate card.',
  INVALID_INPUT:'Check the supplier or parcel details. Use whole numbers for measurements.',
  DOMAIN_OUTCOME_REQUIRED:'This parcel is outside the approved rate rules. Ask Logistics for a quote.',
  MISSING_DEPENDENCY:'Complete the preceding task first.',
};

function Intake({task}:{task:Stage}){
  const router=useRouter();
  const [busy,lock]=useState(false);
  const [refreshing,start]=useTransition();
  const [message,show]=useState('');
  const [done,finish]=useState(false);
  const freight=task.kind==='logistics.freight_quote';
  const origins=Array.from(new Map(task.options.filter(o=>o.origin).map(o=>[o.origin,o.city])).entries());
  const [selectedSite,setSite]=useState('');
  const site=origins.find(([code])=>code===selectedSite)?.[0]??origins[0]?.[0];
  const supplier=task.kind==='catalog.sourcing';
  if(task.status==='completed')return <p>Completed · See workflow history for details.</p>;
  if(!task.writable)return <p>This task is read-only. Check the task status and department assignment.</p>;
  if((freight||supplier)&&!task.options.length)return <p role="status">{freight?
    'Freight on hold. No eligible warehouse and approved sourcing rate for this destination and currency. Leave the price unset until Logistics approves a rate.':
    'No eligible supplier. Verify a supplier in this division and enable RFQ replies.'}</p>;
  async function submit(f:FormData){
    if(busy||done)return;
    lock(true);
    show('');
    try{
      const {error}=await createClient().rpc('ops_v1_submit_intake',{
        p_task:task.id,p_version:task.version,p_key:crypto.randomUUID(),
        p_choice:f.get('choice'),p_parcel:freight?{
          weightG:Number(f.get('weightG')),lengthCm:Number(f.get('lengthCm')),widthCm:Number(f.get('widthCm')),
          heightCm:Number(f.get('heightCm')),postcode:String(f.get('postcode')).trim(),standardGoods:f.get('standard')==='on',
        }:null,
      });
      if(error){show(errors[error.message]??'Task could not be completed. Refresh and check the details.');return;}
      finish(true);
      show('Task completed. Refreshing the workflow…');
      start(()=>router.refresh());
    } catch {show('Connection interrupted. Refresh before retrying.');}
    finally {lock(false);}
  }
  return <form className="space-y-3" onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
    {freight&&<label className="block">Shipping warehouse
      <select className={field} value={site} onChange={e=>setSite(e.target.value)} required>
        {origins.map(([code,city])=><option key={code} value={code}>{city} · {code}</option>)}
      </select></label>}
    {supplier||freight?<label className="block">{supplier?'Verified supplier':'Approved sourcing rate'}
      <select key={site} className={field} required name="choice" defaultValue=""><option value="">Select an option</option>
        {task.options.filter(o=>!freight||o.origin===site).map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select></label>:
      <p>Review the requested product, quantity and destination in Overview and Lines before sending to Catalogue.</p>}
    {freight&&<>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {Object.entries({weightG:'Weight (g)',lengthCm:'Length (cm)',widthCm:'Width (cm)',heightCm:'Height (cm)'}).map(([k,label])=>
          <label key={k} className="min-w-0">{label}<input className={field} name={k} type="number" min={1} max={k==='weightG'?999999:999} required/></label>)}
      </div>
      <label className="block">Destination postcode<input className={field} name="postcode" pattern={'[A-Za-z0-9][A-Za-z0-9 \\-]{0,15}'} maxLength={16} required/></label>
      <label className="block"><input name="standard" type="checkbox" required/> I verified standard goods eligibility. Hold batteries, liquids, magnets and other restricted products for review.</label>
    </>}
    <button className={button} disabled={busy||refreshing||done}>{busy?'Saving…':freight?'Calculate freight and send to Sales':supplier?'Confirm supplier and send to Logistics':'Complete review and send to Catalogue'}</button>
    {message&&<p role="status">{message}</p>}
  </form>;
}

export function WorkflowPanel({stages,requested,panels}:{stages:Stage[];requested?:string;panels:Record<string,ReactNode>}){
  const active=stages.find(s=>!['completed','cancelled'].includes(s.status));
  const [selected,choose]=useState(stages.find(s=>s.kind===requested&&s.status!=='completed')?.kind??active?.kind??stages.at(-1)?.kind);
  if(!stages.length)return <p className="p-3">This request is managed by another department.</p>;
  return <section aria-label="Sourcing workflow" id="workflow" className="my-3 min-w-0 space-y-3 rounded-md border border-current/20 p-3 text-ods-small">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{active?'Current task · '+names[active.kind]:'Department history'}</strong>
      {active&&selected!==active.kind&&<button type="button" className="underline" onClick={()=>choose(active.kind)}>Back to current task</button>}
    </div>
    <div className="flex flex-wrap gap-2">{stages.map(s=>
      <button type="button" key={s.id} aria-pressed={selected===s.kind} onClick={()=>choose(s.kind)}
        className={selected===s.kind?button:'rounded border border-current/20 px-3 py-2'}>
        {s.status==='completed'?'✓ ':''}{names[s.kind]??s.kind}
      </button>)}</div>
    {stages.map(s=><div key={s.id} hidden={selected!==s.kind} className="min-w-0 space-y-2 overflow-x-auto">
      <p>{s.reference} · {s.status.replaceAll('_',' ')}{s.origin&&' · Shipping warehouse '+s.origin}</p>
      {intake.includes(s.kind)?<Intake task={s}/>:panels[s.kind]??<p>Refresh to load this stage.</p>}
    </div>)}
  </section>;
}

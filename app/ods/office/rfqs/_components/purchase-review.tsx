'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

type Purchase = {
  number:string; order:string; supplier:string; eligible:boolean; product:string;
  quantity:number; unit:number; currency:string; revision:number;
  state:'new'|'pending'|'rejected'|'approved'|'producing'|'qc';
  own:boolean; advance:number|null; finish:string|null; delivery:string|null;
  ack:string|null; today:string; orderStatus:string;
};
const stages = {
  new:'Prepare purchase order', pending:'Awaiting independent review', rejected:'Rejected · Revise terms',
  approved:'Awaiting supplier acknowledgment', producing:'In production', qc:'Sent to Quality Control',
};
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const field='mt-1 block rounded border border-current/25 p-2';
const errors: Record<string,string> = {
  FORBIDDEN:'Check your Procurement access and sign in again.',
  STALE_PURCHASE:'This order has changed. Refresh Procurement to see the current stage.',
  SUPPLIER_UNAVAILABLE:'The nominated supplier needs verification. Contact Catalogue.',
  INVALID_PURCHASE:'Check the advance amount and both dates.',
  ACK_REQUIRED:'Enter the supplier confirmation reference.',
  FINANCE_REVIEW_REQUIRED:'An administrator with Finance access must approve this advance budget.',
  CLEARANCE_REQUIRED:'Check the order and deposit with Finance.',
  DATES_EXPIRED:'Reject this revision and submit new production dates.',
  SECOND_REVIEWER_REQUIRED:'A different administrator must review the PO.',
};

export function PurchaseReview({rfq}:{rfq:string}) {
  const [v,set]=useState<Purchase|null>(null);
  const [busy,lock]=useState(false);
  const [msg,show]=useState('');
  const router=useRouter();
  async function run(action:string,f?:FormData) {
    lock(true);
    show('');
    try {
      const sb=createClient();
      if(action!=='read'&&v){
        const {error}=await sb.rpc('ops_v1_purchase',{
          p_rfq:rfq,p_action:action,p_revision:v.revision,
          p_advance:action==='submit'?Math.round(Number(f?.get('advance'))*100):null,
          p_finish:f?.get('finish')??null,p_delivery:f?.get('delivery')??null,p_ack:f?.get('ack')??null,
        });
        if(error){show(errors[error.message]??'Could not update this order. Refresh and verify your access.');return;}
        router.refresh();
      }
      const {data,error}=await sb.rpc('ops_v1_purchase',{p_rfq:rfq,p_action:'read'});
      if(error||!data){set(null);show(error?'Unable to load Procurement. Check your access.':'Waiting for Finance clearance.');return;}
      set(data as Purchase);
    } catch {show('Connection interrupted. Refresh before retrying.');}
    finally {lock(false);}
  }
  const money=(n:number)=>v?.currency+' '+(n/100).toFixed(2);
  const draft=v?.state==='new'||v?.state==='rejected';
  const closed=v&&['cancelled','disputed','closed'].includes(v.orderStatus);
  return <section className="space-y-3 rounded-md border border-current/20 p-4">
    <button type="button" className={button} disabled={busy} onClick={()=>run('read')}>{v?'Refresh Procurement':'Open Procurement'}</button>
    {msg&&<p role="status">{msg}</p>}
    {v&&<>
      <h3 className="font-semibold">{v.revision?v.number:'New purchase order'} · {v.order} · {closed?v.orderStatus:stages[v.state]}</h3>
      <p>{v.supplier} · {v.eligible?'Verified supplier':'Verification required'}</p>
      <p>{v.product} · {v.quantity} × {money(v.unit)} · <strong>{money(v.quantity*v.unit)}</strong></p>
      <p>Advance budget {v.advance===null?'unset':money(v.advance)}. Approval records terms only. No funds are sent.</p>
      {v.finish&&v.delivery&&<div className="flex flex-wrap gap-4">
        <span>Production due {v.finish}{v.finish<v.today&&v.state!=='qc'?' · Overdue':''}</span>
        <span>Delivery due {v.delivery}{v.delivery<v.today&&v.state!=='qc'?' · Overdue':''}</span>
      </div>}
      {v.ack&&<p>Supplier acknowledgment · {v.ack}</p>}
      {!closed&&draft&&v.eligible&&<form className="flex flex-wrap items-end gap-3" onSubmit={e=>{
        e.preventDefault();void run('submit',new FormData(e.currentTarget));
      }}>
        <label>Advance ({v.currency})<input className={field} type="number" name="advance" step=".01" min="0" max={v.quantity*v.unit/100} required /></label>
        <label>Production due<input className={field} type="date" min={v.today} name="finish" required /></label>
        <label>Delivery due<input className={field} type="date" min={v.today} name="delivery" required /></label>
        <button className={button} disabled={busy}>Confirm supplier and submit PO</button>
      </form>}
      {!closed&&v.state==='pending'&&(v.own?<p>Waiting for a different administrator.</p>:<div className="flex gap-4">
        <button className={button} type="button" disabled={busy||!v.eligible} onClick={()=>{
          if(window.confirm('Approve '+v.number+' for '+money(v.quantity*v.unit)+' and confirm the order?')) void run('approve');
        }}>Approve PO and budget</button>
        <button className="underline" type="button" disabled={busy} onClick={()=>run('reject')}>Reject for revision</button>
      </div>)}
      {!closed&&v.state==='approved'&&<form className="flex flex-wrap items-end gap-3" onSubmit={e=>{
        e.preventDefault();void run('start',new FormData(e.currentTarget));
      }}>
        <label>Supplier acknowledgment reference<input className={field} name="ack" minLength={3} maxLength={160} required /></label>
        <button className={button} disabled={busy||!v.eligible}>Record production start</button>
      </form>}
      {!closed&&v.state==='producing'&&<button type="button" className={button} disabled={busy||!v.eligible}
        onClick={()=>{if(window.confirm('Confirm production is complete and send to QC?')) void run('finish');}}>Complete production and send to QC</button>}
    </>}
  </section>;
}

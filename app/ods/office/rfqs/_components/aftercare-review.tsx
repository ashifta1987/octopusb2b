'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

type Claim = {
  id:string;ticket:string;issue:string;remedy:string;state:string;liable:string;external:string|null;
  amount:number;reason:string;own:boolean;resolution:string|null;credit:string|null;extra:number|null;
};
type Review = {
  version:number;order:string;status:string;deadline:string|null;elapsed:boolean;
  tickets:{id:string;code:string;status:string;subject:string}[];claims:Claim[];currency:string;
  sales:number;product:number;freight:number;credits:number;extras:number;margin:number;available:number;
};
const field='mt-1 block max-w-full rounded border border-current/25 p-2';
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const errors:Record<string,string>={
  FORBIDDEN:'Check Support permissions and verify your login.',
  TICKET_UNAVAILABLE:'Refresh and choose an open ticket for this order.',
  OPEN_CLAIM_REQUIRED:'Open a claim on a delivered order before escalating a dispute.',
  STALE_CASE:'Refresh the case history before continuing.',
  EXTERNAL_REFERENCE:'Enter the supplier or carrier claim reference.',
  CLAIM_AMOUNT:'Enter a positive amount only for a refund or wallet credit, within the remaining paid amount.',
  SECOND_REVIEWER_REQUIRED:'A different administrator must review this request.',
  FINANCE_REVIEW_REQUIRED:'A Finance administrator must review this amount.',
  CREDIT_REQUIRED:'Finance must issue the matching credit note before resolution.',
  OPEN_CASES:'Resolve all tickets, claims and inspection defects before closing.',
  REVIEW_MARGIN:'Refresh and review the latest margin.',
  CLAIM_WINDOW_OPEN:'The claim window is still open.',
  CASE_DETAILS:'Provide a reason or completion reference and verify additional costs.',
};
export function AftercareReview({rfq}:{rfq:string}){
  const [v,set]=useState<Review|null>(null);
  const [busy,lock]=useState(false);
  const [msg,show]=useState('');
  const router=useRouter();
  const money=(n:number)=>(v?.currency??'')+' '+(n/100).toFixed(2);
  async function run(action:string,id?:string,form?:FormData){
    lock(true);
    show('');
    try {
      const sb=createClient();
      if(action!=='read'&&v){
        const payload:Record<string,unknown>={id,margin:v.margin};
        form?.forEach((val,k)=>{payload[k]=['amount','extra'].includes(k)?Math.round(Number(val)*100):val;});
        const {error}=await sb.rpc('ops_v1_aftercare',{p_rfq:rfq,p_action:action,p_version:v.version,p_data:payload});
        if(error){
          show(error.code==='23505'?'This ticket or financial remedy already has an active review.':errors[error.message]??'Action blocked. Refresh and check the order.');
          return;
        }
        router.refresh();
      }
      const {data,error}=await sb.rpc('ops_v1_aftercare',{p_rfq:rfq,p_action:'read'});
      if(error||!data){set(null);show(error?'Check Support access.':'After-sales opens on confirmed delivery.');return;}
      set(data as Review);
    } catch {show('Connection interrupted. Refresh before retrying.');}
    finally {lock(false);}
  }
  const tickets=v?.tickets.filter(t=>!['resolved','closed'].includes(t.status))??[];
  const active=v?.claims.some(c=>['review','approved'].includes(c.state));
  return <section className="space-y-3 rounded-md border border-current/20 p-4">
    <button type="button" className={button} disabled={busy} onClick={()=>run('read')}>{v?'Refresh after-sales':'Open after-sales'}</button>
    {msg&&<p role="status">{msg}</p>}
    {v&&<div className="space-y-3" key={v.version}>
      <h3 className="font-semibold">{v.order} · {v.status}</h3>
      <p>Earliest closure · {v.deadline?new Date(v.deadline).toLocaleString():'Awaiting claim deadline'}</p>
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-3">{Object.entries({
        'Sales excluding VAT':v.sales,'Goods cost':v.product,'Freight cost':v.freight,
        'Issued credits':v.credits,'Additional costs':v.extras,'Estimated contribution':v.margin,
      }).map(([k,n])=><div key={k}><dt>{k}</dt><dd className="font-semibold">{money(n)}</dd></div>)}</dl>
      <p>Estimate before overhead. Credits include the full credit note amount.</p>
      {v.tickets.map(t=><p key={t.id}>{t.code} · {t.subject} · {t.status.replaceAll('_',' ')}</p>)}
      {v.status!=='closed'&&<details>
        <summary>Record a complaint or propose a remedy</summary>
        <form className="flex flex-wrap items-end gap-3 py-2" onSubmit={e=>{
          e.preventDefault();void run('open',undefined,new FormData(e.currentTarget));
        }}>
          <label>Ticket<select className={field} name="ticket"><option value="">Create linked ticket</option>
            {tickets.map(t=><option key={t.id} value={t.id}>{t.code}</option>)}</select></label>
          <label>Issue<select name="issue" required defaultValue="" className={field}><option value="">Choose</option>
            {['damaged','missing','incorrect','quality','other'].map(x=><option key={x}>{x}</option>)}</select></label>
          <label>Remedy<select name="remedy" required defaultValue="" className={field}><option value="">Choose</option>
            {['return','replacement','refund','credit','explanation'].map(x=><option key={x} value={x}>{x==='credit'?'Wallet credit':x}</option>)}</select></label>
          <label>Responsible party<select name="liable" required defaultValue="" className={field}><option value="">Choose</option>
            {['internal','supplier','carrier'].map(x=><option key={x}>{x}</option>)}</select></label>
          <label>External claim reference<input name="external" className={field} maxLength={160}/></label>
          <label>Refund or credit ({v.currency})<input className={field} name="amount" type="number" step=".01" min={0} max={v.available/100} placeholder="Leave blank otherwise"/></label>
          <label>Internal reason<textarea name="note" className={field} minLength={5} maxLength={1500} required/></label>
          <button disabled={busy} className={button}>Submit for review</button>
        </form>
      </details>}
      {v.claims.map(c=><article key={c.id} className="space-y-2 break-words border-t border-current/20 py-2">
        <strong>{c.ticket} · {c.issue} · {c.remedy} · {c.state}</strong>
        <p>{c.liable} {c.external} · {c.reason}</p>
        {c.amount>0&&<p>{money(c.amount)} · {c.credit??(c.state==='rejected'?'Rejected. The ticket was reopened for review.':
          c.state==='review'?'Awaiting independent Finance review.':
          c.remedy==='credit'?'Awaiting a matching wallet credit note.':'Awaiting a matching cash or original-method refund credit note.')}</p>}
        {c.resolution&&<p>{c.resolution} {c.extra!==null&&money(c.extra)}</p>}
        {c.state==='review'&&(c.own?<p>Awaiting a second administrator.</p>:<>
          <button type="button" className={button} disabled={busy} onClick={()=>{
            if(window.confirm('Approve '+c.remedy+' for '+c.ticket+'?'))void run('approve',c.id);
          }}>Approve remedy</button>
          <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void run('reject',c.id,new FormData(e.currentTarget));}}>
            <label>Reason for revision<input name="note" minLength={5} maxLength={1500} className={field} required/></label>
            <button disabled={busy} className="underline">Reject and reopen ticket</button>
          </form>
        </>)}
        {c.state==='approved'&&(!c.amount||c.credit)&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{
          e.preventDefault();void run('resolve',c.id,new FormData(e.currentTarget));
        }}>
          <label>Completion evidence or reference<input name="note" required className={field} minLength={5} maxLength={1500}/></label>
          <label>Additional cost excluding credit ({v.currency})<input type="number" name="extra" step=".01" min={0} required className={field}/></label>
          <button className={button} disabled={busy}>Resolve ticket</button>
        </form>}
      </article>)}
      {active&&v.status==='delivered'&&<button className="mr-4 underline" type="button" disabled={busy} onClick={()=>{
        if(window.confirm('Mark this order disputed?'))void run('dispute');
      }}>Escalate dispute</button>}
      {v.status!=='closed'&&<button type="button" className={button} disabled={busy||active||!!tickets.length||!v.elapsed}
        onClick={()=>{if(window.confirm('Close '+v.order+' after reviewing estimated contribution of '+money(v.margin)+'?'))void run('close');}}>
        Confirm margin review and close order</button>}
    </div>}
  </section>;
}

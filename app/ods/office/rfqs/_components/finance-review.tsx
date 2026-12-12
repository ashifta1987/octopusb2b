'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Review = {
  code:string; currency:string; total:number; paid:number; required:number; status:string; released:boolean;
  banks:{id:string;label:string}[];
  history:{id:string;ref:string;bank:string;amount:number;state:string;own:boolean;receipt:string|null}[];
};
const button='rounded bg-ods-navy px-3 py-2 text-white disabled:opacity-50';
export function FinanceReview({rfq}:{rfq:string}) {
  const [v,set]=useState<Review|null>(null);
  const [busy,lock]=useState(false);
  const [msg,show]=useState('');
  async function run(action:string,id?:string,form?:FormData) {
    lock(true);
    show('');
    try {
      const sb=createClient();
      if(action!=='read'){
        const {error}=await sb.rpc('ops_v1_finance',{p_rfq:rfq,p_action:action,p_id:id,
          p_amount:form?Math.round(Number(form.get('amount'))*100):null,p_ref:form?String(form.get('ref')).trim():null});
        if(error){
          show(error.code==='23505'?'Duplicate reference or pending review. Refresh to check.':
            error.message==='SECOND_REVIEWER_REQUIRED'?'A different Finance administrator must review this match.':
            error.message==='STALE_REVIEW'?'This match is no longer pending. Refresh Finance to see its status.':
            error.message==='BANK_UNAVAILABLE'?'The receiving bank is unavailable for this order. Refresh Finance and check the account.':
            error.message==='PAYMENT_STAGE_CLOSED'?'This payment stage is closed. Refresh Finance before continuing.':
            error.message.includes('SECOND_APPROVER_REQUIRED')?'Complete the existing Finance approval for this amount first.':
            'Change blocked. Refresh and check your login, payment stage, bank and amount.');
          return;
        }
      }
      const {data,error}=await sb.rpc('ops_v1_finance',{p_rfq:rfq,p_action:'read'});
      if(error||!data){set(null);show('Finance is available to assigned administrators after acceptance.');return;}
      set(data as Review);
    } catch { show('Connection interrupted. Refresh before retrying.'); }
    finally {lock(false);}
  }
  const pending=v?.history.find(x=>x.state==='pending');
  const money=(n:number)=>v?.currency+' '+(n/100).toFixed(2);
  return <section className="space-y-3 rounded-md border border-current/20 p-4">
    <button className={button} disabled={busy} onClick={()=>run('read')} type="button">{v?'Refresh Finance':'Review payment'}</button>
    {msg&&<p role="status">{msg}</p>}
    {v&&<>
      <h3 className="font-semibold">{v.code} · {v.released?'Released to Procurement':'Awaiting deposit clearance'}</h3>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {Object.entries({'Order total':v.total,'Deposit due':Math.max(0,v.required-v.paid),'Received':v.paid,'Outstanding':v.total-v.paid}).map(([k,n])=>
          <div key={k}><dt>{k}</dt><dd className="font-semibold">{money(n)}</dd></div>)}
      </dl>
      {!v.banks.length&&<p>Collections disabled. No active Hong Kong account for {v.currency}.</p>}
      {v.history.map(r=><div key={r.id} className="break-words border-t border-current/15 py-2">
        {r.bank} · {r.ref} · {money(r.amount)} · {r.state} {r.receipt&&<strong> · Receipt {r.receipt}</strong>}
      </div>)}
      {pending ? pending.own ? <p>Waiting for another Finance administrator.</p> :
        <div className="space-y-2"><p>Check the amount and reference against the bank statement. Approval posts the payment and issues a receipt.</p>
          <button type="button" className={button} disabled={busy||!v.banks.length} onClick={()=>{if(window.confirm('Post '+money(pending.amount)+' for '+v.code+'?')) void run('approve',pending.id);}}>Approve payment</button>
          <button type="button" className="ml-3 underline" disabled={busy} onClick={()=>run('reject',pending.id)}>Reject match</button>
        </div> : v.banks.length>0&&v.total>v.paid&&['deposit_pending','balance_pending'].includes(v.status)&&
        <form className="flex flex-wrap items-end gap-3" onSubmit={e=>{
          e.preventDefault();
          const f=new FormData(e.currentTarget);
          void run('submit',String(f.get('bank')),f);
        }}>
          <label>Receiving bank<select className="block border p-2" name="bank" required>{v.banks.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
          <label>Amount ({v.currency})<input className="block border p-2" name="amount" type="number" step=".01" min=".01" max={(v.total-v.paid)/100} required /></label>
          <label>Bank reference<input className="block border p-2" name="ref" required minLength={3} maxLength={100}/></label>
          <button className={button} disabled={busy}>Submit for review</button>
        </form>}
    </>}
  </section>;
}

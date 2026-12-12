'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

type Parcel = {actual_weight_g:number;length:number;width:number;height:number};
type Dispatch = {
  site:string; version:number; order:string; title:string; country:string; postcode:string; currency:string; quoted:number;
  cartons:number; grams:number; options:{id:string;label:string}[]; own:boolean;
  stage:'new'|'review'|'rejected'|'approved'|'shipped'|'returned'|'exception'|'delivered';
  carrier:string; service:string; booking:string; tracking:string; label:string; documents:string;
  cost:number; expected:number; parcels:Parcel[]; note:string; handover:string; status:string;
  events:{status:string;at:string}[];
};
const stages={new:'Prepare booking',review:'Awaiting independent approval',rejected:'Revision required',
  approved:'Awaiting physical handover',shipped:'In carrier custody',exception:'Delivery exception',returned:'Returned',delivered:'Delivered'};
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const field='mt-1 block max-w-full rounded border border-current/25 p-2';
const messages:Record<string,string>={
  STALE_DISPATCH:'Refresh to see the latest booking and tracking status.',
  FORBIDDEN:'Check Logistics permissions and verify your login.',
  SECOND_REVIEWER_REQUIRED:'Another Logistics administrator must review this booking.',
  DOMAIN_OUTCOME_REQUIRED:'This shipment falls outside the approved pricing rules.',
  RESTRICTED_GOODS:'Hold restricted or unclassified goods for specialist review.',
  PACK_MISMATCH:'Verify carton count, measurements and combined gross weight against Warehouse.',
  RATE_UNAVAILABLE:'Check that the carrier and sourcing rate are active for this warehouse and destination.',
  SITE_UNAVAILABLE:'Check that the warehouse and the bins holding this order are active.',
  HANDOVER_REQUIRED:'Confirm booking approval and enter a handover receipt reference of 3 to 160 characters.',
  EXCEPTION_NOTE_REQUIRED:'Enter a resolution note of 5 to 500 characters for an exception or return.',
  DISPATCH_HOLD:'Verify Warehouse release, inspection and payment.',
  ALREADY_BOOKED:'This order or tracking number already has a shipment.',
  INVALID_BOOKING:'Check booking, label and document references, cost and tracking number.',
};
export function packingList(v:Dispatch){
  return ['PACKING LIST · '+v.order,v.title,'Ship from '+v.site,'Destination '+v.country+' '+v.postcode,
    v.carrier+' · '+v.service,'Booking '+v.booking,'Tracking '+v.tracking,'Label reference '+v.label,
    'Documents '+v.documents,v.cartons+' cartons · '+v.grams+' g gross',
    ...v.parcels.map((p,i)=>'Carton '+(i+1)+' · '+p.actual_weight_g+' g · '+[p.length,p.width,p.height].join(' × ')+' cm')].join('\n');
}
export function DispatchReview({rfq}:{rfq:string}){
  const [v,set]=useState<Dispatch|null>(null);
  const [busy,lock]=useState(false);
  const [msg,show]=useState('');
  const router=useRouter();
  const money=(n:number)=>(v?.currency??'')+' '+(n/100).toFixed(2);
  async function run(action:string,f?:FormData){
    lock(true);
    show('');
    try {
      const sb=createClient();
      if(action!=='read'&&v){
        const payload=action==='submit'&&f?{
          rate:f.get('rate'),goods:f.get('goods'),booking:f.get('booking'),tracking:f.get('tracking'),
          label:f.get('label'),documents:f.get('documents'),cost:Math.round(Number(f.get('cost'))*100),
          parcels:Array.from({length:v.cartons},(_,i)=>({
            actual_weight_g:Number(f.get('g'+i)),length:Number(f.get('l'+i)),width:Number(f.get('w'+i)),height:Number(f.get('h'+i)),
          })),
        }:{note:f?.get('note')};
        const {error}=await sb.rpc('ops_v1_dispatch',{p_rfq:rfq,p_action:action,p_version:v.version,p_data:payload});
        if(error){
          const mismatch=error.message.match(/^FREIGHT_MISMATCH: (\d+)$/);
          show(mismatch?'Carrier cost differs from the calculated '+money(Number(mismatch[1]))+'. Reconcile before dispatch.':
            error.code==='23505'?'Tracking number already in use.':messages[error.message]??'Booking blocked. Refresh and check the details.');
          return;
        }
        router.refresh();
      }
      const {data,error}=await sb.rpc('ops_v1_dispatch',{p_rfq:rfq,p_action:'read'});
      if(error||!data){set(null);show(error?'Check Logistics access.':'Waiting for Warehouse release.');return;}
      set(data as Dispatch);
    } catch {show('Connection interrupted. Refresh before retrying.');}
    finally {lock(false);}
  }
  return <section className="space-y-3 rounded-md border border-current/20 p-4">
    <button className={button} type="button" disabled={busy} onClick={()=>run('read')}>{v?'Refresh tracking':'Open Logistics'}</button>
    {msg&&<p role="status">{msg}</p>}
    {v&&<div key={v.version} className="space-y-3">
      <h3 className="font-semibold">{v.order} · {stages[v.stage]}</h3>
      <p>{v.title} · {v.site} → {v.country} {v.postcode} · {v.cartons} cartons · {v.grams} g gross</p>
      <p>Buyer freight {money(v.quoted)}</p>
      {v.note&&<p className="break-words">Latest note · {v.note}</p>}
      {(v.stage==='new'||v.stage==='rejected')&&(v.options.length===0?
        <p>Dispatch on hold. No approved sourcing parcel rate for this destination and currency.</p>:
        <form className="space-y-3" onSubmit={e=>{e.preventDefault();void run('submit',new FormData(e.currentTarget));}}>
          <p>Record the carrier booking and label already obtained. Restricted or unclassified goods must stay on hold.</p>
          <div className="flex flex-wrap gap-3">
            <label>Service<select className={field} name="rate" required defaultValue=""><option value="">Select approved rate</option>
              {v.options.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
            <label>Carrier cost ({v.currency})<input className={field} type="number" name="cost" min="0" step=".01" required /></label>
            <label>Booking reference<input className={field} name="booking" required minLength={3} maxLength={100}/></label>
            <label>Tracking number<input className={field} name="tracking" required minLength={5} maxLength={64}/></label>
            <label>Carrier label reference<input className={field} name="label" required minLength={3} maxLength={160}/></label>
            <label>Invoice and customs references<input className={field} name="documents" required minLength={3} maxLength={300}/></label>
          </div>
          {Array.from({length:v.cartons},(_,i)=><fieldset key={i} className="flex flex-wrap gap-2">
            <legend>Carton {i+1}</legend>
            {['Gross (g)','Length (cm)','Width (cm)','Height (cm)'].map((text,j)=>
              <label key={text}>{text}<input className={field+' w-28'} name={'glwh'[j]+i} type="number" min="1" max={j?999:999999}
                defaultValue={j===0&&v.cartons===1?v.grams:undefined} required/></label>)}
          </fieldset>)}
          <label className="block"><input type="checkbox" value="standard" name="goods" required/> I verified the contents and carrier rules. No batteries, liquids, magnets or other restricted goods.</label>
          <button className={button} disabled={busy}>Reconcile freight and submit</button>
        </form>)}
      {v.parcels&&<div className="space-y-2 break-words">
        <p>{v.carrier} · {v.service} · Booking {v.booking} · Tracking {v.tracking}</p>
        <p>Label {v.label} · Documents {v.documents}</p>
        <p>Carrier cost {money(v.cost)} · Calculated {money(v.expected)} · Freight margin {money(v.quoted-v.cost)}</p>
        <details><summary>Review carton measurements</summary><pre className="whitespace-pre-wrap">{packingList(v)}</pre></details>
        {v.stage!=='rejected'&&<a className="underline" href={'data:text/plain;charset=utf-8,'+encodeURIComponent(packingList(v))}
          download={'packing-'+v.order+'.txt'}>Download packing list</a>}
      </div>}
      {v.stage==='review'&&(v.own?<p>Waiting for a second Logistics administrator.</p>:
        <button className={button} type="button" disabled={busy} onClick={()=>{if(window.confirm('Confirm standard goods, dimensions, carrier documents and freight margin for '+v.order+'?'))void run('approve');}}>Approve booking</button>)}
      {v.stage==='approved'&&<form className="flex flex-wrap items-end gap-3" onSubmit={e=>{
        e.preventDefault();
        if(window.confirm('Confirm physical carrier pickup and mark this order shipped?'))void run('handover',new FormData(e.currentTarget));
      }}>
        <label>Pickup receipt reference<input className={field} name="note" required minLength={3} maxLength={160}/></label>
        <button className={button} disabled={busy}>Confirm physical handover</button>
      </form>}
      {['review','approved','exception','returned'].includes(v.stage)&&<form className="flex flex-wrap items-end gap-3"
        onSubmit={e=>{e.preventDefault();void run(['review','approved'].includes(v.stage)?'reject':'note',new FormData(e.currentTarget));}}>
        <label>Reason or follow-up action<input className={field} name="note" required minLength={5} maxLength={500}/></label>
        <button disabled={busy} className="underline">{['review','approved'].includes(v.stage)?'Return for correction':'Save exception note'}</button>
      </form>}
      {v.handover&&<p>Pickup {v.handover} · {v.status?.replaceAll('_',' ')}</p>}
      {v.events.length>0&&<ol>{v.events.map((event,i)=><li key={i}>{event.at.slice(0,16).replace('T',' ')} · {event.status.replaceAll('_',' ')}</li>)}</ol>}
    </div>}
  </section>;
}

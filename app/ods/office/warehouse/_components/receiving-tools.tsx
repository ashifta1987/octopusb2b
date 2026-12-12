'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Pool = {code:string; status:string; units:number; route:string|null; asn:string|null; receipt:string|null; site:string|null; sites:string[]|null};
type Receipt = {number:string; asn:string; site:string; received:string; reference:string|null;
  lines:{item:string;sku:string|null;expected:number;good:number;damaged:number;lot:string|null;reviewed:boolean}[]};
const field='block max-w-full rounded border border-current/30 p-2';
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';

export function ReceivingTools({admin}:{admin:boolean}){
  const [pool,setPool]=useState<Pool|null>(null);
  const [note,setNote]=useState<Receipt|null>(null);
  const [busy,lock]=useState(false);
  const [message,show]=useState('');
  async function run(mode:'grn'|'pool'|'warehouse'|'direct',form:FormData){
    const save=mode==='warehouse'||mode==='direct';
    const code=save?pool?.code:String(form.get('code')).trim();
    if(!code||busy)return;
    const site=String(form.get('site')||'');
    if(save&&!window.confirm(mode==='direct'? 'Confirm direct supplier shipping for '+code+'? This locks the route and creates no warehouse notice.':
      'Create a shipment notice for '+code+' at '+site+' for '+pool?.units+' units?'))return;
    lock(true);show('');setNote(null);
    if(!save)setPool(null);
    try{
      const sb=createClient();
      const {data,error}=mode==='grn'?await sb.rpc('wh_goods_receipt',{p_code:code}):
        await sb.rpc('wh_pool_receiving',{p_code:code,...(save?{p_route:mode}:{}),
          ...(mode==='warehouse'?{p_site:site,p_date:String(form.get('date')),p_cartons:Number(form.get('cartons'))}:{})});
      if(error||!data){
        show(mode==='grn'?'Check your warehouse access and ASN number. All lines must be accepted before a GRN is available.':
          save?'Reload the pool and check its route, active warehouse, arrival date and carton count.':'Check the pool code and administrator access.');
        return;
      }
      if(mode==='grn')setNote(data as Receipt);
      else setPool(data as Pool);
    }catch{show('Connection interrupted. Look up the code again before retrying.');}
    finally{lock(false);}
  }
  return <section className="grid min-w-0 gap-3 rounded border border-current/20 p-3">
    <h2 className="font-semibold">Goods receiving</h2>
    <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void run('grn',new FormData(e.currentTarget));}}>
      <label>Shipment notice (ASN)<input className={field} name="code" required /></label>
      <button className={button} disabled={busy}>View goods receipt</button>
    </form>
    {note&&<article className="grn-sheet grid gap-2 break-words">
      <h3 className="font-semibold">Goods receipt note · {note.number}</h3>
      <p>{note.site} · {note.asn} · {new Date(note.received).toLocaleString()} {note.reference&&' · '+note.reference}</p>
      {note.lines.map((l,index)=><div key={index} className="border-t py-2">
        <strong>{l.sku} {l.item}</strong> · Lot {l.lot||'—'} {l.reviewed&&' · Supervisor reviewed'}
        <p>Expected {l.expected} · Accepted {l.good} · Damaged {l.damaged} · Variance {l.good+l.damaged-l.expected}</p>
      </div>)}
      <button type="button" className={button+' print:hidden'} onClick={()=>window.print()}>Print or save PDF</button>
      <style>{'@media print {body * {visibility:hidden} .grn-sheet,.grn-sheet * {visibility:visible} .grn-sheet {position:absolute;inset:0 auto auto 0;width:100%;background:white;color:black} .grn-sheet button {display:none}}'}</style>
    </article>}
    {admin&&<details>
      <summary className="cursor-pointer font-semibold">MOQ Pool delivery route</summary>
      <form className="my-3 flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void run('pool',new FormData(e.currentTarget));}}>
        <label>Pool code<input name="code" required className={field} disabled={busy} onChange={()=>setPool(null)}/></label>
        <button className={button} disabled={busy}>Load pool</button>
      </form>
      {pool&&<div className="grid gap-2">
        <strong>{pool.code} · {pool.units} units · {pool.status}</strong>
        {pool.route==='direct'?<p>Direct supplier shipping selected. No stock posted or shipment booked.</p>:
          pool.asn&&pool.receipt!=='cancelled'?<p>{pool.site} · {pool.asn} · {pool.receipt}</p>:
          ['locked','confirmed'].includes(pool.status)&&pool.units>0?<div className="grid gap-3">
            <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void run('warehouse',new FormData(e.currentTarget));}}>
              <label>China warehouse<select required name="site" className={field}>{pool.sites?.map(s=><option key={s}>{s}</option>)}</select></label>
              <label>Expected arrival<input required type="date" name="date" className={field}/></label>
              <label>Cartons<input required type="number" name="cartons" min={1} max={999999} className={field}/></label>
              <button className={button} disabled={busy}>Create warehouse ASN</button>
            </form>
            <button type="button" className="justify-self-start rounded border p-2" disabled={busy} onClick={()=>void run('direct',new FormData())}>Choose direct supplier shipping</button>
          </div>:<p>Choose a route once the pool is locked or confirmed with a filled quantity.</p>}
      </div>}
    </details>}
    <p role="status">{busy?'Checking…':message}</p>
  </section>;
}

'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

type Lot = {
  warehouse:string; barcode:string; bin:string; active:boolean; received:number; damaged:number; returned:string|null;
  note:string|null; cartons:number|null; grams:number|null;
};
type Stock = {
  order:string; product:string; site:string; quantity:number; good:number; pending:number; unpacked:number;
  version:number; released:boolean; status:string; inspection:string; paid:boolean; inspectionClear:boolean;
  transfer:string|null; transferRef:string|null; canAccept:boolean;
  targets:{code:string;city:string}[]; moves:{from:string;to:string;ref:string;received:boolean}[];
  bins:string[]; lots:Lot[];
};
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const field='mt-1 block rounded border border-current/25 p-2';
const errors:Record<string,string>={
  TRANSFER_PENDING:'Confirm arrival at the destination before packing or dispatch.',
  TRANSFER_HOLD:'Verify all quantities, transfer reference and destination access.',
  SITE_UNAVAILABLE:'Check warehouse status, staff, bins and approved freight rates.',
  BIN_UNAVAILABLE:'Scan the active bin for this receipt. Move the lot first if its bin is blocked.',
  INVALID_RECEIPT:'Check quantities and describe any damage. Receive only the outstanding quantity.',
  FORBIDDEN:'Check warehouse access and verify your login.',
  STALE_RECEIPT:'The order or stock has changed. Refresh before continuing.',
  RETURN_REFERENCE_REQUIRED:'Enter the supplier return reference for damaged goods.',
  SCAN_MISMATCH:'Scan the goods receipt barcode for this order.',
  PACK_HOLD:'Check carton count, weight and outstanding damage returns.',
  PAYMENT_HOLD:'Finance must confirm the full balance.',
  INSPECTION_HOLD:'Buyer inspection or a defect is still open.',
  STOCK_HOLD:'Complete receiving, returns and packing first.',
};

// Code 39 subset for GRN labels. Capital letters indicate wide bars or spaces.
const patterns:Record<string,string>={
  G:'bsbsbSBsB',R:'BsbsbsBSb',N:'bsbsBsbSB','-':'bSbsbsBsB','*':'bSbsBsBsb',
  0:'bsbSBsBsb',1:'BsbSbsbsB',2:'bsBSbsbsB',3:'BsBSbsbsb',4:'bsbSBsbsB',
  5:'BsbSBsbsb',6:'bsBSBsbsb',7:'bsbSbsBsB',8:'BsbSbsBsb',9:'bsBSbsBsb',
};
export function receiptLabel(code:string){
  if(!/^GRN-[0-9]+-[0-9]+$/.test(code))return '';
  let x=12;
  const bars=Array.from('*'+code+'*',c=>patterns[c]).join('s').split('').map(c=>{
    const width=c===c.toUpperCase()?3:1;
    const rect=c.toLowerCase()==='b'?'<rect x="'+x+'" width="'+width+'" height="48"/>':'';
    x+=width;
    return rect;
  }).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+(x+12)+' 66" width="'+(x+12)*3+'" height="198"><rect width="100%" height="100%" fill="white"/>'+bars+
    '<text x="50%" y="61" font-family="monospace" font-size="11" text-anchor="middle">'+code+'</text></svg>';
}

export function WarehouseReview({rfq}:{rfq:string}){
  const [v,set]=useState<Stock|null>(null);
  const [busy,lock]=useState(false);
  const [msg,show]=useState('');
  const router=useRouter();
  async function run(action:string,form?:FormData){
    lock(true);
    show('');
    try {
      const sb=createClient();
      if(action!=='read'&&v){
        const {error}=await sb.rpc('ops_v1_receiving',{p_rfq:rfq,p_action:action,p_version:v.version,p_data:form?Object.fromEntries(form):{}});
        if(error){show(errors[error.message]??'Update blocked. Refresh and check the order.');return;}
        router.refresh();
      }
      const {data,error}=await sb.rpc('ops_v1_receiving',{p_rfq:rfq,p_action:'read'});
      if(error||!data){set(null);show(error?'Check your warehouse assignment.':'Waiting for Quality Control release.');return;}
      set(data as Stock);
    } catch {show('Connection interrupted. Refresh before retrying.');}
    finally {lock(false);}
  }
  const remaining=v?v.quantity-v.good:0;
  const blocked=v&&(remaining>0||v.pending>0||v.unpacked>0||v.lots.some(l=>!l.active&&l.received>l.damaged));
  const open=v&&!v.transfer&&!v.released&&['qc','balance_pending','balance_paid'].includes(v.status);
  return <section className="space-y-3 rounded-md border border-current/20 p-4">
    <button type="button" className={button} disabled={busy} onClick={()=>run('read')}>{v?'Refresh Warehouse':'Open Warehouse'}</button>
    {msg&&<p role="status">{msg}</p>}
    {v&&<div className="space-y-3" key={v.version}>
      <h3 className="font-semibold">{v.site} · {v.order} · {v.product}</h3>
      <p>Ordered {v.quantity} · Good {v.good} · Outstanding {remaining} · Damaged on hold {v.pending} · To pack {v.unpacked}</p>
      <datalist id={'bins-'+rfq}>{v.bins.map(b=><option key={b} value={b}/>)}</datalist>
      {v.moves.map((m,i)=><p key={i}>Transfer {m.ref} · {m.from} → {m.to} · {m.received?'Received':'In transit'}</p>)}
      {v.transfer&&v.canAccept&&<form className="flex flex-wrap items-end gap-3" onSubmit={e=>{
        e.preventDefault();void run('accept_transfer',new FormData(e.currentTarget));
      }}>
        <label>Transfer reference<input required className={field} name="note" maxLength={120}/></label>
        <label>Units received<input required className={field} name="quantity" type="number" min={1}/></label>
        <label>Bin at {v.transfer}<input required className={field} name="bin" list={'bins-'+rfq}/></label>
        <button className={button} disabled={busy}>Confirm arrival</button>
      </form>}
      {open&&remaining===0&&v.pending===0&&v.good===v.unpacked&&v.targets.length>0&&<details>
        <summary>Transfer all unpacked goods to another China warehouse</summary>
        <p>Record a physical transfer only. Packing stays on hold until arrival. Dispatch will use the destination’s rates.</p>
        <form className="flex flex-wrap items-end gap-3" onSubmit={e=>{
          e.preventDefault();
          if(window.confirm('Record departure of all '+v.good+' units from '+v.site+'?'))void run('transfer',new FormData(e.currentTarget));
        }}>
          <label>Destination<select required className={field} name="destination" defaultValue=""><option value="">Select site</option>
            {v.targets.map(t=><option key={t.code} value={t.code}>{t.city} · {t.code}</option>)}</select></label>
          <label>Transfer reference<input required className={field} name="note" minLength={3} maxLength={120}/></label>
          <button className={button} disabled={busy}>Record departure</button>
        </form>
      </details>}
      {open&&remaining>0&&<form className="flex flex-wrap items-end gap-3" onSubmit={e=>{
        e.preventDefault();void run('receive',new FormData(e.currentTarget));
      }}>
        <label>Bin<input name="bin" list={'bins-'+rfq} className={field} required /></label>
        <label>Received incl. damaged<input name="quantity" type="number" min={1} max={remaining} className={field} required /></label>
        <label>Damaged<input name="damaged" type="number" min={0} max={remaining} className={field} required /></label>
        <label>Damage or receiving notes<input className={field} maxLength={500} name="note" /></label>
        <button disabled={busy} className={button}>Create goods receipt</button>
      </form>}
      {v.lots.map(l=>{
        const label='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(receiptLabel(l.barcode));
        const good=l.received-l.damaged;
        const hold=l.damaged>0&&!l.returned;
        return <article key={l.barcode} className="space-y-2 border-t border-current/15 py-3">
          <h4 className="font-semibold">{l.barcode} · {l.warehouse} · Bin {l.bin}{!l.active?' (blocked)':''}</h4>
          <p>Received {l.received} · Good {good} · Damaged {l.damaged} {l.returned&&' · Returned '+l.returned}</p>
          {l.note&&<p>{l.note}</p>}
          {l.cartons&&<p>Packed · {l.cartons} cartons · {l.grams} g gross</p>}
          <a href={label} download={l.barcode+'.svg'} className="underline">Download barcode label</a>
          {open&&hold&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{
            e.preventDefault();void run('return',new FormData(e.currentTarget));
          }}>
            <label>Scan GRN<input className={field} name="scan" pattern={l.barcode} required /></label>
            <label>Supplier return reference<input className={field} name="note" minLength={3} maxLength={160} required /></label>
            <button className={button} disabled={busy}>Record return of {l.damaged} damaged units</button>
          </form>}
          {open&&good>0&&<details>
            <summary>Move receipt to another bin</summary>
            <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{
              e.preventDefault();void run('move',new FormData(e.currentTarget));
            }}>
              <label>Scan GRN<input className={field} name="scan" pattern={l.barcode} required /></label>
              <label>New bin<input className={field} name="bin" list={'bins-'+rfq} required /></label>
              <button className={button} disabled={busy}>Move lot</button>
            </form>
          </details>}
          {open&&good>0&&!hold&&!l.cartons&&l.active&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{
            e.preventDefault();void run('pack',new FormData(e.currentTarget));
          }}>
            <label>Scan GRN<input className={field} name="scan" pattern={l.barcode} required /></label>
            <label>Scan bin<input className={field} name="bin" required /></label>
            <label>Cartons<input className={field} name="cartons" type="number" min={1} max={good} required /></label>
            <label>Total gross weight (g)<input className={field} name="grams" type="number" min={1} max={2147483647} required /></label>
            <button className={button} disabled={busy}>Pack {good} units</button>
          </form>}
        </article>;
      })}
      {v.transfer?<p>Waiting for arrival at {v.transfer}. Packing and release are on hold.</p>:v.released?<strong>Released to Logistics</strong>:open?<div className="space-y-2">
        <p>{v.paid?'Fully paid':'Waiting for full payment'} · {v.inspectionClear?'Inspection cleared':'Waiting for buyer acceptance or inspection window closure'}</p>
        <button type="button" className={button} disabled={!!blocked||busy||!v.paid||!v.inspectionClear||v.status==='qc'}
          onClick={()=>{if(window.confirm('Release '+v.order+' to Logistics for dispatch?')) void run('release');}}>Release to Logistics</button>
      </div>:<p>Warehouse actions unavailable · {v.status}</p>}
    </div>}
  </section>;
}

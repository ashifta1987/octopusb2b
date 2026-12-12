'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

export type SalesOffer = {
  revision: number; currency: string; quantity: number; shipping: number; validUntil: string;
  own: boolean | null; state: string; status: string | null; code: string | null; issuer: string;
  price: number | null; cost: number | null; days: number | null; terms: string | null;
  history: { rev: number; price: number; code: string | null; status: string | null }[];
};

const terms = ['EXW','FCA','CPT','CIP','DAP','DPU','DDP','FAS','FOB','CFR','CIF'];
const cents = (s: string) => /^\d{1,11}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s)*100) : null;
const input = 'mt-1 block w-full rounded border border-current/25 bg-transparent p-2';
const button = 'rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const errors: Record<string,string> = {
  FORBIDDEN: 'Verify your staff login and permissions, then retry.',
  VERSION_CONFLICT: 'A newer revision is available. Refresh before continuing.',
  FREIGHT_EXPIRED: 'Check freight validity, destination and currency with Logistics.',
  INVALID_INPUT: 'Check the supplier, costs, selling price, terms and lead time.',
  SINGLE_LINE_REQUIRED: 'This workflow requires a single RFQ line.',
  INDEPENDENT_REVIEW_REQUIRED: 'A different Sales administrator must review this revision.',
  WORKFLOW_DISABLED: 'This route is paused.',
};

// Only buyer-visible fields enter the print document. Never print the staff page.
export function printLines(v: SalesOffer, refCode: string, title: string) {
  const money = (n: number) => v.currency+' '+(n/100).toFixed(2);
  return [v.issuer, 'Quotation '+v.code, refCode+' · Revision '+v.revision, title,
    'Quantity  '+v.quantity, 'Unit price  '+money(v.price!), 'Freight  '+money(v.shipping),
    'Total before tax  '+money(v.price!*v.quantity+v.shipping),
    'Terms  '+v.terms, 'Lead time  '+v.days+' days', 'Valid until  '+new Date(v.validUntil).toUTCString()];
}

export function SalesReview({ rfq, refCode, title, offer: v }: {
  rfq: string; refCode: string; title: string; offer: SalesOffer;
}) {
  const router = useRouter();
  const [cost,setCost] = useState(v.cost == null ? '' : (v.cost/100).toFixed(2));
  const [price,setPrice] = useState(v.price == null ? '' : (v.price/100).toFixed(2));
  const [days,setDays] = useState(v.days == null ? '' : String(v.days));
  const [term,setTerm] = useState(v.terms ?? '');
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [review,setReview] = useState(false);
  const c = cents(cost), p = cents(price);
  const valid = p != null && p>0 && c != null && c<=p && terms.includes(term) && /^\d{1,4}$/.test(days) && Number(days)<=3650;
  const unchanged = c===v.cost && p===v.price && term===v.terms && Number(days)===v.days;
  const editable = ['ready','in_progress'].includes(v.state) && (!v.status || ['expired','rejected'].includes(v.status));
  const money = (n: number) => v.currency+' '+(n/100).toFixed(2);
  async function submit(action: 'draft'|'send') {
    setBusy(true);
    setMessage('');
    try {
      const { error } = await createClient().rpc('ops_v1_sales_quote',{
        p_rfq:rfq,p_revision:v.revision,p_key:crypto.randomUUID(),p_action:action,
        ...(action==='draft' ? {p_cost:c,p_price:p,p_terms:term,p_days:Number(days)} : {}),
      });
      if (error) { setMessage(errors[error.message] ?? 'Could not complete the action. Refresh and check the latest quote.'); return; }
      setMessage(action==='draft' ? 'Saved for independent review.' : 'Quote sent.');
      setReview(false);
      router.refresh();
    } catch { setMessage('Connection interrupted. Refresh to check the latest revision.'); }
    finally { setBusy(false); }
  }
  function print() {
    const popup = window.open('','_blank');
    if (!popup) { setMessage('Allow the print window to open.'); return; }
    popup.opener = null;
    popup.document.title = v.code ?? 'Quotation';
    popup.document.body.style.cssText = 'margin:48px;color:#142747;font:16px/1.6 sans-serif';
    printLines(v,refCode,title).forEach((line,i)=>{
      const el=popup.document.createElement(i===1?'h1':i===6?'h3':'p');
      el.textContent=line;
      popup.document.body.appendChild(el);
    });
    popup.focus();
    popup.print();
  }
  return <section className="rounded-md border border-current/15 p-4 text-ods-small text-ods-navy">
    <h2 className="font-bold">Sales quotation · {v.code ?? (v.revision ? 'Revision '+v.revision : 'New draft')}</h2>
    <p>Verified freight {money(v.shipping)} · {v.quantity} units · Valid until {new Date(v.validUntil).toUTCString()}</p>
    {editable ? <>
      <div className="my-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label>Supplier unit cost ({v.currency})<input className={input} inputMode="decimal" value={cost} onChange={e=>setCost(e.target.value)} /></label>
        <label>Selling price per unit ({v.currency})<input className={input} inputMode="decimal" value={price} onChange={e=>setPrice(e.target.value)} /></label>
        <label>Incoterm<select className={input} value={term} onChange={e=>setTerm(e.target.value)}><option value="">Select terms</option>{terms.map(x=><option key={x}>{x}</option>)}</select></label>
        <label>Lead time (days)<input className={input} inputMode="numeric" value={days} onChange={e=>setDays(e.target.value)} /></label>
      </div>
      {p!=null && p>0 && c!=null && <p>Product margin {((p-c)*100/p).toFixed(2)}% · Total before tax {money(p*v.quantity+v.shipping)}</p>}
      {c!=null && p!=null && c>p && <p role="alert">Selling price is below supplier cost.</p>}
      <div className="my-2 flex flex-wrap items-center gap-3">
        <button type="button" className={button} disabled={!valid || busy || (unchanged && !v.code)} onClick={()=>submit('draft')}>Save for review</button>
        {v.own && !v.code && <span>A second Sales administrator must approve this revision.</span>}
        {v.revision>0 && !v.own && !v.code && valid && unchanged && (review ? <>
          <span>Send revision {v.revision} to the customer for {money(v.price!*v.quantity+v.shipping)} before tax?</span>
          <button type="button" className={button} disabled={busy} onClick={()=>submit('send')}>Confirm and send</button>
          <button type="button" onClick={()=>setReview(false)}>Cancel</button>
        </> : <button type="button" className={button} disabled={busy} onClick={()=>setReview(true)}>Approve and send</button>)}
      </div>
    </> : <p>{v.status==='approved' ? 'Accepted · Awaiting Finance clearance' : v.status ?? v.state}</p>}
    {v.code && ['sent','viewed','approved'].includes(v.status ?? '') &&
      <button type="button" className={button} onClick={print}>Print / Save PDF</button>}
    <p role="status">{message}</p>
    {!!v.history.length && <details><summary>Revision history ({v.history.length})</summary>
      {v.history.map(h=><p key={h.rev}>Revision {h.rev} · {money(h.price)} per unit · {h.code ?? 'Draft'} {h.status}</p>)}
    </details>}
  </section>;
}

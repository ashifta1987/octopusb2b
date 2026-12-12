'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

type Round = {
  round:number; state:'scheduled'|'review'|'conditional'|'fail'|'passed'; inspector:string; due:string;
  checks:Record<string,boolean>|null; notes:string|null; rework:string|null; files:string[];
};
type Quality = {
  order:string; product:string; quantity:number; status:string; me:string; today:string;
  staff:{id:string;name:string}[]; history:Round[];
};
const labels:Record<string,string>={quantity:'Quantity',specification:'Specifications',function:'Function',packaging:'Packaging'};
const types:Record<string,string>={'image/jpeg':'jpg','image/png':'png','application/pdf':'pdf'};
const stages={scheduled:'Scheduled',review:'Awaiting second review',conditional:'Conditional · Hold',fail:'Failed · Hold',passed:'Released to Warehouse'};
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const field='mt-1 block rounded border border-current/25 p-2';
const errors:Record<string,string>={
  QC_STAGE:'Refresh to see the latest inspection or check for an open defect.',
  QC_ASSIGNMENT:'Only the assigned inspector can submit on or after the inspection date.',
  QC_CHECKLIST:'Complete every check. A pass requires all four checks to pass.',
  QC_EVIDENCE:'Attach a JPEG, PNG or PDF up to 2 MB per file. Choose one of each type at most.',
  QC_REVIEWER:'A different QC administrator must review this result.',
  QC_SCHEDULE:'Choose an eligible inspector and a current or future date.',
  REWORK_REQUIRED:'Record what the supplier corrected before scheduling reinspection.',
  FORBIDDEN:'Verify your login and QC access.',
};
async function encodeFiles(form:FormData) {
  const files:Record<string,string>={};
  for(const file of form.getAll('files')){
    if(!(file instanceof File)||!Object.prototype.hasOwnProperty.call(types,file.type)||file.size>2097152||!file.size||files[file.type]) throw Error('QC_EVIDENCE');
    files[file.type]=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result).split(',')[1]);
      reader.onerror=()=>reject(Error('QC_EVIDENCE'));
      reader.readAsDataURL(file);
    });
  }
  return files;
}
export function QualityReview({rfq}:{rfq:string}) {
  const [v,set]=useState<Quality|null>(null);
  const [busy,lock]=useState(false);
  const [msg,show]=useState('');
  const router=useRouter();
  const r=v?.history[0];
  const name=(id:string)=>v?.staff.find(x=>x.id===id)?.name??'Former inspector';
  async function run(action:string,form?:FormData,mime?:string,round?:number){
    lock(true);
    show('');
    try {
      const sb=createClient();
      if(action!=='read'){
        const payload=action==='submit'&&form ? {
          result:form.get('result'),note:form.get('note'),files:await encodeFiles(form),
          checks:Object.fromEntries(Object.keys(labels).map(k=>[k,form.get(k)==='yes'])),
        }:mime?{mime}:form?Object.fromEntries(form):{};
        const {data,error}=await sb.rpc('ops_v1_quality',{p_rfq:rfq,p_action:action,p_round:round??r?.round??0,p_data:payload});
        if(error) throw Error(error.message);
        if(action==='file'&&mime){
          if(typeof data!=='string') throw Error('Missing');
          const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:mime}));
          const a=document.createElement('a');
          a.href=url;a.download='inspection-'+round+'.'+types[mime];a.click();
          setTimeout(()=>URL.revokeObjectURL(url),30000);
          return;
        }
        router.refresh();
      }
      const {data,error}=await sb.rpc('ops_v1_quality',{p_rfq:rfq,p_action:'read'});
      if(error||!data){set(null);show(error?'Cannot open QC. Check your access.':'Waiting for production to finish.');return;}
      set(data as Quality);
    } catch(e){show(errors[e instanceof Error?e.message:'']??'Unable to confirm the result. Refresh before retrying.');}
    finally {lock(false);}
  }
  const rework=r?.state==='conditional'||r?.state==='fail';
  return <section className="space-y-3 rounded-md border border-current/20 p-4">
    <button className={button} disabled={busy} type="button" onClick={()=>run('read')}>{v?'Refresh QC':'Open Quality Control'}</button>
    {msg&&<p role="status">{msg}</p>}
    {v&&<>
      <h3 className="font-semibold">{v.order} · {v.product} × {v.quantity}</h3>
      {v.history.map(h=><div key={h.round} className="space-y-1 border-t border-current/15 py-2">
        <strong>Round {h.round} · {stages[h.state]}</strong>
        <p>{name(h.inspector)} · Due {h.due} (China){h.state==='scheduled'&&h.due<v.today?' · Overdue':''}</p>
        {h.rework&&<p>Supplier rework · {h.rework}</p>}
        {h.checks&&<p>{Object.entries(h.checks).map(([k,b])=>labels[k]+(b?' ✓ Pass':' ✗ Fail')).join(' · ')}</p>}
        {h.notes&&<p className="whitespace-pre-wrap break-words">{h.notes}</p>}
        {h.files.map(m=><button key={m} className="mr-4 underline" type="button" disabled={busy}
          onClick={()=>run('file',undefined,m,h.round)}>Download {types[m]} evidence</button>)}
      </div>)}
      {v.status==='qc'&&(!r||rework||r.state==='scheduled')&&<details open={!r||rework} key={r?.round??0}>
        <summary>{r?.state==='scheduled'?'Change assignment or date':rework?'Schedule reinspection':'Schedule inspection'}</summary>
        <form className="flex flex-wrap items-end gap-3 py-2" onSubmit={e=>{e.preventDefault();void run('schedule',new FormData(e.currentTarget));}}>
          <label>Inspector<select className={field} name="inspector" defaultValue={r?.inspector??''} required>
            <option value="">Select inspector</option>{v.staff.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Inspection date (China)<input className={field} type="date" min={v.today} name="due" required /></label>
          {rework&&<label>Supplier corrections<textarea className={field} name="note" required minLength={5} maxLength={1500}/></label>}
          <button className={button} disabled={busy}>Save schedule</button>
        </form>
      </details>}
      {v.status==='qc'&&r?.state==='scheduled'&&r.inspector===v.me&&(r.due>v.today?<p>Inspection opens on {r.due}.</p>:
        <form className="space-y-3" onSubmit={e=>{e.preventDefault();void run('submit',new FormData(e.currentTarget));}}>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">{Object.entries(labels).map(([k,label])=>
            <label key={k}>{label}<select className={field} name={k} required defaultValue=""><option value="">Check</option>
              <option value="yes">Pass</option><option value="no">Fail</option></select></label>)}</div>
          <label className="block">Internal inspection notes<textarea className={field+' w-full'} name="note" minLength={5} maxLength={2000} required/></label>
          <label className="block">Private evidence · One JPEG, PNG and PDF each at most, 2 MB per file
            <input className="block max-w-full" name="files" type="file" accept="image/jpeg,image/png,application/pdf" multiple required/></label>
          <label className="block">Result<select className={field} name="result" required defaultValue="">
            <option value="">Choose result</option><option value="fail">Fail · Rework</option>
            <option value="conditional">Conditional · Reinspect</option><option value="pass">Pass · Request review</option></select></label>
          <button className={button} disabled={busy}>Submit inspection</button>
        </form>)}
      {v.status==='qc'&&r?.state==='review'&&(v.me===r.inspector?<p>Waiting for a different QC administrator.</p>:
        <form className="space-y-2" onSubmit={e=>{
          e.preventDefault();
          const action=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
          if(!action)return;
          if(action==='release'&&!window.confirm('Issue this summary to the buyer, open the inspection window and release to Warehouse?'))return;
          void run(action,new FormData(e.currentTarget));
        }}>
          <label>Buyer summary for release or internal reason for return
            <textarea className={field+' w-full'} name="note" minLength={5} maxLength={2000} required/></label>
          <p>Only the release summary goes to the buyer. Evidence and inspection notes remain internal.</p>
          <button value="return" className="mr-4 underline" disabled={busy}>Return for rework</button>
          <button value="release" className={button} disabled={busy}>Issue buyer report and release</button>
        </form>)}
    </>}
  </section>;
}

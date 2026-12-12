'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

type Site={code:string;name:string;city:string;default:boolean;bins:number;rates:number;
  staff:{id:string;name:string;allowed:boolean;extra:boolean;managed:boolean}[]|null};
const field='mt-1 block max-w-full rounded border border-current/30 p-2';
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';

export function ChinaOrigins(){
  const [sites,set]=useState<Site[]|null>(null);
  const [busy,lock]=useState(false);
  const [message,show]=useState('');
  const router=useRouter();
  async function run(action:string,payload:Record<string,unknown>={}){
    lock(true);show('');
    try{
      const sb=createClient();
      if(action!=='read'){
        const {error}=await sb.rpc('ops_v1_sites',{p_action:action,p_data:payload});
        if(error){
          show(error.code==='23505'?'Warehouse code already exists.':'Check the warehouse details, staff access and your verified login.');
          return false;
        }
        router.refresh();
      }
      const {data,error}=await sb.rpc('ops_v1_sites',{p_action:'read'});
      if(error||!data){show('Cannot load China origins. Check your warehouse assignment.');return false;}
      set(data.sites);
      if(action==='create')show('Warehouse created. Assign staff, add bins and approve sourcing rates before use.');
      return true;
    } catch {show('Connection interrupted. Refresh before trying again.');return false;}
    finally{lock(false);}
  }
  return <section className="space-y-3 rounded-md border border-current/20 p-4">
    <button type="button" className={button} disabled={busy} onClick={()=>run('read')}>{sites?'Refresh China origins':'Manage China shipping origins'}</button>
    {message&&<p role="status">{message}</p>}
    {sites&&<>
      <p>Foshan is the initial shipping origin. Additional sites share the Hong Kong issuer. Only eligible sourcing rates appear at quotation and dispatch.</p>
      {sites.map(s=><details key={s.code}>
        <summary>{s.code} · {s.name} · {s.city} {s.default?'· Default':''} · {s.bins} active bins · {s.rates} published sourcing rates</summary>
        <p>Additional sourcing access applies to existing department administrators. Existing assignments stay under warehouse staff management.</p>
        {s.staff?.map(a=><div className="flex flex-wrap items-center gap-3 py-1" key={a.id}>
          <span>{a.name} · {a.allowed?'Assigned':'No access'}</span>
          {(!a.managed||a.extra)&&<button className="underline" type="button" disabled={busy} onClick={()=>{
            if(window.confirm((a.extra?'Remove additional access for ':'Assign sourcing access to ')+a.name+' at '+s.code+'?'))
              void run(a.extra?'revoke':'grant',{user:a.id,code:s.code});
          }}>{a.extra?'Remove additional access':'Assign to site'}</button>}
        </div>)}
      </details>)}
      <details><summary>Add China warehouse</summary>
        <form className="flex flex-wrap items-end gap-3 py-3" onSubmit={async e=>{
          e.preventDefault();
          const form=e.currentTarget;
          if(await run('create',Object.fromEntries(new FormData(form))))form.reset();
        }}>
          <label>Warehouse code<input className={field} name="code" placeholder="AA-01" pattern="[A-Za-z]{2,4}-[0-9]{2}" required/></label>
          <label>Name<input className={field} name="name" minLength={2} maxLength={100} required/></label>
          <label>City<input className={field} name="city" minLength={2} maxLength={80} required/></label>
          <label>Address<input className={field} name="address" minLength={5} maxLength={300} required/></label>
          <button className={button} disabled={busy}>Create active warehouse</button>
        </form>
      </details>
    </>}
  </section>;
}

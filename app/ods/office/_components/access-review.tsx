'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Entry={id:string;department:string;action:string;actor:string;at:string;status?:string};
type Coverage={issuer:string;branch:string;department:string;assigned:number;eligible:number};
type Result={events?:Entry[];coverage?:Coverage[];next?:string};
const labels:Record<string,string>={qc:'Quality Control',catalog:'Catalogue',logistics:'Logistics · Dispatch'};
const label=(d:string)=>labels[d]??d.charAt(0).toUpperCase()+d.slice(1);
const button='text-ods-blue underline disabled:opacity-50';

export function AccessReview({rfq}:{rfq?:string}){
  const [result,set]=useState<Result|null>(null);
  const [busy,lock]=useState(false);
  const [error,fail]=useState(false);
  async function load(before?:string){
    lock(true);
    fail(false);
    try{
      const {data,error}=await createClient().rpc('ops_v1_access_review',{p_rfq:rfq??null,p_before:before??null});
      if(error||!data)throw Error();
      set(data as Result);
    }catch{fail(true);set(null);}
    finally{lock(false);}
  }
  return <section className="space-y-2 rounded-md border border-current/15 p-3 text-ods-small">
    <button type="button" className={button} disabled={busy} onClick={()=>load()}>
      {rfq?'View workflow history':'Check department coverage'}
    </button>
    {error&&<p role="status">Unable to load this review. Check your session and audit permission.</p>}
    {result&&<>
      <button className={'ml-4 '+button} type="button" onClick={()=>set(null)}>Hide</button>
      {result.coverage&&<>
        <p>Assigned staff and eligible administrators in your departments. Independent approvals need two eligible people.</p>
        <div className="overflow-x-auto"><table className="w-full text-left">
          <thead><tr><th>Entity</th><th>Branch</th><th>Department</th><th>Assigned</th><th>Eligible</th></tr></thead>
          <tbody>{result.coverage.map((c,i)=><tr className="border-t border-current/10" key={i}>
            <td>{c.issuer}</td><td>{c.branch}</td><td>{label(c.department)}</td><td>{c.assigned}</td>
            <td>{c.eligible}{c.eligible===0?' · No coverage':c.eligible===1?' · Single reviewer':''}</td>
          </tr>)}</tbody>
        </table></div>
      </>}
      {result.events&&<>
        <p>History for your assigned departments. Times use your local time zone.</p>
        {!result.events.length?<p>No visible events.</p>:<div className="overflow-x-auto"><table className="w-full text-left">
          <thead><tr><th>Time</th><th>Department</th><th>Action</th><th>Actor</th><th>Status</th></tr></thead>
          <tbody>{result.events.map(e=><tr key={e.id} className="border-t border-current/10">
            <td>{new Date(e.at).toLocaleString()}</td><td>{label(e.department)}</td>
            <td className="capitalize">{e.action.replace(/^operations_/,'').replaceAll('_',' ').replace('.', ' · ')}</td>
            <td>{e.actor}</td><td>{e.status?.replaceAll('_',' ')??'—'}</td>
          </tr>)}</tbody>
        </table></div>}
        {result.next&&<button className={button} type="button" disabled={busy} onClick={()=>load(result.next)}>Older events</button>}
      </>}
    </>}
  </section>;
}

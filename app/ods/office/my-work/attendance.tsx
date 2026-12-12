'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import type { Workspace } from './work-pay';

type Day={day:string;label:string;kind:string;zone:string;starts:string|null;ends:string|null;break_minutes:number;
  clock_in:string|null;clock_out:string|null;worked:number|null;original_in:string|null;original_out:string|null;
  overtime:number;absence:string|null;locked:boolean;exception:string|null;adjustment:string|null};
type Review={id:string;kind:string;day:string;until:string;reason:string;status:string;note:string|null;
  can_decide:boolean;details:Record<string,string|number>};
type Sheet={days:Day[];reviews:Review[];zone:string;from:string;year:number;balance:number|null;own:boolean;manager:boolean;hr:boolean};
const field='block w-full min-w-0 rounded border border-current/30 bg-white p-2';
const button='rounded bg-ods-navy px-3 py-2 font-semibold text-white disabled:opacity-50';
const layout='grid min-w-0 items-end gap-3 md:grid-cols-3';
const messages:Record<string,string>={
  PERIOD_LOCKED:'This timesheet is locked. HR must request reopening first.',
  FORBIDDEN:'Check your staff access and verify your sign-in again.',
  CONFLICT:'Review existing punches, leave and pending requests for this day.',
  CLOCK_WINDOW:'Clock within the assigned shift window.',
  OPEN_SHIFT:'Resolve the previous missing clock-out first.',
  INVALID_INTERVAL:'Use complete past timestamps with an offset and check for overlapping hours.',
  INVALID_PERIOD:'Choose dates within employment, up to 62 days per period.',
  INVALID_ENTITLEMENT:'Check the annual grant and existing balance.',
  INVALID_IMPORT:'Use 1 to 62 rows for the selected employee.',
  KEY_CONFLICT:'This source key already identifies a different entry.',
  NO_BALANCE:'No approved paid leave days remain for this year.',
  INCOMPLETE_PERIOD:'Schedule every date and resolve outstanding requests and exceptions before locking.',
  SHIFT_REQUIRED:'Choose a scheduled work day.',
  OVERLAP:'The hours overlap another shift.',
  DAY_IN_USE:'This date already has attendance or review activity.',
  LOCK_NOT_FOUND:'Enter the exact dates of the locked period.',
};
function local(value:string|null,zone:string){
  return value?new Intl.DateTimeFormat('en-GB',{timeZone:zone,day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(value)):'—';
}
export function Attendance({workspace}:{workspace:Workspace}){
  const people=Array.from(new Map([...workspace.directory,...workspace.team,...(workspace.self?[workspace.self]:[])].map(x=>[x.code,x])).values());
  const [code,choose]=useState(workspace.self?.code??people[0]?.code??'');
  const [sheet,set]=useState<Sheet|null>(null);
  const [busy,lock]=useState(false);
  const [message,show]=useState('');
  const [kind,select]=useState('paid');
  const [shift,change]=useState('work');
  const [from,date]=useState('');
  async function run(action:string,payload:Record<string,unknown>={}){
    if(!code||busy)return;
    lock(true);show('');
    try{
      const sb=createClient();
      if(action!=='read'){
        const {error}=await sb.rpc('hr_v2_time',{p_action:action,p_code:code,p_data:payload});
        if(error){show(messages[error.message]??'Unable to save. Check dates, times and recent verification.');return;}
      }
      const {data,error}=await sb.rpc('hr_v2_time',{p_action:'read',p_code:code,p_data:from?{from}:{}});
      if(error||!data){set(null);show('Could not reload attendance. Check your access before retrying.');return;}
      set(data as Sheet);show(action==='read'?'':'Saved');
    }catch{show('Connection interrupted. Reload before retrying.');}
    finally{lock(false);}
  }
  return <details className="min-w-0 rounded-md border border-current/15 p-3">
    <summary className="cursor-pointer font-semibold">Attendance, leave and timesheets</summary>
    <fieldset disabled={busy} className="mt-3 grid min-w-0 gap-4">
      <div className={layout}>
        <label>Employee<select className={field} value={code} onChange={e=>{choose(e.target.value);set(null);show('');select('paid');date('');}}>
          {people.map(x=><option key={x.code} value={x.code}>{x.name} · {x.code}</option>)}
        </select></label>
        <label>31 days starting<input type="date" className={field} value={from} onChange={e=>{date(e.target.value);set(null);}}/></label>
        <button className={button} disabled={!code} onClick={()=>void run('read')}>Load attendance</button>
      </div>
      <p role="status">{busy?'Checking…':message}</p>
      {sheet&&<>
        <p><strong>{sheet.year} paid leave</strong> · {sheet.balance===null?'No approved entitlement':sheet.balance+' days remaining'} · {sheet.zone}</p>
        {sheet.days.length===0&&<p>No shifts or holidays scheduled in this window.</p>}
        <div className="grid gap-2 md:grid-cols-2">{sheet.days.map(d=><article key={d.day} className="rounded border border-current/15 p-3">
          <strong>{d.day} · {d.label}</strong> {d.locked&&' · Locked'}
          {d.kind==='work'?<>
            <p>{local(d.starts,d.zone)} – {local(d.ends,d.zone)} · Break {d.break_minutes} min</p>
            <p>{d.absence?d.absence+' leave':local(d.clock_in,d.zone)+' – '+local(d.clock_out,d.zone)}</p>
            {d.adjustment&&<p>Adjusted · Original punches {local(d.original_in,d.zone)} – {local(d.original_out,d.zone)}</p>}
            <p>{d.worked!==null&&d.worked+' min worked · '}Approved overtime {d.overtime} min</p>
            {d.exception&&<strong>{d.exception}</strong>}
            {sheet.own&&!d.locked&&!d.absence&&!d.clock_out&&<button className={button+' ml-2'} onClick={()=>void run('clock',{day:d.day,kind:d.clock_in?'out':'in'})}>{d.clock_in?'Clock out':'Clock in'}</button>}
          </>:<p>{d.kind}</p>}
        </article>)}</div>
        {sheet.hr&&<details><summary>Schedule a day</summary>
          <form className={layout} onSubmit={e=>{e.preventDefault();void run('schedule',Object.fromEntries(new FormData(e.currentTarget)));}}>
            <label>Date<input required type="date" className={field} name="day"/></label>
            <label>Calendar entry<select className={field} name="kind" value={shift} onChange={e=>change(e.target.value)}><option>work</option><option>holiday</option><option>rest</option></select></label>
            <label>Label<input className={field} name="label" required maxLength={120}/></label>
            {shift==='work'&&<>
              <label>Start<input type="time" name="start" className={field} required/></label>
              <label>End (next day if earlier)<input type="time" name="end" className={field} required/></label>
              <label>Break minutes<input type="number" min={0} name="break" defaultValue={0} className={field} required/></label>
            </>}
            <button className={button}>Save calendar day</button>
          </form>
        </details>}
        {(sheet.own||sheet.hr)&&<details><summary>Request leave, overtime, correction or timesheet review</summary>
          <form className={layout} onSubmit={e=>{e.preventDefault();void run('request',{...Object.fromEntries(new FormData(e.currentTarget)),key:crypto.randomUUID()});}}>
            <label>Request<select name="kind" className={field} value={kind} onChange={e=>select(e.target.value)}>
              <option value="paid">Paid leave</option><option value="unpaid">Unpaid leave</option>
              <option value="overtime">Overtime</option><option value="correction">Correct punches</option>
              <option value="lock">Submit period for locking</option>
              {sheet.hr&&<><option value="reopen">Reopen period</option><option value="entitlement">Annual leave grant</option></>}
            </select></label>
            <label>Shift date or period start<input className={field} type="date" name="day" required/></label>
            {['lock','reopen'].includes(kind)&&<label>Through<input type="date" className={field} name="until" required/></label>}
            {kind==='overtime'&&<label>Minutes<input className={field} type="number" min={1} max={1440} name="minutes" required/></label>}
            {kind==='entitlement'&&<label>Days for selected year<input className={field} type="number" min={1} max={366} name="days" required/></label>}
            {kind==='correction'&&['start','end'].map(key=><label key={key}>Corrected {key} with UTC offset<input className={field} name={key} placeholder="2026-12-10T09:00+08:00" required/></label>)}
            <label>Reason<input className={field} name="reason" minLength={3} maxLength={500} required/></label>
            <button className={button}>Submit for review</button>
          </form>
        </details>}
        {sheet.hr&&<details><summary>Import attendance for {code}</summary>
          <p>One line per shift. Use source ID, date, start, end and reason. Times need a UTC offset. Each line requires approval.</p>
          <form onSubmit={e=>{
            e.preventDefault();
            const rows=String(new FormData(e.currentTarget).get('rows')).trim().split(/\r?\n/).map(line=>{
              const [key,day,start,end,...reason]=line.split(',').map(x=>x.trim());
              return {key,day,start,end,reason:reason.join(', ')};
            });
            void run('import',{rows});
          }}>
            <textarea className={field} aria-label="Import rows" placeholder="file1-1,2026-12-10,2026-12-10T09:00+08:00,2026-12-10T17:00+08:00,Verified register" name="rows" required/>
            <button className={button}>Submit import</button>
          </form>
        </details>}
        <h3 className="font-semibold">Requests and decisions · {sheet.reviews.length}</h3>
        {sheet.reviews.map(r=><article key={r.id} className="break-words border-t py-2">
          <strong>{r.kind} · {r.day}{r.day!==r.until?' – '+r.until:''} · {r.status}</strong>
          <p>{r.reason}</p>
          <p>{Object.entries(r.details).map(([k,v])=>k+' '+String(v)).join(' · ')}</p>
          {r.note&&<p>Decision · {r.note}</p>}
          {r.status==='waiting'&&r.can_decide&&<form className={layout} onSubmit={e=>{
            e.preventDefault();const submit=(e.nativeEvent as SubmitEvent).submitter;
            if(!(submit instanceof HTMLButtonElement))return;
            void run('decide',{id:r.id,approve:submit.value==='yes',note:new FormData(e.currentTarget).get('note')});
          }}>
            <label>Review note<input name="note" className={field} required minLength={3} maxLength={500}/></label>
            <button className="rounded border p-2" value="no">Reject</button>
            <button className={button} value="yes">Approve</button>
          </form>}
        </article>)}
      </>}
    </fieldset>
  </details>;
}

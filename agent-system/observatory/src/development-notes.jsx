import React,{useEffect,useState} from 'react';
import {developmentNoteTitle,notesCategory} from '../development-notes.mjs';

const endpoint='/api/engineering-memory/v1';
const verifierLink=/^#verifier\/run\/[a-z0-9_-]{1,100}$/i;
const deliveryLink=/^https:\/\/github\.com\/[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}\/(?:pull|actions\/runs)\/[1-9]\d*$/i;
const lessonId=/^lesson_[0-9a-f]{32}$/;
const confidence={independent:'Independent evidence',recorded:'Recorded event',reported:'Agent observation'};
const date=value=>new Date(value).toLocaleString();

export function DevelopmentNotes({taskId,headers,events,landedCI,hosted}) {
  const [result,setResult]=useState(null);
  const [query,setQuery]=useState('');
  const [category,setCategory]=useState('');
  useEffect(()=>{
    if(!hosted)return;
    const controller=new AbortController();
    async function load() {
      try {
        const response=await fetch(endpoint+'?'+new URLSearchParams({task_id:taskId}),
          {headers,signal:controller.signal,cache:'no-store'});
        if(!response.ok)throw Error();
        const data=await response.json();
        if(!Array.isArray(data.notes))throw Error();
        if(!controller.signal.aborted)setResult(data);
      } catch {
        if(!controller.signal.aborted)setResult(previous=>({...previous,unavailable:true}));
      }
    }
    load();
    const poll=setInterval(load,15_000);
    return ()=>{controller.abort();clearInterval(poll);};
  },[taskId,headers,hosted]);
  const notes=new Map(events.map(event=>['agent:'+event.event_id,{
    id:'agent:'+event.event_id,title:developmentNoteTitle(event.development_note),detail:event.development_note.detail,
    category:event.development_note.category,observed_at:event.occurred_at,attempt_id:event.attempt_id,
    revision:event.revision,confidence:'reported',
  }]));
  for(const note of result?.notes??[])notes.set(note.id,note);
  const landedState=hosted&&landedCI?.task_id===taskId?landedCI.state:null;
  const landedStatus=landedState==='pending'?'Landed CI is pending.':
    landedState==='blocked'?'Landed CI could not be verified.':null;
  const term=query.trim().toLowerCase();
  const matching=[...notes.values()].filter(note=>(!category||note.category===category)&&
    (!term||[note.title,note.detail].some(text=>typeof text==='string'&&text.toLowerCase().includes(term))))
    .sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at)||a.id.localeCompare(b.id));
  return <>
    {hosted&&!result&&<p role="status">Checking for persisted observations…</p>}
    {result?.unavailable&&<p role="status">Recorded observations are temporarily unavailable.</p>}
    {result?.capture==='pending'&&<p className="muted">Historical capture is still processing.</p>}
    {result?.capture==='degraded'&&<p role="status">Some notes are awaiting a retry. See <a href="#memory">Engineering Memory health</a>.</p>}
    {landedStatus&&<p role="status">{landedStatus}</p>}
    {notes.size>0&&<div className="ecc-command-fields">
      <label>Search development notes<input type="search" value={query} onChange={event=>setQuery(event.target.value)}/></label>
      <label>Category<select value={category} onChange={event=>setCategory(event.target.value)}>
        <option value="">All categories</option>{['finding','warning','follow_up','decision'].map(kind=>
          <option key={kind} value={kind}>{notesCategory(kind)}</option>)}
      </select></label>
    </div>}
    {matching.length>0?<ul className="ecc-memory-lessons">{matching.map(note=><li key={note.id}>
      <details>
        <summary><strong>{note.title}</strong> · {notesCategory(note.category)}</summary>
        {note.detail&&<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{note.detail}</p>}
        <p>{confidence[note.confidence]} · <time dateTime={note.observed_at}>{date(note.observed_at)}</time></p>
        {note.attempt_id&&<p>Attempt <code>{note.attempt_id}</code></p>}
        {note.revision&&<p>{note.source==='integration'?'Candidate revision':'Revision'} <code>{note.revision.slice(0,12)}</code></p>}
        {verifierLink.test(note.href??'')&&<p><a href={note.href}>Open original Verifier evidence</a></p>}
        {note.source==='integration'&&deliveryLink.test(note.href??'')&&<p>
          <a href={note.href} target="_blank" rel="noreferrer">{note.href.includes('/actions/runs/')?
            'Open original GitHub Actions run':'Open original pull request'}</a>
        </p>}
        {lessonId.test(note.lesson_id??'')&&<p><a href={'#memory/'+note.lesson_id}>Open Engineering Memory record</a></p>}
      </details>
    </li>)}</ul>:notes.size?<p>No notes match these filters.</p>:(!hosted||result&&!result.unavailable&&!result.capture)&&
      <p className="muted">No meaningful observations have been recorded for this task.</p>}
    {result?.truncated&&<p className="muted">Showing the latest 100 persisted notes.</p>}
    {result?.context?.length>0&&<details className="ecc-command-sources"><summary>Engineering context supplied</summary>
      <ul>{result.context.map(receipt=><li key={receipt.consumer+':'+receipt.subject_id}>
        {receipt.consumer==='verifier'?'Verifier':'Implementation'} · {date(receipt.recorded_at)} · {receipt.bytes} bytes ·{' '}
        {receipt.lesson_ids.filter(id=>lessonId.test(id)).map(id=><React.Fragment key={id}>
          {result.lesson_titles?.[id]?<a href={'#memory/'+id}>{result.lesson_titles[id]}</a>:<span>Lesson {id.slice(7,15)} unavailable</span>}{' '}
        </React.Fragment>)}
      </li>)}</ul>
    </details>}
  </>;
}

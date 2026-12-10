import React, {useEffect, useState} from 'react';
import {ArrowLeft, ArrowRight, RefreshCw} from 'lucide-react';
import {activityHref} from './github-activity.mjs';
import {taskAttemptHref, taskHref} from './task-workspace.mjs';
import {taskEngineRequest} from './task-engine-client.mjs';
import './verifier-workspace.css';

const states = {
  queued:'Queued', active:'Review running', running:'Review running', verifying:'Review running', passed:'Passed',
  repair_required:'Repair required', externally_blocked:'Externally blocked',
  rejected:'Rejected', cancelled:'Cancelled', superseded:'Superseded',
};
const filters = [
  ['all','All reviews'],['active','Queued and running'],['repair_required','Repair required'],
  ['externally_blocked','Externally blocked'],['passed','Passed'],['rejected','Rejected'],
];
const tones = {passed:'passed', active:'running', running:'running', verifying:'running', repair_required:'ready',
  externally_blocked:'blocked', rejected:'rejected', queued:'proposed', failed:'failed'};
const modes = {manual:'Manual review',verify:'Independent verification',
  publish:'PR and CI qualification',integrate:'Protected integration'};
const normalized = value => typeof value === 'string' ? value.replaceAll('-','_') : '';
const githubId = value => Number.isSafeInteger(value) && value > 0;
const identity = value => typeof value === 'string' && /^[a-f0-9]{40,64}$/.test(value);
const label = value => typeof value === 'string' ? value.replace(/[_-]+/g,' ') : 'Unreported';
const reviewKey = review => review.id || [review.task_id,review.attempt_id,review.revision].join(':');
const list = value => Array.isArray(value) ? value : [];
const safeTaskId = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value);
const timestamp = value => typeof value === 'number' ? value : Date.parse(value ?? '');
const when = value => Number.isFinite(timestamp(value)) ?
  new Date(timestamp(value)).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}) : null;
export const verifierHref = taskId => safeTaskId(taskId) ? '#verifier/'+encodeURIComponent(taskId) : '#verifier';

function QueueCandidate({taskId,headers,reviews,onQueued}) {
  const [candidate,setCandidate]=useState(null);
  const [status,setStatus]=useState('');
  useEffect(()=>{
    const ctl=new AbortController();
    setCandidate(null);setStatus('');
    taskEngineRequest({op:'get',task_id:taskId},headers,{signal:ctl.signal}).then(detail=>{
      if(ctl.signal.aborted)return;
      const attempt=detail.attempts?.at(-1);
      if(detail.task?.id===taskId && detail.lifecycle?.state==='verifying' && attempt?.state==='verifying' &&
        /^attempt_[a-f0-9-]{36}$/.test(attempt?.id??'') && /^[a-f0-9]{40}$/.test(attempt.candidate_revision??'') &&
        attempt.candidate_revision!==attempt.revision) {
        setCandidate({task_id:taskId,attempt_id:attempt.id,revision:attempt.candidate_revision});
      }
    }).catch(()=>{});
    return ()=>ctl.abort();
  },[taskId,headers]);
  const sent=reviews.some(item=>candidate && item.attempt_id===candidate.attempt_id && item.revision===candidate.revision &&
    normalized(item.state)!=='superseded');
  async function queue(){
    setStatus('sending');
    try{
      const r=await fetch('/api/verifier/v1',{method:'POST',cache:'no-store',headers:{...headers,'content-type':'application/json'},
        body:JSON.stringify({op:'enroll',...candidate})});
      if(!r.ok){setStatus(r.status===409?'stale':'error');return;}
      const data=await r.json();
      if(data.review?.task_id!==candidate.task_id || data.review?.attempt_id!==candidate.attempt_id ||
         data.review?.revision!==candidate.revision){setStatus('error');return;}
      setStatus('queued');onQueued();
    }catch{setStatus('error');}
  }
  if(!candidate)return null;
  return <div className="verifier-row">
    <button type="button" className="quiet-button" disabled={sent||status==='sending'||status==='queued'||status==='stale'}
      onClick={queue}>{sent||status==='queued'?'Review already recorded':status==='sending'?'Queuing…':'Queue independent review'}</button>
    {status==='queued'&&<small role="status">Review queued for this exact candidate.</small>}
    {status==='stale'&&<small role="status">The candidate changed. Refresh the Task before queuing.</small>}
    {status==='error'&&<small role="status">Could not confirm enrollment. Refresh reviews before trying again.</small>}
  </div>;
}
function ReviewStatus({value}) {
  const state = normalized(value);
  return <span className={'status status-'+(tones[state]??'unavailable')}>
    <span className="status-light" aria-hidden="true"/>{states[state] ?? label(state||null)}
  </span>;
}

function EvidenceList({items}) {
  return <ul className="verifier-evidence">{list(items).flatMap((item,index)=>{
    if(typeof item==='string') return [<li key={index}><code>{item}</code></li>];
    const name = item?.label ?? item?.type;
    const ref = item?.reference ?? item?.path;
    if(!name && !ref && !item?.detail) return [];
    return [<li key={index}>{name && <span>{name}</span>}
      {ref && <code>{ref}</code>}{item.detail && <span>{item.detail}</span>}</li>];
  })}</ul>;
}

function Criterion({criterion,index}) {
  const criterionId = criterion.criterion_id ?? criterion.id ?? 'Criterion '+(index+1);
  return <li className="verifier-criterion">
    <div className="verifier-row"><strong>{criterion.title || criterionId}</strong>
      <ReviewStatus value={criterion.status ?? criterion.outcome}/></div>
    {criterion.title && <small>{criterionId}</small>}
    {criterion.severity && <small>Severity: {label(criterion.severity)}</small>}
    {criterion.finding && <p>{criterion.finding}</p>}
    {criterion.repair && <p><strong>Requested repair:</strong> {criterion.repair}</p>}
    {list(criterion.evidence).length>0 && <EvidenceList items={criterion.evidence}/>}
  </li>;
}

function ReviewCard({review,title}) {
  const updated = when(review.updated_at);
  const base = review.base_revision;
  const telemetry = review.telemetry;
  const href = safeTaskId(review.attempt_id) ? taskAttemptHref(review.task_id,review.attempt_id) : taskHref(review.task_id);
  return <article className="panel verifier-card">
    <div className="verifier-row"><div>
      <span className="kicker">INDEPENDENT CANDIDATE REVIEW</span>
      <h2>{title || review.task_id}</h2>
    </div><ReviewStatus value={review.state}/></div>
    <div className="verifier-meta">
      <a className="text-button" href={href}>{safeTaskId(review.attempt_id) ? 'Inspect implementation attempt' : 'Open task'} <ArrowRight size={14} aria-hidden="true"/></a>
      {githubId(review.pr_number) && <a className="text-button" href={activityHref('pulls',review.pr_number)}>PR #{review.pr_number}</a>}
      {githubId(review.ci_run_id) && <a className="text-button" href={activityHref('runs',review.ci_run_id)}>CI run {review.ci_run_id}</a>}
      {updated && <span>Updated {updated}</span>}
    </div>
    <dl className="verifier-identities">
      <div><dt>Base revision</dt><dd>{identity(base)?<code>{base}</code>:'Unreported'}</dd></div>
      <div><dt>Candidate revision</dt><dd>{identity(review.revision)?<code>{review.revision}</code>:'Unreported'}</dd></div>
      <div><dt>Candidate tree</dt><dd>{identity(review.tree)?<code>{review.tree}</code>:'Unreported'}</dd></div>
      {review.spec_version!=null && <div><dt>Task specification</dt><dd>Version {review.spec_version}</dd></div>}
      {review.policy_mode && <div><dt>Automation policy</dt><dd>{modes[review.policy_mode] ?? label(review.policy_mode)}</dd></div>}
      {(telemetry?.observed_model || review.model) && <div><dt>Observed verifier model</dt><dd>{telemetry?.observed_model ?? review.model}</dd></div>}
      {(telemetry?.observed_thinking || review.thinking) && <div><dt>Observed thinking level</dt><dd>{label(telemetry?.observed_thinking ?? review.thinking)}</dd></div>}
      {telemetry?.selection?.model && <div><dt>Requested verifier model</dt><dd>{telemetry.selection.model}</dd></div>}
      {telemetry?.selection?.thinking && <div><dt>Requested thinking level</dt><dd>{label(telemetry.selection.thinking)}</dd></div>}
      {Number.isInteger(review.repair_count) && <div><dt>Repair cycles recorded</dt><dd>{review.repair_count}
        {Number.isInteger(review.repair_limit) ? ' of '+review.repair_limit : ''}</dd></div>}
    </dl>
    {review.blocker && <div className="notice"><span>{review.blocker}</span></div>}
    {telemetry && <details className="workspace-disclosure">
      <summary>Review telemetry</summary>
      <dl className="verifier-identities">
        {Number.isFinite(telemetry.duration_ms) && <div><dt>Observed duration</dt><dd>{(telemetry.duration_ms/1000).toLocaleString()} seconds</dd></div>}
        {Object.entries({input_tokens:'Input tokens',cached_input_tokens:'Cached input tokens',
          output_tokens:'Output tokens',reasoning_output_tokens:'Reasoning output tokens'}).map(([id,title])=>
          <div key={id}><dt>{title}</dt><dd>{Number.isSafeInteger(telemetry.usage?.[id]) ?
            telemetry.usage[id].toLocaleString() : 'Unreported'}</dd></div>)}
      </dl>
    </details>}
    <h3>Criterion results</h3>
    {list(review.criteria).length ? <ol className="verifier-criteria">
      {review.criteria.filter(criterion=>criterion && typeof criterion==='object').map((criterion,index)=>
        <Criterion key={index} criterion={criterion} index={index}/>)}
    </ol> : <p>No criterion findings have been recorded for this review.</p>}
    {normalized(review.state)==='passed' && <p className="verifier-note">This review applies only to this candidate and does not replace CI, owner approval, or external qualification.</p>}
  </article>;
}

export function VerifierWorkspace({ taskId, tasks, headers, demo, refreshVersion }) {
  const [snapshot,setSnapshot] = useState({status:'loading',reviews:[]});
  const [filter,setFilter] = useState('all');
  const [reload,setReload] = useState(0);
  useEffect(()=>{
    if(demo)return;
    let controller;
    let active=true;
    async function refresh(){
      if(!active || document.hidden || controller) return;
      const request = new AbortController();
      controller=request;
      try{
        const response = await fetch('/api/verifier/v1',{headers,cache:'no-store',signal:request.signal});
        if(!active || request.signal.aborted) return;
        if([404,405].includes(response.status)){
          setSnapshot({status:'unavailable',reviews:[]}); return;
        }
        if([401,403].includes(response.status)){
          setSnapshot({status:'restricted',reviews:[]}); return;
        }
        if(!response.ok) throw Error('Verifier request failed');
        const data = await response.json();
        if(!active || request.signal.aborted) return;
        if(typeof data?.access?.enabled!=='boolean' || !Array.isArray(data.reviews)) throw Error('Invalid verifier response');
        setSnapshot(data.access.enabled ? {status:'ready',reviews:data.reviews.filter(review=>safeTaskId(review?.task_id))} :
          {status:'disabled',reviews:[]});
      }catch{
        if(active && !request.signal.aborted) setSnapshot(previous=>({status:'error',reviews:previous.reviews}));
      }finally{controller=undefined;}
    }
    refresh();
    const interval = window.setInterval(refresh,15_000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{active=false;controller?.abort();window.clearInterval(interval);document.removeEventListener('visibilitychange',refresh);};
  },[demo,headers,reload,refreshVersion]);
  if(demo) return <section className="panel"><p>Switch to Live to see real independent verification. Demo mode does not request private reviews.</p></section>;

  const inScope = snapshot.reviews.filter(review=>!taskId||review.task_id===taskId);
  const visible = inScope.filter(review=>filter==='all' || (filter==='active' ?
    ['queued','active','running','verifying'].includes(normalized(review.state)) : normalized(review.state)===filter)).toSorted(
      (left,right)=>(timestamp(right.updated_at)||0)-(timestamp(left.updated_at)||0));
  const titles = new Map(tasks.map(task=>[task.id,task.title]));
  const messages = {loading:'Loading independent reviews…', unavailable:'Verifier is not available in this application.',
    disabled:'Independent verification is not enabled in this application.', restricted:'You do not have access to these reviews.',
    error:snapshot.reviews.length ? 'Could not refresh. Showing last observed reviews.' : 'Could not load verification reviews.'};
  return <div className="verifier-workspace">
    <section className="panel" aria-label="Verifier review controls">
      <div className="verifier-row">
        <div>{taskId ? <a className="text-button" href={verifierHref()}><ArrowLeft size={14} aria-hidden="true"/> All verification reviews</a> :
          <p className="verifier-intro">Read objective-based findings bound to the source reviewed.</p>}
          {taskId && <p className="verifier-intro">Reviews for <a className="text-button" href={taskHref(taskId)}>{titles.get(taskId)??taskId}</a></p>}</div>
        <div className="verifier-filters">
          <label className="select">
            <select aria-label="Filter reviews" value={filter} onChange={event=>setFilter(event.target.value)}>
              {filters.map(([value,text])=><option key={value} value={value}>{text}</option>)}
            </select>
          </label>
          <button type="button" className="icon-button" aria-label="Refresh verification reviews" onClick={()=>setReload(value=>value+1)}><RefreshCw size={16} aria-hidden="true"/></button>
        </div>
      </div>
      {taskId && /^task_[a-f0-9-]{36}$/.test(taskId) && snapshot.status==='ready' &&
        <QueueCandidate taskId={taskId} headers={headers} reviews={inScope} onQueued={()=>setReload(value=>value+1)}/>}
      {messages[snapshot.status] && <p role="status">{messages[snapshot.status]}</p>}
      {snapshot.status==='ready' && (!inScope.length ? <p>No independent reviews have been recorded{taskId?' for this task':''}.</p> :
        !visible.length ? <p>No reviews match this filter.</p> : <p role="status">{visible.length} of {inScope.length} reviews</p>)}
    </section>
    <div className="verifier-cards">{visible.map((review,index)=>
      <ReviewCard key={reviewKey(review)+':'+index} review={review} title={titles.get(review.task_id)??review.title}/>)}</div>
  </div>;
}

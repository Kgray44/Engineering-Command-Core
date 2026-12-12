import React, {useEffect,useId,useRef,useState} from 'react';
import {ArrowUpRight,AudioLines,BellDot,BookOpen,ChevronRight} from 'lucide-react';
import {activityHref} from './github-activity.mjs';
import {planningDocumentHref} from './planning-source.mjs';
import {taskHref} from './task-workspace.mjs';
import {parseVerifierHref,verifierRunHref} from './verifier-routes.mjs';
import {AskLauncher} from './ask-launcher.jsx';
import {AskChatPanel} from './ask-chat.jsx';
import './command-intelligence.css';

const commandPath='/api/command-intelligence/v1';
const intelligencePath='/api/intelligence';
const textStates={
  NOT_CONFIGURED:'Connect OpenAI in Intelligence settings to generate an interpretation.',
  DISABLED:'This capability is disabled in Intelligence settings.',
  UNAVAILABLE:'Intelligence is temporarily unavailable.',
  INVALID_OUTPUT:'The answer couldn’t be verified against the current records.',
  TIMEOUT:'OpenAI took too long to respond.',
  DATA_RESTRICTED:'The current Intelligence settings don’t allow this context to be sent.',
  SOURCE_UNAVAILABLE:'Current evidence is unavailable for this request.',
  STALE:'The source changed. Review the latest record and try again.',
  BUDGET_EXHAUSTED:'The configured Intelligence budget has been reached.',
  RATE_LIMITED:'Intelligence is busy. Try again shortly.',
  NOT_ELIGIBLE:'This request is outside the configured Intelligence policy.',
};
const changed=['features','improvements','fixes','performance','engineering','breaking','limitations'];
const categories={features:'Features',improvements:'Improvements',fixes:'Fixes',performance:'Performance',engineering:'Verification and infrastructure',breaking:'Breaking changes',limitations:'Known limitations'};
const eventLabels={completed:'Completed',verified:'Independently verified',merged:'Merged',repairing:'Repair activity',recovered:'Recovery confirmed',failed:'Failures',interrupted:'Interrupted',blocked:'Blocked',owner:'Owner review',security:'Security',authorization:'Authorization',policy:'Policy'};
const dateText=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():null;
const short=value=>value?.slice(0,10);
const recentQuestions=['What completed overnight?','Which workers are active?','What is blocking this project?','Have we encountered this failure before?'];
const taskId=/^task_[a-f0-9-]{36}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function request(path,headers,{body,signal}={}) {
  const response=await fetch(path,{cache:'no-store',signal,headers:{...headers,...(body?{'content-type':'application/json'}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  const data=await response.json().catch(()=>null);
  return data?.state?data:{state:'UNAVAILABLE'};
}
export function readCommand(view,subject,headers,signal) {
  return request(commandPath+'?'+new URLSearchParams({view,...subject}),headers,{signal});
}
function analyze(capability,subject,headers,signal) {
  return request(intelligencePath,headers,{signal,body:{op:'analyze',capability,subject,operationId:crypto.randomUUID()}});
}
function sourceLink({type,canonicalId},record) {
  if(type==='task') return taskHref(canonicalId);
  if(type==='project'&&uuid.test(canonicalId)) return '#projects/'+canonicalId;
  if(type==='verifier') return verifierRunHref(canonicalId,record?.task_id);
  if(type==='verifier-overview') return '#verifier';
  if(type==='running-work') return '#overview';
  if(type==='failure-scope') return '#tasks';
  if(type==='delivery'&&taskId.test(canonicalId)) return '#merge?task='+encodeURIComponent(canonicalId);
  if(type==='ci-run'&&/^\d+$/.test(canonicalId)) return activityHref('runs',canonicalId);
  if(type==='pull'&&/^\d+$/.test(canonicalId)) return activityHref('pulls',canonicalId);
  if(type==='memory'&&/^[a-z0-9_-]{10,100}$/i.test(canonicalId)) return '#memory/'+canonicalId;
  if(type==='commit'&&/^[a-f0-9]{40}$/.test(canonicalId)) return '#commits/'+canonicalId;
  if (type==='event'&&canonicalId.startsWith('pr:')) return activityHref('pulls',Number(canonicalId.slice(3)));
  if (type==='event'&&record?.kind==='verified') return verifierRunHref(record.subject);
  if (type==='event'&&taskId.test(record?.subject??'')) return taskHref(record.subject);
  return type==='overview'?'#engineering-briefing':null;
}
function sourceDescription(record) {
  const subject=record.title??record.name??record.signature??record.criterion??record.objective??record.sha??record.id;
  const state=record.state??(record.merged?'merged':null);
  const counts=record.counts&&Object.entries(record.counts).filter(([,value])=>value>0).map(([kind,value])=>eventLabels[kind]+' '+value).join(' · ');
  const detail=[state,counts,record.active!=null?record.active+' active':null,record.blocked!=null?record.blocked+' blocked':null,
    record.reason,record.confidence,record.applicability,record.outcomes!=null?record.outcomes+' failed reviews':null,
    record.workers?record.workers.filter(worker=>worker.fresh).length+' workers with recent heartbeats':null,
    record.blockers?.length?record.blockers.length+' dependencies':null,
    record.attempts?.length?record.attempts.length+' recorded attempts':null,
    record.elapsedMs!=null?Math.round(record.elapsedMs/60000)+' minutes reported':null,record.at&&dateText(record.at)]
    .filter(Boolean).join(' · ');
  return {subject,detail};
}
function SourceList({result,projection,onNavigate,max=12,collapsed=false}) {
  const byId=new Map((projection?.input?.evidence??[]).map(evidence=>[evidence.id,evidence.record]));
  const presentations=new Map((result?.presentation?.sources??[]).map(source=>[source.id,source]));
  if(!result?.sources?.length) return null;
  return <details className="ecc-command-sources" open={!collapsed&&!result.value||undefined}><summary>Sources ({collapsed?Math.min(max,result.sources.length):result.sources.length})</summary>
    <ul>{result.sources.slice(0,max).map(source=>{
      const record=byId.get(source.id)??{};
      const {subject,detail}=sourceDescription(record);
      const metadata=presentations.get(source.id);
      const label=(source.type==='planning-document'?metadata?.title:subject??metadata?.title)??(source.type==='overview'?'Engineering briefing':source.type+' '+(source.type==='commit'?short(source.canonicalId):source.canonicalId));
      const external=source.type==='planning-document'&&planningDocumentHref(source.canonicalId,metadata?.document);
      const href=external||sourceLink(source,record);
      return <li key={source.id+source.canonicalId}>{href?<a href={href}
        {...(external?{target:'_blank',rel:'noreferrer'}:{onClick:onNavigate})}>{label}</a>:<strong>{label}</strong>}
        {detail&&<small>{detail}</small>}</li>;
    })}</ul></details>;
}

function visualSourceLink(result,id) {
  const source=result.sources?.find(item=>item.id===id);
  return source?sourceLink(source):null;
}
function AnalysisResult({result,projection,onNavigate,headers}) {
  const [message,setMessage]=useState('');
  if (!result) return null;
  const value=result.presentation?.advice??result.value;
  if (result.state!=='READY'||!value) return <p className="low" role="status">{textStates[result.state]??'Analysis could not be generated. The underlying records remain available.'}</p>;
  const labels={observations:'Observed facts',interpretation:'Interpretation',suggestedActions:'Suggested actions',missingEvidence:'Missing evidence'};
  return <div className="ecc-command-analysis" role="status">
    <small>{result.synthetic?'Synthetic qualification':'AI-assisted'} · {result.cached?'Cached · ':''}{result.createdAt?dateText(result.createdAt)+' · ':''}{result.coverage}</small>
    {Object.keys(labels).map(name=>value[name]?.length>0&&<div key={name}><strong>{labels[name]}</strong>
      <ul>{value[name].map((line,i)=><li key={i}>{line}</li>)}</ul></div>)}
    {value.uncertainty&&<p><strong>Uncertainty</strong> {value.uncertainty}</p>}
    <SourceList result={result} projection={projection} onNavigate={onNavigate}/>
    <div className="ecc-command-row ecc-command-wrap">
      <button type="button" className="quiet-button" onClick={()=>{
        const report=Object.entries(labels).filter(([key])=>value[key]?.length).map(([key,label])=>[label,...value[key]].join('\n')).join('\n\n');
        const refs=result.sources?.map(source=>sourceLink(source)).filter(Boolean).map(href=>new URL(href,window.location.href).href).join('\n');
        navigator.clipboard.writeText([report,value.uncertainty,refs].filter(Boolean).join('\n\n')).then(()=>setMessage('Analysis copied.'),()=>setMessage('Copy unavailable.'));
      }}>Copy analysis</button>
      {uuid.test(result.id??'')&&<button type="button" className="quiet-button" onClick={async()=>{
        const reply=await fetch(intelligencePath,{method:'POST',headers:{...headers,'content-type':'application/json'},
          body:JSON.stringify({op:'feedback',resultId:result.id,value:'helpful'})}).catch(()=>null);
        setMessage(reply?.ok?'Feedback recorded.':'Feedback unavailable.');
      }}>Mark helpful</button>}
      {message&&<small>{message}</small>}
    </div>
  </div>;
}
export function AnalyzeButton({id,capability,subject,headers,label,disabled=false}) {
  const [state,setState]=useState(null);
  const pending=useRef(null);
  const identity=JSON.stringify(subject);
  useEffect(()=>()=>pending.current?.abort(),[identity]);
  const result=state?.identity===identity?state:null;
  async function run() {
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;
    setState({identity,busy:true});
    const data=await analyze(capability,subject,headers,controller.signal).catch(()=>({state:'UNAVAILABLE'}));
    if(!controller.signal.aborted) setState({identity,data});
  }
  return <div className="ecc-command-control">
    <button id={id} type="button" className="quiet-button" onClick={run} disabled={disabled||result?.busy}>{result?.busy?'Analyzing…':label}</button>
    <AnalysisResult key={result?.data?.id} result={result?.data} headers={headers}/>
  </div>;
}

function exposeIntelligenceAction(id,activate=false) {
  const target=document.getElementById(id);
  if (!target || target.closest('[hidden]')) return false;
  if (activate) target.click();
  if (target instanceof HTMLDetailsElement) target.open=true;
  const focus=target.matches('button,input,select,textarea,a[href]')?target:
    target.querySelector(target.matches('form')?'input,select,textarea':'summary,h2,h3,h4')??target;
  if (focus.tabIndex<0&&!focus.hasAttribute('tabindex')) focus.tabIndex=-1;
  focus.focus({preventScroll:true});
  target.scrollIntoView({block:'start'});
  return true;
}

export function AskECC({headers,demo,projectId,currentTaskId,actions=[]}) {
  const [question,setQuestion]=useState('');
  const [turns,setTurns]=useState([]);
  const [busy,setBusy]=useState(false);
  const [shortcutStatus,setShortcutStatus]=useState('');
  const [phase,setPhase]=useState('closed');
  const expanded=phase!=='closed';
  const dialog=useRef(null);
  const input=useRef(null);
  const trigger=useRef(null);
  const opener=useRef(null);
  const pending=useRef(null);
  const travel=useRef("closed");
  const sourceDestination=useRef(null);
  const id=useId();

  function preset(text) {
    setQuestion(text);
    input.current?.focus();
  }
  function open(text,origin) {
    if (dialog.current?.open) return;
    opener.current=origin??trigger.current;
    setShortcutStatus('');
    if(text) setQuestion(text);
    const panel=dialog.current;
    if(!panel) return;
    panel.showModal();
    const anchor=trigger.current?.getBoundingClientRect();
    const box=panel.getBoundingClientRect();
    panel.style.setProperty('--chat-origin-x',((anchor?.left??box.right)+(anchor?.width??0)/2-box.left)+'px');
    panel.style.setProperty('--chat-origin-y',((anchor?.top??box.bottom)+(anchor?.height??0)/2-box.top)+'px');
    travel.current=window.matchMedia('(prefers-reduced-motion: reduce)').matches?'open':'opening';
    setPhase(travel.current);
    input.current?.focus();
  }
  function reveal(action,origin) {
    if ((action.target&&exposeIntelligenceAction(action.target))||
        (action.fallbackTarget&&exposeIntelligenceAction(action.fallbackTarget))||
        (action.activate&&exposeIntelligenceAction(action.activate,true))) {
      setShortcutStatus('');
      return;
    }
    if (action.route && window.location.hash!==action.route) {
      window.location.hash=action.route;
      setShortcutStatus('');
      return;
    }
    if (action.question) open(action.question,origin);
    else setShortcutStatus('This action is still loading or its source is unavailable.');
  }

  function animateClose(){
    if(!dialog.current?.open||travel.current==='closing') return;
    travel.current='closing';
    if(window.matchMedia('(prefers-reduced-motion: reduce)').matches) dialog.current.close();
    else setPhase('closing');
  }
  function onTravelEnd(finished) {
    if (travel.current!==finished) return;
    if(finished==='closing') dialog.current?.close();
    else {
      travel.current='open';
      setPhase('open');
    }
  }
  function close(){
    travel.current='closed';
    setPhase('closed');
    const destination=sourceDestination.current;
    sourceDestination.current=null;
    if(destination) {
      const focusDestination=()=>{
        if(window.location.hash!==destination||exposeIntelligenceAction(destination.slice(1))) return;
        const heading=document.querySelector('main h1')??document.querySelector('main h2')??document.querySelector('main');
        if(!heading) return;
        if(!heading.hasAttribute('tabindex')) heading.tabIndex=-1;
        heading.focus({preventScroll:true});
      };
      if(window.location.hash===destination) focusDestination();
      else {
        window.addEventListener('hashchange',()=>requestAnimationFrame(focusDestination),{once:true});
        window.location.hash=destination;
      }
      return;
    }
    const target=opener.current?.isConnected?opener.current:trigger.current;
    target?.focus();
  }
  useEffect(()=>{
    function key(event) {
      const editing=event.target?.closest?.('input, textarea, select, [contenteditable=true]');
      if(event.altKey&&!event.ctrlKey&&!event.metaKey&&event.code==='KeyK'&&!editing) {
        event.preventDefault();
        open();
      }
    }
    window.addEventListener('keydown',key);
    return ()=>{
      window.removeEventListener('keydown',key);
      pending.current?.abort();
    };
  },[]);

  function newChat() {
    pending.current?.abort();
    pending.current=null;
    setTurns([]);
    setQuestion('');
    setBusy(false);
    input.current?.focus();
  }
  async function send(text,retryId) {
    if(demo||!text||pending.current||phase==='closing') return;
    const retry=retryId?turns.find(turn=>turn.id===retryId):null;
    const route=window.location.hash;
    const verifier=parseVerifierHref(route);
    const workspaceView=verifier?'verifier':route.startsWith('#projects')?'projects':route.startsWith('#tasks')?'tasks'
      :route.startsWith('#pull-requests')?'pulls':route.startsWith('#ci-runs')?'ci':route.startsWith('#memory')?'memory'
        :route.startsWith('#merge')?'delivery':'overview';
    const scope=retry?.scope??{
      workspaceView,
      ...(currentTaskId&&taskId.test(currentTaskId)?{taskId:currentTaskId}:{}),
      ...(projectId&&uuid.test(projectId)?{projectId}:{}),
      ...(verifier?.run?{verifierRunId:verifier.run}:{}),
    };
    const prior=retry?turns.slice(0,turns.indexOf(retry)):turns;
    const history=prior.filter(turn=>turn.scope?.taskId===scope.taskId&&turn.scope?.projectId===scope.projectId&&
      turn.scope?.verifierRunId===scope.verifierRunId&&turn.scope?.workspaceView===scope.workspaceView&&
      (turn.analysis?.state==='READY'||turn.projection?.state==='READY')).slice(-3).map(turn=>{
      const result=turn.analysis?.state==='READY'?turn.analysis:turn.projection;
      const taskSources=(result.sources??[]).filter(source=>source.type==='task'&&taskId.test(source.canonicalId));
      const visualAliases=new Set(result.presentation?.visual?.groups?.flatMap(group=>group.items.map(item=>item.source)));
      const visualTasks=taskSources.filter(source=>visualAliases.has(source.id));
      const ids=[...new Set((visualTasks.length?visualTasks:taskSources).map(source=>source.canonicalId))].slice(0,6);
      return {question:[...turn.question].slice(0,420).join(''),
        reply:[...(result.presentation?.reply?.answer??result.value?.answer??'')].slice(0,380).join(''),
        ...(ids.length?{taskIds:ids}:{})};
    });
    const subject={question:text,history,...scope};
    const turnId=retryId??crypto.randomUUID();
    const controller=new AbortController();
    pending.current=controller;
    function updateTurn(values) {
      setTurns(current=>current.map(turn=>turn.id===turnId?{...turn,...values}:turn));
    }
    if(retryId) updateTurn({analysis:null,projection:null});
    else {
      setTurns(current=>[...current,{id:turnId,question:text,scope}].slice(-40));
      setQuestion('');
    }
    setBusy(true);
    input.current?.focus({preventScroll:true});
    try {
      const analysis=await analyze('INT-08',subject,headers,controller.signal).catch(()=>({state:'UNAVAILABLE'}));
      const projection=analysis.state==='READY'||controller.signal.aborted?null:
        await request(commandPath,headers,{body:subject,signal:controller.signal}).catch(()=>null);
      if(!controller.signal.aborted) updateTurn({analysis,projection,status:textStates[analysis.state]??'An answer couldn’t be generated. Try again.'});
      else updateTurn({analysis:{state:'CANCELLED'},projection:null,status:'Response stopped.'});
    } finally {
      if(pending.current===controller) {
        pending.current=null;
        setBusy(false);
      }
    }
  }
  function followSource(event) {
    if(event.button!==0||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey) return;
    event.preventDefault();
    sourceDestination.current=event.currentTarget.hash;
    animateClose();
  }
  function renderSources(analysis,projection) {
    return <SourceList result={projection??analysis} projection={projection} onNavigate={followSource} collapsed max={projection?5:32}/>;
  }
  async function helpful(resultId) {
    const reply=await fetch(intelligencePath,{method:'POST',headers:{...headers,'content-type':'application/json'},
      body:JSON.stringify({op:'feedback',resultId,value:'helpful'})}).catch(()=>null);
    return reply?.ok===true;
  }

  return <>
    <AskLauncher buttonRef={trigger} dialogId={id+'-dialog'} expanded={expanded} onOpen={()=>open()}/>
    {(actions.length>0||shortcutStatus)&&<section className="ecc-intelligence-strip" aria-label="ECC Intelligence">
      <span className="ecc-intelligence-label"><AudioLines size={15} aria-hidden="true"/> ECC Intelligence</span>
      {actions.length>0&&<div className="ecc-intelligence-actions">
        {actions.map(action=>action.href
          ? <a key={action.label} href={action.href}>{action.label}<ArrowUpRight size={12} aria-hidden="true"/></a>
          : <button key={action.label} type="button" onClick={event=>reveal(action,event.currentTarget)}>{action.label}<ChevronRight size={13} aria-hidden="true"/></button>)}
      </div>}
      {shortcutStatus&&<p role="status" className="ecc-intelligence-status">{shortcutStatus}</p>}
    </section>}
    <AskChatPanel id={id} dialog={dialog} input={input} phase={phase} onClose={close}
      close={animateClose} onTravelEnd={onTravelEnd} demo={demo} question={question} onChange={setQuestion}
      onSubmit={()=>send(question.trim())} onPreset={preset} onNew={newChat} onStop={()=>pending.current?.abort()}
      onRetry={turn=>send(turn.question,turn.id)} onHelpful={helpful} renderSources={renderSources}
      linkFor={visualSourceLink} onNavigate={followSource}
      starters={recentQuestions} turns={turns} busy={busy}/>
  </>;
}

function useCommand(view,subject,headers,enabled,refresh=0) {
  const [state,setState]=useState(null);
  const key=JSON.stringify(subject);
  useEffect(()=>{
    if(!enabled) return;
    const controller=new AbortController();
    readCommand(view,subject,headers,controller.signal).then(data=>{
      if(!controller.signal.aborted)setState({key,refresh,data});
    }).catch(()=>{
      if(!controller.signal.aborted)setState({key,refresh,data:{state:'UNAVAILABLE'}});
    });
    return ()=>controller.abort();
  },[enabled,headers,key,refresh,view]);
  return enabled&&state?.key===key&&state.refresh===refresh?state.data:null;
}
function OutcomeList({items}) {
  return <ul className="ecc-command-outcomes">{items.map(item=><li key={item.groupId??item.id}>
    <span>{eventLabels[item.kind]}{item.count>1?' · '+item.count+' events':''}</span>
    <a href={item.href}>{item.title??'Open record'}</a>
    {item.mandatory&&<small>Owner attention</small>}
  </li>)}</ul>;
}
export function WorkerObservations({headers,Panel,refresh}) {
  const snapshot=useCommand('overview',{},headers,true,refresh);
  const workers=snapshot?.data?.workers;
  return <Panel title="Worker heartbeats">
    {!workers ? <p role="status">{snapshot?'Worker observations are unavailable.':'Reading worker observations…'}</p>
      : workers.length===0 ? <p className="low">No worker heartbeat is recorded in this workspace’s observation window.</p>
        : <div className="table-wrap"><table>
          <thead><tr><th scope="col">Worker</th><th scope="col">Observed state</th><th scope="col">Last heartbeat</th><th scope="col">Freshness</th></tr></thead>
          <tbody>{workers.map(worker=><tr key={worker.id}>
            <th scope="row"><code>{worker.id}</code></th><td>{String(worker.state??'Unknown').replaceAll('_',' ')}</td>
            <td><time dateTime={worker.heartbeat} title={worker.heartbeat}>{new Date(worker.heartbeat).toLocaleString()}</time></td>
            <td>{worker.fresh?'Observed in the last minute':'Last known'}</td>
          </tr>)}</tbody>
        </table></div>}
  </Panel>;
}
function windowTitle(interval) {
  const fmt=new Intl.DateTimeFormat(undefined,{timeZone:interval.timezone,dateStyle:'medium',timeStyle:'short'});
  return fmt.format(new Date(interval.start))+' – '+fmt.format(new Date(interval.end))+' · '+interval.timezone;
}
export function EngineeringBriefing({headers,Panel,refresh}) {
  const [window,setWindow]=useState(null);
  const [formError,setError]=useState('');
  const [run,setRun]=useState(0);
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const previous=new Date(Date.now()-86_400_000).toLocaleDateString('en-CA',{timeZone:zone});
  const now=useCommand('overview',{},headers,true,refresh);
  const recap=useCommand('briefing',window??{},headers,Boolean(window),run);
  const data=now?.data;
  function submit(event) {
    event.preventDefault();
    const selection=Object.fromEntries(new FormData(event.currentTarget));
    try {new Intl.DateTimeFormat(undefined,{timeZone:selection.timezone});}
    catch {setError('Enter an IANA timezone such as America/New_York.');return;}
    setError('');
    setWindow(selection);
    setRun(value=>value+1);
  }
  function outcomes(view) {
    return <>
      <p className="low">{windowTitle(view.interval)} · Read {new Intl.DateTimeFormat(undefined,{timeZone:view.interval.timezone,timeStyle:'short'}).format(new Date(view.asOf))} {view.interval.timezone}</p>
      <dl className="ecc-command-counters">{Object.entries(view.counts).filter(([key])=>['completed','verified','merged','repairing','failed','interrupted'].includes(key))
        .map(([key,count])=><div key={key}><dt>{eventLabels[key]}</dt><dd>{count}</dd></div>)}</dl>
      {view.usage?.observed&&<p className="low">Recorded tokens {view.usage.observed.input.toLocaleString()} input · {view.usage.observed.cached.toLocaleString()} cached · {view.usage.observed.output.toLocaleString()} output{view.usage.truncated?' · partial source set':''}</p>}
      {view.coverage.truncated&&<p role="status">The source window exceeded the read limit. Counts are lower bounds.</p>}
      <details className="ecc-command-sources"><summary>Source coverage</summary>
        <p>{view.coverage.application} · {view.coverage.repository} · {view.coverage.taskRegistry} registered Tasks.</p>
        <p>GitHub snapshot {view.coverage.github}{view.coverage.githubAt?' · '+dateText(view.coverage.githubAt):''}.</p>
        <ul>{view.coverage.notes.map(note=><li key={note}>{note}</li>)}</ul></details>
    </>;
  }
  return <Panel id="engineering-briefing" title="Engineering briefing" right={<BellDot size={18} aria-hidden="true"/>}>
    {!data&&<p role="status">{now?'Briefing records are unavailable.':'Reading engineering records…'}</p>}
    {data&&<>
      {outcomes(data)}
      <div className="ecc-briefing-layout"><div><h3>Needs attention</h3>
        {data.attention.length?<OutcomeList items={data.attention}/>:<p>No attention items in the recorded window.</p>}
        {data.attention.length>0&&<AnalyzeButton capability="INT-09" subject={{}} headers={headers} label="Explain attention items"/>}
      </div><div><h3>Work in progress</h3><p>{data.active} active Tasks · {data.blocked} blocked</p>
        <p>{data.workers.filter(worker=>worker.fresh).length} workers with a heartbeat in the last minute</p>
        <a href="#tasks">Open Task Control Center <ArrowUpRight size={13}/></a>
      </div></div>
    </>}
    <details id="intelligence-overnight-recap" className="ecc-command-sources"><summary>Overnight recap</summary>
      <form onSubmit={submit} className="ecc-command-fields">
        <label>Start date<input type="date" name="date" required defaultValue={previous}/></label>
        <label>Start time<input type="time" name="start" required defaultValue="18:00"/></label>
        <label>End time<input type="time" name="end" required defaultValue="08:00"/></label>
        <label>Timezone<input name="timezone" required maxLength={80} defaultValue={zone}/></label>
        <button className="quiet-button" type="submit">Read selected interval</button>
      </form>
      {formError&&<p role="alert">{formError}</p>}
      {window&&(!recap?<p role="status">Reading interval…</p>:recap.data?<div>
        {outcomes(recap.data)}
        {recap.data.events.length>0&&<OutcomeList items={recap.data.events}/>}
        <AnalyzeButton capability="INT-18" subject={window} headers={headers} label="Explain outcomes"/>
      </div>:<p role="status">The selected interval could not be read. Check the date and the local clock times.</p>)}
    </details>
  </Panel>;
}

export function ProjectInsight({detail,headers,Panel,refreshVersion}) {
  const projection=useCommand('project',{id:detail.id},headers,true,detail.version+':'+refreshVersion);
  const data=projection?.data;
  return <Panel id="project-intelligence" title="Project intelligence">
    {data?<>
      <p className="low">{data.coverage}</p>
      <p>{data.progress.tasks.active} active · {data.progress.tasks.blocked} blocked · {data.progress.milestones.accepted} of {data.progress.milestones.total} milestones accepted</p>
      {data.recommendations.length>0?<ul className="ecc-command-sources">{data.recommendations.map(item=><li key={item.kind+':'+(item.taskId??item.milestoneId)}>
        {item.taskId?<a href={taskHref(item.taskId)}>{item.text}</a>:item.text}
        {item.blockers?.length>0&&<ul>{item.blockers.map(blocker=><li key={blocker.type+':'+blocker.id}>
          {blocker.href?<a href={blocker.href}>{blocker.name}</a>:blocker.name??blocker.type+' '+blocker.id} · {blocker.state}</li>)}</ul>}
      </li>)}</ul>:<p>No eligible next actions are recorded for this Project.</p>}
      {data.sharedDependencies.length>0&&<p>Shared dependencies {data.sharedDependencies.map(entry=>(entry.name??entry.id)+' ('+entry.count+' Tasks)').join(', ')}</p>}
      <div className="ecc-command-row ecc-command-wrap">
        <AnalyzeButton key={'project:'+detail.version+':'+refreshVersion} id="intelligence-project-explain" capability="INT-05" subject={{id:detail.id}} headers={headers} label="Explain project state"/>
        <AnalyzeButton key={'actions:'+detail.version+':'+refreshVersion} id="intelligence-project-next" capability="INT-30" subject={{id:detail.id}} headers={headers} label="Suggest next actions"/>
      </div>
    </>:<p role="status">{projection?'Project intelligence is unavailable.':'Reading Project records…'}</p>}
  </Panel>;
}

export function PullIntelligence({detail,headers,Panel,isCurrent}) {
  const subject={number:String(detail.number),head:detail.head.sha,base:detail.base.sha};
  return <Panel id="intelligence-pr-summary" title="Pull request summary">
    <p className="low">Head {short(subject.head)} · Base {short(subject.base)} · Changed files {detail.files?.length??0} of {detail.changed_files??'unknown'}</p>
    {isCurrent?<AnalyzeButton key={subject.head+subject.base} capability="INT-16" subject={subject} headers={headers} label="Summarize this revision"/>
      :<p>Refresh GitHub details before requesting a summary for the current head.</p>}
    <a href="#changelog">Draft a changelog from merged changes <ArrowUpRight size={13}/></a>
  </Panel>;
}
export function CommitIntelligence({sha,pr,headers,Panel}) {
  const subject={sha,...(pr?{pr}:{})};
  const projection=useCommand('commit',subject,headers,true);
  const commit=projection?.data;
  return <Panel id="intelligence-commit-summary" title="Commit summary"><p className="mono">{sha}</p>
    {commit?<>
      <h3>{commit.title??'Commit'}</h3>
      <p className="low">{dateText(commit.at)} · {commit.partial?'Partial changed file coverage':'Changed files'}</p>
      {commit.files.length>0&&<ul className="ecc-command-sources">{commit.files.map(file=><li key={file.path}><strong>{file.path}</strong>
        <small>{file.status} · +{file.added??'?'}/−{file.removed??'?'}</small></li>)}</ul>}
      <AnalyzeButton capability="INT-15" subject={subject} headers={headers} label="Summarize this commit"/>
      <a href={commit.href} target="_blank" rel="noreferrer">Open this commit on GitHub <ArrowUpRight size={13}/></a>
    </>:<p role="status">{projection?'Exact commit evidence unavailable.':'Reading commit evidence…'}</p>}
  </Panel>;
}
function draftFromMergedChanges(changes) {
  const groups={};
  const conventional={feat:'Features',fix:'Fixes',perf:'Performance',refactor:'Improvements',
    docs:'Verification and infrastructure',test:'Verification and infrastructure',ci:'Verification and infrastructure',build:'Verification and infrastructure'};
  for (const change of changes) {
    const prefix=/^(\w+)(?:\([^)]*\))?(!)?:/.exec(change.title??'');
    const group=prefix?.[2]?'Breaking changes':conventional[prefix?.[1]]??'Other merged changes';
    (groups[group]??=[]).push('- '+change.sha.slice(0,10)+' '+(change.title??'Commit')+' ('+change.href+')');
  }
  return Object.entries(groups).map(([group,items])=>'## '+group+'\n\n'+items.join('\n')).join('\n\n');
}
function releaseText(values) {
  return changed.filter(kind=>values[kind]?.length).map(kind=>'## '+categories[kind]+'\n\n'+values[kind].map(line=>'- '+line).join('\n')).join('\n\n');
}
export function Changelog({headers,Panel,mainRevision}) {
  const [range,setRange]=useState(null);
  const [draft,setDraft]=useState('');
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const [working,setWorking]=useState(false);
  const controller=useRef(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function select(event) {
    event.preventDefault();
    const subject=Object.fromEntries(new FormData(event.currentTarget));
    const current=new AbortController();
    controller.current?.abort();
    controller.current=current;
    setRange(null);setDraft('');setBusy(true);setStatus('');
    try {
      const selected=await readCommand('range',subject,headers,current.signal);
      if(!current.signal.aborted&&selected.data) {
        setRange(selected.data);
        setDraft(draftFromMergedChanges(selected.data.changes));
      } else if(!current.signal.aborted) setStatus('Use exact main commits with the start before the end. Select a range of at most 30 commits.');
    } catch {if(!current.signal.aborted)setStatus('The merge range is temporarily unavailable.');}
    finally {if(!current.signal.aborted)setBusy(false);}
  }
  async function generate() {
    const selected=range;
    if(!selected||working) return;
    setWorking(true);setStatus('');
    const result=await analyze('INT-17',{start:selected.start,end:selected.end},headers,controller.current?.signal).catch(()=>({state:'UNAVAILABLE'}));
    if(!controller.current?.signal.aborted&&range===selected) {
      if (result.state==='READY'&&result.value) {
        const notes=releaseText(result.value);
        if(notes) setDraft(notes+'\n\n## Sources\n\n'+selected.changes.map(item=>'- '+item.href).join('\n'));
        else setStatus('No release-note categories were supported by the available evidence.');
      } else setStatus(textStates[result.state]??'No draft could be generated from this evidence.');
    }
    setWorking(false);
  }
  return <Panel title="Changelog" className="ecc-changelog">
    <p>Choose the last released commit and the final included commit on main.</p>
    <form id="intelligence-changelog-range" className="ecc-command-fields" onSubmit={select}>
      <label>From (exclusive)<input name="start" required pattern="[a-f0-9]{40}" maxLength={40}/></label>
      <label>Through (inclusive)<input name="end" required pattern="[a-f0-9]{40}" maxLength={40} defaultValue={mainRevision??''}/></label>
      <button className="primary-button" type="submit" disabled={busy||working}>{busy?'Checking range…':'Verify merged range'}</button>
    </form>
    {status&&<p role="status">{status}</p>}
    {range&&<>
      <p>{range.changes.length} landed {range.changes.length===1?'commit':'commits'} · <a href={range.href} target="_blank" rel="noreferrer">Open exact comparison</a></p>
      <label className="ecc-command-editor">Editable changelog<textarea rows={10} value={draft} onChange={event=>setDraft(event.target.value)}/></label>
      <div className="ecc-command-row">
        <button type="button" className="quiet-button" onClick={generate} disabled={working}>{working?'Generating…':'Group release notes'}</button>
        <button type="button" className="quiet-button" disabled={!draft} onClick={()=>navigator.clipboard.writeText(draft).then(()=>setStatus('Changelog copied.'),()=>setStatus('Copy failed. Select the draft text to copy it.'))}>Copy changelog</button>
      </div>
    </>}
  </Panel>;
}

const terminology={
  verifying:['Independent verification','The selected implementation candidate is awaiting or undergoing a verification decision. Use the Verifier receipt for its scope and outcome.'],
  'repair-required':['Repair required','The independent Verifier recorded findings that require a new qualified candidate. Inspect the original findings before choosing a repair.'],
  rejected:['Rejected verification','The submitted review or evidence failed an acceptance rule. The recorded receipt explains which rule applied.'],
  blocked:['Blocked','A recorded prerequisite or policy prevents progression. Inspect the Task or delivery record to identify the specific gate.'],
  stale:['Stale candidate','The recorded evidence applies to an earlier source identity. Current-head verification needs evidence for the current candidate.'],
  completed:['Verified and accepted','Verification records evidence about an exact candidate. Acceptance records an explicit owner decision and has its own governing conditions.'],
  merge_ready:['Merge ready','ECC has recorded qualifying delivery evidence for this candidate. GitHub protection and the delivery policy still govern integration.'],
  repairing:['Automatic recovery','ECC is tracking work toward a new eligible candidate or a scoped CI retry. A receipts-based follow-up establishes the outcome.'],
  failure:['Failed CI','The workflow recorded a failed conclusion. Inspect its exact jobs and attempts for the cause.'],
};
export function EngineeringTerm({value}) {
  const definition=terminology[value];
  if(!definition) return null;
  return <details className="ecc-engineering-term"><summary>Explain {value.replaceAll('_',' ')}</summary>
    <strong>{definition[0]}</strong><p>{definition[1]}</p></details>;
}

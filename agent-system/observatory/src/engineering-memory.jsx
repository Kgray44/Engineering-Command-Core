import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowUpRight,BookOpen} from 'lucide-react';

const path='/api/engineering-memory/v1';
const lessonKey=/^lesson_[0-9a-f]{32}$/;
const verificationKey=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const statuses={proposed:'Proposed',corroborated:'Corroborated',superseded:'Superseded',revoked:'Revoked',expired:'Expired',deleted:'Deleted'};
const safeVerifierLink=/^#verifier\/run\/[a-f0-9-]{36}(?:\?task=task_[a-f0-9-]{36})?$/;
const safeTaskLink=/^#tasks\/(?:[a-z0-9_-]|%3A){1,160}$/i;
const healthLabels={active:'Automatic ingestion is active',inactive:'No worker ingestion activity in the last day',
  backfill_pending:'Historical backfill is in progress',degraded:'Ingestion is retrying a failed source',
  unavailable:'Ingestion health is unavailable'};
const sourceLabels={reviews:'Historical Verifier reviews',verifier:'Final Verifier reports',tasks:'Task events',
  integration:'Delivery and CI events',delivery_outcomes:'Protected merge and landed CI evidence',notes_history:'Historical agent notes',notes:'New agent notes'};
const shortDate=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleDateString():null;
const asList=value=>Array.isArray(value)?value:typeof value==='string'&&value?[value]:[];
const titleOf=lesson=>asList(lesson.symptoms)[0]??lesson.signature??'Engineering lesson';
const dateInput=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString().slice(0,10):'';

async function request(headers,{params,body,signal}={}){
  const response=await fetch(path+(params?'?'+new URLSearchParams(params):''),{
    cache:'no-store',signal,headers:{...headers,...(body?{'content-type':'application/json'}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  const data=await response.json().catch(()=>null);
  if(response.ok&&data&&(Array.isArray(data.lessons)||data.lesson||data.recorded))return data;
  if(response.status===409)throw Error('The lesson, replacement or evidence changed. Reload the record and review it before retrying.');
  if(response.status===400)throw Error('Check the evidence identity and applicability fields.');
  if(response.status===404&&params?.id)throw Error('This lesson is unavailable in your application.');
  throw Error('Engineering Memory is unavailable for this application.');
}

function LessonStatus({lesson}) {
  return <span className={'ecc-lesson-state ecc-lesson-'+lesson.status}>{statuses[lesson.status]??'Status unavailable'}</span>;
}
function Confidence({lesson}) {
  if(lesson.confidence==='conflicting_observation')return <span>Later evidence conflicts with the prior resolution.</span>;
  if(lesson.confidence==='resolution_observed')return <span>An independent repair outcome was recorded. Review the cause and environment before reusing it.</span>;
  if(lesson.status==='deleted')return <span>Lesson content was removed.</span>;
  if(lesson.confidence==='reported')return <span>Source-linked observation awaiting independent corroboration.</span>;
  return <span>Proposed interpretation awaiting corroboration.</span>;
}
function Conditions({lesson}) {
  const conditions=lesson.applicability??{};
  const fields=Object.entries(conditions).filter(([key])=>key!=='dependencies');
  const dependencies=Object.entries(conditions.dependencies??{});
  const exclusions=asList(lesson.contraindications);
  return <><h3>Applicability</h3>
    <p>{lesson.applicability_note??'Compare the recorded conditions with the current environment.'}</p>
    {(fields.length>0||dependencies.length>0)&&<dl className="ecc-memory-properties">
      {fields.concat(dependencies).map(([key,value])=><div key={key}><dt>{key.replaceAll('_',' ')}</dt><dd>{value}</dd></div>)}
    </dl>}
    {exclusions.length>0&&<><h4>When this may fail</h4><ul>{exclusions.map((item,index)=><li key={index}>{item.name??item.key} = {item.value}</li>)}</ul></>}
    <p>{lesson.expires_at?'Expires '+shortDate(lesson.expires_at):'No expiry set.'}</p></>;
}
function EvidenceList({items}) {
  return items?.length?<ul className="ecc-memory-evidence">{items.map(item=>{
    const passing=['verification','success'].includes(item.kind);
    const label=passing?'Passing Verifier result':'Failure evidence';
    return <li key={item.id+':'+item.kind}>
    <span>{item.kind==='failure'||passing?label:item.kind}</span>
    {safeVerifierLink.test(item.href??'')?<a href={item.href}>{passing?'Open passing Verifier receipt':'Open failed Verifier receipt'} <ArrowUpRight size={13}/></a>:
      safeTaskLink.test(item.href??'')?<a href={item.href}>Open source Task <ArrowUpRight size={13}/></a>:
      verificationKey.test(item.id??'')?<a href={'#verifier/run/'+item.id}>Open Verifier receipt <ArrowUpRight size={13}/></a>:<span>Source link unavailable</span>}
    <small>{item.revision?.slice(0,12)} {shortDate(item.observed_at)}</small>
  </li>;})}</ul>:<p>Evidence is unavailable.</p>;
}
function pairs(text) {
  return text.split('\n').map(line=>line.trim()).filter(Boolean).map(line=>{
    const boundary=line.indexOf('=');
    if(boundary<1||!line.slice(boundary+1).trim())throw Error('Enter one name=value condition per line.');
    return [line.slice(0,boundary).trim(),line.slice(boundary+1).trim()];
  });
}
function ReviewForm({lesson,submit,busy}) {
  const [error,setError]=useState('');
  function apply(event) {
    event.preventDefault();
    setError('');
    const data=Object.fromEntries(new FormData(event.currentTarget));
    const applicability=Object.fromEntries(['component','runtime','task_type'].filter(key=>data[key].trim()).map(key=>[key,data[key].trim()]));
    try {
      applicability.dependencies=Object.fromEntries(pairs(data.dependencies));
      const contraindications=pairs(data.exclusions).map(([field,value])=>field.startsWith('dependency.')?
        {key:'dependency',name:field.slice(11),value}:{key:field,value});
      submit({op:'review_lesson',applicability,contraindications,expires_at:data.expiry?data.expiry+'T23:59:59Z':null,
        ...(data.success.trim()?{success_review_id:data.success.trim()}:{})});
    } catch(error) {setError(error.message);}
  }
  const conditions=lesson.applicability??{};
  return <form key={lesson.version} className="ecc-memory-form" onSubmit={apply}>
    <div className="ecc-command-fields">
      <label>Component<input name="component" maxLength={120} defaultValue={conditions.component??''}/></label>
      <label>Runtime<input name="runtime" maxLength={120} defaultValue={conditions.runtime??''}/></label>
      <label>Task type<input name="task_type" maxLength={120} defaultValue={conditions.task_type??''}/></label>
      <label>Expiry date (UTC)<input type="date" name="expiry" defaultValue={dateInput(lesson.expires_at)}/></label>
    </div>
    <label>Dependencies, one name=version per line<textarea name="dependencies" rows={2} maxLength={1600}
      defaultValue={Object.entries(conditions.dependencies??{}).map(([key,value])=>key+'='+value).join('\n')}/></label>
    <label>Exclusions, one field=value per line<textarea name="exclusions" rows={2} maxLength={1600}
      defaultValue={asList(lesson.contraindications).map(item=>(item.name?'dependency.'+item.name:item.key)+'='+item.value).join('\n')}/></label>
    {lesson.status==='proposed'&&<label>Successful Verifier review ID (optional)<input name="success" pattern="[a-f0-9-]{36}" maxLength={36}/></label>}
    {lesson.status!=='proposed'&&<input type="hidden" name="success" value=""/>}
    <button type="submit" className="quiet-button" disabled={busy}>Save lesson review</button>
    {error&&<p role="alert">{error}</p>}
  </form>;
}
function LessonDetails({lesson,related,submit,busy,status}) {
  const [confirmation,setConfirmation]=useState(null);
  const reviewable=['proposed','corroborated'].includes(lesson.status);
  const retained=lesson.status!=='deleted';
  return <>
    <div className="ecc-memory-detail-heading"><LessonStatus lesson={lesson}/><span>Created {shortDate(lesson.created_at)??'date unavailable'}</span>
      {lesson.last_validated_at&&<span>Validated {shortDate(lesson.last_validated_at)}</span>}</div>
    <p className="low"><Confidence lesson={lesson}/></p>
    {retained&&<>
      <h3>Original symptoms</h3>
      {asList(lesson.symptoms).length?<ul>{asList(lesson.symptoms).map((item,index)=><li key={index}>{item}</li>)}</ul>:<p>Symptoms unavailable.</p>}
      {lesson.description&&<p>{lesson.description}</p>}
      <h3>Cause</h3><p>{asList(lesson.cause).join(' ')||'Cause has not been established.'}</p>
      <h3>Recorded resolution</h3><p>{asList(lesson.resolution).join(' ')||'The specific correction is unavailable.'}</p>
      {lesson.suggested_resolution&&<><h3>Original Verifier suggestion</h3><p>{lesson.suggested_resolution}</p></>}
      <Conditions lesson={lesson}/>
      <h3>Supporting evidence</h3><EvidenceList items={lesson.evidence}/>
      {lesson.contradictions?.length>0&&<><h3>Conflicting evidence</h3><EvidenceList items={lesson.contradictions}/></>}
      {lesson.supersedes&&lessonKey.test(lesson.supersedes)&&<p><a href={'#memory/'+lesson.supersedes}>Open original lesson</a></p>}
      {lesson.superseded_by&&lessonKey.test(lesson.superseded_by)&&<p><a href={'#memory/'+lesson.superseded_by}>Open replacement lesson</a></p>}
      {related.length>0&&<><h3>Related lessons</h3><ul>{related.map(item=><li key={item.id}><a href={'#memory/'+item.id}>{titleOf(item)}</a> <LessonStatus lesson={item}/></li>)}</ul></>}
      <details className="ecc-command-sources"><summary>Give feedback</summary>
        <form className="ecc-command-fields" onSubmit={event=>{
          event.preventDefault();
          submit({op:'feedback',operation_id:crypto.randomUUID(),...Object.fromEntries(new FormData(event.currentTarget))});
        }}>
          <label>Rating<select name="rating"><option value="helpful">Helpful</option><option value="not_helpful">Needs correction</option><option value="inapplicable">Inapplicable</option></select></label>
          <label>Note (optional)<input name="note" maxLength={240}/></label>
          <button type="submit" className="quiet-button" disabled={busy}>Send feedback</button>
        </form>
      </details>
      {reviewable&&<>
        <details className="ecc-command-sources"><summary>Propose a correction</summary>
          <form className="ecc-memory-form" onSubmit={event=>{
            event.preventDefault();
            const fields=Object.fromEntries(new FormData(event.currentTarget));
            submit({op:'correct_lesson',operation_id:crypto.randomUUID(),resolution:fields.resolution.trim(),
              ...(fields.cause.trim()?{cause:fields.cause.trim()}:{})});
          }}>
            <p>A correction starts as a separate proposal for review.</p>
            <label>Corrected resolution<textarea name="resolution" aria-label="Corrected resolution" rows={3} required maxLength={1200} defaultValue={lesson.resolution??''}/></label>
            <label>Suspected cause (optional)<textarea name="cause" aria-label="Suspected cause (optional)" rows={2} maxLength={500} defaultValue={lesson.cause??''}/></label>
            <button type="submit" className="quiet-button" disabled={busy}>Propose correction</button>
          </form>
        </details>
        <details id="intelligence-memory-review" className="ecc-command-sources"><summary>Review applicability and retention</summary><ReviewForm lesson={lesson} submit={submit} busy={busy}/></details>
        <details className="ecc-command-sources"><summary>Supersede this lesson</summary>
          <form className="ecc-command-fields" onSubmit={event=>{
            event.preventDefault();
            submit({op:'review_lesson',replacement_id:new FormData(event.currentTarget).get('replacement')});
          }}>
            <label>Replacement lesson ID<input name="replacement" pattern="lesson_[a-f0-9]{32}" required/></label>
            <button type="submit" className="quiet-button" disabled={busy}>Supersede lesson</button>
          </form>
        </details>
      </>}
      <div className="ecc-command-row ecc-command-wrap">
        {lesson.status!=='revoked'&&<button className="quiet-button" type="button" disabled={busy} onClick={()=>setConfirmation('revoke_lesson')}>Revoke lesson</button>}
        <button className="quiet-button" type="button" disabled={busy} onClick={()=>setConfirmation('delete_lesson')}>Delete lesson content</button>
      </div>
      {confirmation&&<section className="notice ecc-memory-confirm" aria-label="Confirm Memory change">
        <p>{confirmation==='delete_lesson'?'Delete the lesson content and retain its audit identity?':'Revoke this lesson so it cannot be reused?'}</p>
        <button type="button" className="primary-button" disabled={busy} onClick={async()=>{if(await submit({op:confirmation}))setConfirmation(null);}}>Confirm</button>
        <button type="button" className="quiet-button" onClick={()=>setConfirmation(null)}>Cancel</button>
      </section>}
    </>}
    {status&&<p role="status">{status}</p>}
  </>;
}
function MemoryHealth({health}) {
  if(!health)return null;
  return <details className="ecc-command-sources" open={health.state!=='active'}>
    <summary>{healthLabels[health.state]??healthLabels.unavailable}</summary>
    {health.lessons&&<p>{health.notes} captured notes · {health.lessons.proposed??0} proposed · {health.lessons.corroborated??0} corroborated · {health.context.count} contexts supplied</p>}
    {health.sources&&<ul>{health.sources.map(source=><li key={source.source}>
      {sourceLabels[source.source]} · {source.failures?'Retry scheduled':source.pending?'Pending':'Caught up'}
      {source.last_attempt_at&&' · Last attempt '+new Date(source.last_attempt_at).toLocaleString()}
      {source.last_success_at&&' · Last success '+new Date(source.last_success_at).toLocaleString()}
      {source.retry_at&&' · Retry after '+new Date(source.retry_at).toLocaleString()}
    </li>)}</ul>}
  </details>;
}
export function EngineeringMemory({headers,lessonId,Panel,demo}) {
  const [search,setSearch]=useState({q:'',status:''});
  const [filter,setFilter]=useState({component:'',project:''});
  const [state,setState]=useState(null);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [related,setRelated]=useState([]);
  const mutation=useRef(null);
  const key=JSON.stringify([lessonId,search,refresh]);
  const data=state?.key===key?state.data:null;
  const error=state?.key===key?state.error:null;
  useEffect(()=>{
    if(demo)return;
    const controller=new AbortController();
    const params=lessonId?{id:lessonId}:{q:search.q,...(search.status?{status:search.status}:{}),limit:'40'};
    request(headers,{params,signal:controller.signal}).then(result=>{
      if(!controller.signal.aborted)setState({key,data:result});
    }).catch(error=>{
      if(!controller.signal.aborted)setState({key,error:error.message});
    });
    return ()=>controller.abort();
  },[key,headers,demo]);
  const current=data?.lesson;
  useEffect(()=>{
    if(!current?.signature||demo)return;
    const controller=new AbortController();
    request(headers,{params:{q:current.signature.slice(0,240),limit:'6'},signal:controller.signal}).then(result=>{
      if(!controller.signal.aborted)setRelated(result.lessons.filter(item=>item.id!==current.id));
    }).catch(()=>{});
    return ()=>{controller.abort();setRelated([]);};
  },[current?.id,current?.signature,headers,demo]);
  useEffect(()=>()=>mutation.current?.abort(),[lessonId,demo]);
  async function submit(body){
    if(busy||demo)return false;
    const controller=new AbortController();
    mutation.current=controller;
    setStatus('');setBusy(true);
    try {
      const result=await request(headers,{body:{...body,...(current?{id:current.id,expected_version:current.version}:{})},signal:controller.signal});
      if(controller.signal.aborted)return false;
      if(['propose_lesson','correct_lesson'].includes(body.op)&&lessonKey.test(result.lesson?.id??''))window.location.hash='#memory/'+result.lesson.id;
      else if(result.lesson)setState({key,data:result});
      setStatus(body.op==='feedback'?'Feedback recorded.':'Lesson updated.');
      return true;
    } catch(error) {
      if(!controller.signal.aborted)setStatus(error.message);
      return false;
    } finally {setBusy(false);}
  }
  if(demo)return <p className="notice">Switch to Live mode to open Engineering Memory.</p>;
  const matching=data?.lessons?.filter(lesson=>(!filter.component||(lesson.component??lesson.applicability?.component??'').toLowerCase().includes(filter.component.toLowerCase()))&&
    (!filter.project||lesson.project_id===filter.project));
  return <div className="ecc-memory-workspace" id={current?'intelligence-memory-detail':undefined}>
    {lessonId&&<a className="back" href="#memory"><ArrowLeft size={15}/> All lessons</a>}
    <Panel title={current?titleOf(current):lessonId?'Engineering lesson':'Engineering lessons'} right={<BookOpen size={20} aria-hidden="true"/>}>
      {error&&<p role="status">{error} <button type="button" className="quiet-button" onClick={()=>setRefresh(refresh+1)}>Retry</button></p>}
      {!data&&!error&&<p role="status">Reading Engineering Memory…</p>}
      {current&&<LessonDetails key={current.id} lesson={current} related={related} submit={submit} busy={busy} status={status}/>}
      {!lessonId&&<>
        <form className="ecc-command-fields" onSubmit={event=>{
          event.preventDefault();
          const next=Object.fromEntries(new FormData(event.currentTarget));
          setSearch({q:next.q.trim(),status:next.status});
          setFilter({component:next.component.trim(),project:next.project.trim()});
          setRefresh(refresh+1);
        }}>
          <label>Search lessons<input id="intelligence-memory-search" name="q" maxLength={240} defaultValue={search.q} placeholder="Symptom or failure type"/></label>
          <label>Status<select name="status" defaultValue={search.status}><option value="">All statuses</option>{Object.entries(statuses).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
          <label>Component<input name="component" maxLength={120} defaultValue={filter.component}/></label>
          <label>Project ID<input name="project" maxLength={36} defaultValue={filter.project}/></label>
          <button type="submit" className="quiet-button">Search</button>
        </form>
        <MemoryHealth health={data?.health}/>
        {matching&&<><p className="low">Current application · {matching.length} shown{data.coverage?.truncated?' · bounded result set':''}</p>
          {matching.length?<ul className="ecc-memory-lessons">{matching.map(item=><li key={item.id}>
            <a href={'#memory/'+item.id}><strong>{titleOf(item)}</strong><LessonStatus lesson={item}/></a>
            <small>{item.component??item.applicability?.component??item.repository} · {shortDate(item.created_at)??'date unavailable'}</small>
            <small><Confidence lesson={item}/></small>
          </li>)}</ul>:<p>{search.q||search.status||filter.component||filter.project?'No lessons match this search.':
            data.health?.state==='active'?'No eligible lessons have been recorded.':'No lessons are available yet.'}</p>}</>}
        <details id="intelligence-memory-propose" className="ecc-command-sources"><summary>Propose a lesson from Verifier evidence</summary>
          <form className="ecc-command-fields" onSubmit={event=>{
            event.preventDefault();
            const fields=Object.fromEntries(new FormData(event.currentTarget));
            submit({op:'propose_lesson',failure_review_id:fields.failure,...(fields.success?{success_review_id:fields.success}:{})});
          }}>
            <label>Failed review ID<input name="failure" pattern="[a-f0-9-]{36}" maxLength={36} required/></label>
            <label>Successful review ID (optional)<input name="success" pattern="[a-f0-9-]{36}" maxLength={36}/></label>
            <button type="submit" className="quiet-button" disabled={busy}>Propose lesson</button>
          </form>
        </details>
        {status&&<p role="status">{status}</p>}
      </>}
    </Panel>
  </div>;
}

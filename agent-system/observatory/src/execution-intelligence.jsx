import React, { useEffect, useRef, useState } from 'react';
import { OperationsSearch } from './operations-controls.jsx';

const endpoint='/api/execution-intelligence/v1';
const labels={
  DISABLED:'AI analysis is disabled.',NOT_CONFIGURED:'AI analysis is not configured.',
  BUDGET_EXHAUSTED:'The configured AI budget is exhausted.',RATE_LIMITED:'AI analysis is temporarily rate limited.',
  SOURCE_UNAVAILABLE:'The available evidence could not support AI analysis.',
  STALE:'The source changed. Refresh the record before analyzing it again.',
  INVALID_OUTPUT:'The generated analysis did not pass evidence validation.',
  NOT_ELIGIBLE:'AI analysis is unavailable for this selection.',
  DATA_RESTRICTED:'The data policy does not allow AI analysis for this selection.',
  UNAVAILABLE:'AI analysis is temporarily unavailable.',FAILED:'AI analysis did not complete.',
  TIMEOUT:'The analysis timed out.',REFUSED:'The provider declined to analyze the evidence.',
};

async function readExecution({headers,body,taskId,signal}) {
  const options={cache:'no-store',headers,signal};
  if (body) {
    options.method='POST';
    options.headers={...headers,'content-type':'application/json'};
    options.body=JSON.stringify(body);
  }
  const url=body ? endpoint : endpoint+'?task_id='+encodeURIComponent(taskId);
  const response=await fetch(url,options);
  const result=await response.json();
  if (!response.ok && !result.state) throw Error('Execution intelligence is unavailable.');
  return result;
}

function useExecutionRequest(headers) {
  const [result,setResult]=useState(null);
  const [pending,setPending]=useState(null);
  const [failure,setFailure]=useState('');
  const active=useRef(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function run(action, input) {
    active.current?.abort();
    const controller=new AbortController();
    active.current=controller;
    setPending(action);
    setFailure('');
    try {
      const data=await readExecution({headers,...input,signal:controller.signal});
      if (!controller.signal.aborted) setResult(data);
    } catch {
      if (!controller.signal.aborted) {
        setResult(null);
        setFailure('Execution intelligence is unavailable. The original evidence is still available on this screen.');
      }
    } finally {
      if (!controller.signal.aborted) setPending(null);
    }
  }
  return {result,pending,failure,run};
}

const name=value=>String(value ?? 'unknown').replaceAll('_',' ');
const date=value=>value ? new Date(value).toLocaleString() : 'Unavailable';

function EvidenceLinks({refs=[],evidence=[]}) {
  const known=new Map(evidence.map(item=>[item.id,item]));
  return refs.flatMap(id=>{
    const source=known.get(id);
    return source ? [<a className="execution-source" key={id} href={source.href}>{source.label}</a>] : [];
  });
}

function Advice({inference,evidence=[]}) {
  const value=inference?.value;
  if (inference?.state==='NOT_REQUESTED' || !inference) return null;
  if (!value) return <p className="low" role="status">{labels[inference.state] ?? 'AI analysis is unavailable.'}</p>;
  return <div className="execution-advice" aria-label="AI-assisted advice">
    <h4>{inference.synthetic?'Fixture analysis':'AI-assisted advice'}</h4>
    <p>{value.summary}</p>
    {value.classification!=='unknown' && <p>Possible classification · {name(value.classification)}</p>}
    {value.observations.length>0&&<><h4>Evidence interpretation</h4><ul>{value.observations.map((item,index)=><li key={index}>{item.text}
      <EvidenceLinks refs={item.refs} evidence={evidence}/></li>)}</ul></>}
    {value.hypotheses.length>0&&<><h4>Hypotheses</h4><ul>{value.hypotheses.map((item,index)=><li key={index}>{item.text}
      <EvidenceLinks refs={item.refs} evidence={evidence}/></li>)}</ul></>}
    {value.next_checks.length>0&&<><h4>Suggested checks</h4><ul>{value.next_checks.map((item,index)=><li key={index}>{item}</li>)}</ul></>}
    {value.limitations.length>0&&<><h4>Limitations</h4><ul>{value.limitations.map((item,index)=><li key={index}>{item}</li>)}</ul></>}
    {inference.cached&&<p className="low">Reused analysis for the same evidence.</p>}
  </div>;
}

function HistoricalLessons({lessons=[]}) {
  if (!lessons.length) return null;
  return <details className="github-job"><summary>Relevant Engineering Memory lessons</summary><ul>{lessons.map(lesson=><li key={lesson.id}>
    <p>{lesson.resolution ?? lesson.signature}</p><p className="low">{lesson.applicability_note}</p>
    {lesson.evidence.slice(0,3).map(item=><a className="execution-source" key={item.id} href={item.href}>Open historical evidence</a>)}
  </li>)}</ul></details>;
}

function CIExcerpts({ excerpts, expanded }) {
  const [query, setQuery] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const search = query.trim();
  const visible = excerpts.filter(excerpt => !search || [
    excerpt.text, excerpt.job_id, excerpt.step_number, excerpt.line,
  ].join(' ').toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = search ? new RegExp('(' + escaped + ')', 'giu') : null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(visible.map(excerpt =>
        'Job ' + excerpt.job_id + ', step ' + excerpt.step_number + ', ' + name(excerpt.coordinate) + ' ' + excerpt.line +
        '\n' + excerpt.text).join('\n\n'));
      setCopyMessage('Visible excerpts copied.');
    } catch {
      setCopyMessage('Select the excerpt text to copy it.');
    }
  }
  return <details className="github-job ops-log-window" open={expanded}>
    <summary>Matched log excerpts <small>{excerpts.length} observed</small></summary>
    <div className="github-job-content">
      <div className="form ops-heading-actions">
        <OperationsSearch label="Filter sanitized excerpts" value={query} onChange={setQuery} placeholder="Text, job, step or line"/>
        {typeof navigator.clipboard?.writeText === 'function' && <button type="button" className="quiet-button"
          disabled={!visible.length} onClick={copy}>Copy visible excerpts</button>}
      </div>
      <p className="low" role="status">{visible.length} of {excerpts.length} excerpts{copyMessage && ' · ' + copyMessage}</p>
      {visible.length > 0 ? <ul>{visible.map(excerpt => <li key={excerpt.id}>
        <span>Job {excerpt.job_id}, step {excerpt.step_number}, {name(excerpt.coordinate)} {excerpt.line}</span>
        <a className="execution-source" href={excerpt.job_href}>Open job log</a>
        <code className="execution-log-text">{pattern ? excerpt.text.split(pattern).map((part, index) =>
          index % 2 ? <mark key={index}>{part}</mark> : part) : excerpt.text}</code>
      </li>)}</ul> : <p className="low">No excerpts match this filter.</p>}
    </div>
  </details>;
}

function CIResult({result}) {
  if (result.state!=='READY' && !result.source) return <p role="status">{labels[result.state] ?? 'The selected run evidence is unavailable.'}</p>;
  const source=result.source;
  return <div className="execution-results" aria-label="CI analysis results" aria-live="polite">
    {result.state!=='READY'&&<p role="status">{labels[result.state] ?? 'Some run evidence is unavailable.'}</p>}
    {source&&<p><a href={source.href}>GitHub run {source.run_id}, attempt {source.attempt}</a>
      {' · '}Workflow {source.workflow_id} · Last updated {date(source.observed_at)}</p>}
    {source&&<dl className="execution-provenance">
      <dt>Run head</dt><dd><code>{source.run_head}</code></dd>
      <dt>Associated ECC candidate</dt><dd>{source.candidate_revision ? <code>{source.candidate_revision}</code> : 'Unavailable'}</dd>
      <dt>Checkout observed in step log</dt><dd>{source.checked_out_revision ? <code>{source.checked_out_revision}</code> : 'Unavailable'}</dd>
    </dl>}
    {!!result.groups?.length&&<><h4>Observed failure groups</h4><ul>{result.groups.map(group=><li key={group.signature}>
      <strong>{group.failures[0]?.symptom ?? group.failures[0]?.name ?? 'Failed job'}</strong>
      <p>{group.classification==='unknown'?'Classification uncertain':'Possible classification · '+name(group.classification)}</p>
      <ul>{group.failures.map(item=><li key={item.ref}>{item.name || 'Job '+item.job_id} · {name(item.conclusion)}
        <EvidenceLinks refs={[item.ref]} evidence={result.evidence}/></li>)}</ul>
      {!!group.potential_cascades.length&&<p className="low">Potential cascade · {group.potential_cascades.map(step=>step.name || 'Step '+step.step).join(', ')}</p>}
    </li>)}</ul></>}
    {result.next_diagnostic&&<p>{result.next_diagnostic}</p>}
    {result.explanation&&<p>{result.explanation}</p>}
    {!!result.excerpts?.length && <CIExcerpts excerpts={result.excerpts} expanded={Boolean(result.explanation)}/> }
    {!!result.missing_evidence?.length&&<p className="low">Coverage gaps · {result.missing_evidence.join(' · ')}</p>}
    {result.log_scope&&<p className="low">{result.log_scope.observed} of {result.log_scope.selected} selected step logs observed. Samples can contain only the end of a step.</p>}
    <Advice inference={result.inference} evidence={[...(result.evidence??[]),...(result.lessons??[]).flatMap(lesson=>lesson.evidence.map(item=>({...item,label:'Historical Verifier evidence'})))]}/>
    <HistoricalLessons lessons={result.lessons}/>
  </div>;
}

export function CIExecutionIntelligence({run,headers,canDiagnose=true}) {
  const {result,pending,failure,run:send}=useExecutionRequest(headers);
  const [question,setQuestion]=useState('');
  if (!run.workflow_id || !run.head?.sha) return null;
  const subject={run_id:run.id,attempt:run.attempt,workflow_id:run.workflow_id,revision:run.head.sha};
  return <section id="ci-execution-intelligence" aria-label="CI execution intelligence" className="execution-intelligence">
    <h3 tabIndex={-1}>{canDiagnose?'Analyze this run':'Investigate run logs'}</h3>
    {canDiagnose&&<div className="execution-actions">
      <button type="button" className="quiet-button" disabled={Boolean(pending)}
        onClick={()=>send('diagnosis',{body:{op:'diagnose_ci',...subject}})}>Analyze failure</button>
    </div>}
    <form className="form execution-log-search" onSubmit={event=>{
      event.preventDefault();
      if (!pending && question.trim()) send('search',{body:{op:'search_logs',...subject,question:question.trim()}});
    }}>
      <label>Question about the run logs<input type="text" value={question} onChange={event=>setQuestion(event.target.value)}
        maxLength={240} required placeholder="Where did the database initialization fail?"/></label>
      <button className="quiet-button" disabled={Boolean(pending)||!question.trim()}>Search logs</button>
    </form>
    {pending&&<p role="status">{pending==='search'?'Reading relevant step logs…':'Reading exact run evidence…'}</p>}
    {failure&&<p role="alert">{failure}</p>}
    {result&&<CIResult result={result}/>}
  </section>;
}

const stallLabels={
  awaiting_ci:'Awaiting GitHub CI',awaiting_dependency:'Awaiting a dependency',worker_offline:'Worker pulse is stale',
  missing_telemetry:'Worker telemetry unavailable',resource_contention:'Worker resource limit reported',
  potentially_stalled:'Potentially stalled',repeated_unsuccessful_execution:'Repeated unsuccessful execution',
  unknown:'No stall established',
};

function TaskExecutionResult({result}) {
  if (result.state!=='READY') return <p role="status">{labels[result.state] ?? 'Task execution evidence is unavailable.'}</p>;
  const {progress,conflicts,repair,context,repair_loops:loops,lessons,evidence,inference}=result;
  const treatments=new Map((inference?.value?.treatments ?? []).map(item=>[item.finding_id,item]));
  return <div className="execution-results" aria-label="Task analysis results" aria-live="polite">
    <p><strong>{name(progress.state)}</strong> · Evidence read {date(progress.observed_at)}</p>
    {progress.current_attempt&&<p><a href={'#tasks/'+result.task_scope.id+'?attempt='+progress.current_attempt.id}>Open current attempt</a>
      {' · '}{name(progress.current_attempt.state)}</p>}
    <p>{progress.independent_verification
      ? <><EvidenceLinks refs={[progress.independent_verification.ref]} evidence={evidence}/> · Passed at {date(progress.independent_verification.at)}</>
      : progress.current_attempt?.candidate_revision ? 'No independent pass is recorded for the current candidate.' :
        'No candidate has been submitted for independent verification.'}</p>
    <h3>Worker interpretation</h3>
    <p>{stallLabels[progress.stall.state]}{progress.worker?.seen_at?' · Last pulse '+date(progress.worker.seen_at):''}</p>
    <p>{progress.next}</p>
    {!!progress.blockers.length&&<><h3>Recorded blockers</h3><ul>{progress.blockers.map((item,index)=><li key={index}>{item}</li>)}</ul></>}
    {!!progress.milestones.length&&<details className="github-job"><summary>Observed execution milestones</summary><ul>
      {progress.milestones.map(item=><li key={item.ref}>{name(item.kind)} · {date(item.at)}{item.reported?' · Worker reported':''}
        <EvidenceLinks refs={[item.ref]} evidence={evidence}/></li>)}</ul></details>}
    <details className="github-job"><summary>Concurrent Task conflicts</summary>
      {conflicts.length ? <ul>{conflicts.map(item=><li key={item.task_id}>
        <strong>{item.status==='confirmed'?'Confirmed scope overlap':'Possible overlap'}</strong> · <a href={item.ref.href}>Open related Task</a>
        <p>{item.reason} {item.next}</p>
        {!!item.paths.length&&<p>{item.paths.join(', ')}</p>}
      </li>)}</ul> : <p>No overlap was found in the current active Task sample.</p>}
      {result.conflicts_truncated&&<p className="low">Some active Tasks are outside the sample.</p>}
    </details>
    {repair&&<details className="github-job" open><summary>Candidate repair context</summary>
      <p>{repair.objective} {repair.constraints.verification}</p>
      <p>Candidate <code>{repair.source.candidate_revision}</code> · <a href={'#verifier/run/'+repair.source.review_id}>Original findings</a></p>
      <ul>{repair.findings.map(item=><li key={item.id}><strong>{item.id} · {item.status}</strong><p>{item.finding}</p>
        {item.treatment&&<p>Verifier’s proposed repair · {item.treatment}</p>}
        {treatments.has(item.id)&&<p>AI-assisted treatment · {treatments.get(item.id).text}
          <EvidenceLinks refs={treatments.get(item.id).refs} evidence={evidence}/></p>}
        {!item.treatment && item.status!=='passed'&&<p>Unresolved in the original findings.</p>}
      </li>)}</ul>
    </details>}
    {!!loops.length&&<details className="github-job"><summary>Repeated repair failures</summary><ul>
      {loops.map(item=><li key={item.signature}><p>{item.signature}</p>
        <p>{item.attempt_ids.length} attempts · {item.distinct_observed_trees} distinct recorded trees</p>
        <p>{item.repeated_approach?'A repeated approach or unchanged tree is recorded.':'Prior approach equivalence is uncertain.'} {item.next}</p>
        <EvidenceLinks refs={item.evidence.map(ref=>ref.id)} evidence={evidence}/></li>)}</ul></details>}
    <details className="github-job"><summary>Prepared context</summary>
      <p>Original {context.measurement.original_bytes.toLocaleString()} bytes · Prepared {context.measurement.prepared_bytes.toLocaleString()} bytes</p>
      <p>{context.measurement.observed_worker_tokens===null?'Observed worker input is unavailable for the current attempt.':
        'Observed worker input for the current attempt · '+context.measurement.observed_worker_tokens.toLocaleString()+' tokens.'}</p>
      {!!context.notes.length&&<ul>{context.notes.map((item,index)=><li key={item.ref+':'+index}>{item.text}
        <EvidenceLinks refs={[item.ref]} evidence={evidence}/></li>)}</ul>}
    </details>
    <HistoricalLessons lessons={lessons}/>
    <Advice inference={inference} evidence={evidence}/>
  </div>;
}

const taskActions=[
  ['progress','Summarize progress'],['stall','Interpret worker state'],['conflicts','Analyze possible conflicts'],
  ['context','Summarize context'],['repair_loop','Analyze repeated failures'],['repair','Analyze repair findings'],['memory','Assess historical lessons'],
];
function ExecutionLogResult({result}) {
  if (result.state!=='READY') return <p role="status">{labels[result.state] ?? 'Task trace search is unavailable.'}</p>;
  return <div className="execution-results" aria-label="Task trace search results" aria-live="polite">
    <p>{result.explanation}</p>
    {!!result.excerpts.length&&<ul>{result.excerpts.map(item=><li key={item.id}>
      <a href={item.href}>Open matching record · {date(item.at)}</a>
      <p>{item.text}</p>
    </li>)}</ul>}
    <p className="low">{result.missing_evidence.join(' · ')}</p>
    <Advice inference={result.inference} evidence={result.evidence}/>
  </div>;
}

export function TaskExecutionIntelligence({taskId,headers}) {
  const {result,pending,failure,run:send}=useExecutionRequest(headers);
  const logs=useExecutionRequest(headers);
  const [question,setQuestion]=useState('');
  return <div className="execution-intelligence" aria-label="Task execution intelligence">
    <div className="execution-actions">
      <button type="button" className="quiet-button" disabled={Boolean(pending)}
        onClick={()=>send('evidence',{taskId})}>{result?'Refresh execution evidence':'Read execution evidence'}</button>
      {result?.state==='READY'&&taskActions.filter(([op])=>op==='repair'?result.repair:
        op==='repair_loop'?result.repair_loops.length:op==='context'?result.context.notes.length:op==='memory'?result.lessons.length:true).map(([op,label])=>
        <button type="button" className="quiet-button" key={op} disabled={Boolean(pending)}
          onClick={()=>send(op,{body:{op,task_id:taskId,...(op==='repair'?{review_id:result.repair.source.review_id}:{})}})}>{label}</button>)}
    </div>
    {pending&&<p role="status">Reading current execution evidence…</p>}
    {failure&&<p role="alert">{failure}</p>}
    {result&&<TaskExecutionResult result={result}/>}
    {result?.state==='READY'&&<form className="form execution-log-search" onSubmit={event=>{
      event.preventDefault();
      if (!logs.pending && question.trim()) logs.run('search',{body:{op:'search_execution_logs',task_id:taskId,question:question.trim()}});
    }}>
      <label>Question about Task execution logs<input type="text" value={question}
        onChange={event=>setQuestion(event.target.value)} maxLength={240} required placeholder="Did the worker report an error?"/></label>
      <button className="quiet-button" disabled={Boolean(logs.pending)||!question.trim()}>Search Task logs</button>
    </form>}
    {logs.pending&&<p role="status">Searching the scoped Task trace…</p>}
    {logs.failure&&<p role="alert">{logs.failure}</p>}
    {logs.result&&<ExecutionLogResult result={logs.result}/>}
  </div>;
}

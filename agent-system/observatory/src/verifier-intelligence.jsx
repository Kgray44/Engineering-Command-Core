import React, {useEffect,useMemo,useState} from 'react';
import {GitCompare, ListChecks, ShieldCheck} from 'lucide-react';
import {analysisSubject, readVerificationIntelligence} from './verifier-intelligence-client.mjs';
import {VerifierAdvisory} from './verifier-advisory.jsx';
import {VerifierVisualReview} from './verifier-visual-review.jsx';
import {groupFindings} from '../sites/verifier-intelligence-data.mjs';
import './verifier-intelligence.css';

const words = value => value ? String(value).replace(/[_-]+/g,' ') : 'Unavailable';
const revision = value => value ? <code>{value}</code> : 'Unavailable';
const amount = value => Number.isFinite(value) ? value.toLocaleString()+' ms' : 'unavailable';

function useEvidence({runId,taskId,compareTo,headers,binding}) {
  const [state,setState]=useState({loading:true,data:null,error:''});
  const [version,setVersion]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setState(current=>({...current,loading:true,error:''}));
    readVerificationIntelligence({runId,taskId,compareTo},headers,controller.signal)
      .then(data=>{if (!controller.signal.aborted) setState({loading:false,data,error:''});})
      .catch(()=>{if (!controller.signal.aborted) setState({loading:false,data:null,error:'Verification intelligence evidence is unavailable.'});});
    return ()=>controller.abort();
  },[runId,taskId,compareTo,headers,version,binding]);
  return {...state,refresh:()=>setVersion(current=>current+1)};
}

function Heading({icon:Icon,children}) {
  return <header className="vi-heading"><Icon size={18} aria-hidden="true"/><h3>{children}</h3></header>;
}

function Coverage({data,run}) {
  const {coverage:c,identity}=data;
  return <>
    <p className="vi-muted">{identity.current?'Current verification':'Historical verification'} · {words(identity.outcome??identity.state)} · {revision(identity.revision)}</p>
    <dl className="vi-metrics">
      {[['Passed',c.passed],['Failed',c.failed],['Blocked',c.blocked],['Not exercised',c.unexercised]].map(([label,ids])=>
        <div key={label}><dt>{label}</dt><dd>{ids.length}</dd></div>)}
    </dl>
    <p className="vi-muted">{c.declared} declared {c.declared===1?'objective':'objectives'} · {c.testsRecorded} recorded independent test {c.testsRecorded===1?'receipt':'receipts'}</p>
    {!!c.unavailable.length && <details className="vi-disclosure"><summary>Objectives without cited evidence ({c.unavailable.length})</summary>
      <ul className="vi-items">{c.unavailable.map(id=><li key={id}>{run.criteria.find(item=>item.id===id)?.description??id}</li>)}</ul>
    </details>}
  </>;
}

function FindingGroups({findings,advisory,renderFindings}) {
  const groups=useMemo(()=>groupFindings(findings,advisory?.value?.groups),[findings,advisory]);
  if (!groups.length) return null;
  return <div className="vi-group-list">
    <h4>Finding groups</h4>
    {groups.map((group,index)=><details className="vi-disclosure" key={index}>
      <summary>{group.label} · {group.findings.length} {group.findings.length===1?'finding':'findings'}</summary>
      {group.rationale&&<p className="vi-muted">AI-assisted advisory · {words(group.kind)} · {group.rationale} Uncertainty · {group.uncertainty}</p>}
      {renderFindings?.(group.findings)}
    </details>)}
  </div>;
}

function AttemptComparison({comparison,runHref}) {
  if (!comparison?.compatible) return <p role="status">{comparison?.reason??'Choose a related verification run.'}</p>;
  const changedCriteria=comparison.criteria.filter(row=>row.change!=='unchanged');
  const {before,after}=comparison;
  return <>
    <dl className="vi-facts vi-comparison">
      <div><dt>Earlier run</dt><dd><a href={runHref(before.id)}>{revision(before.revision)}</a><small>{words(before.outcome??before.state)}</small></dd></div>
      <div><dt>Selected run</dt><dd>{revision(after.revision)}<small>{words(after.outcome??after.state)}</small></dd></div>
    </dl>
    <p className="vi-muted">{comparison.sameCandidate?'Same candidate revision':'Different candidate revisions'} · {comparison.comparableObjectives} comparable objectives</p>
    {!comparison.comparableObjectives && <p className="notice">The runs have no matching objective definitions. Outcome differences cannot establish improvement or regression.</p>}
    <details className="vi-disclosure" open><summary>Finding changes ({comparison.findings.length})</summary>
      {!comparison.findings.length ? <p>No recorded findings in either run.</p> : <ul className="vi-items">
        {comparison.findings.map(item=><li key={item.id}>
          <strong>{item.id} · {words(item.change)}</strong>
          <small>Earlier · {item.before?words(item.before.status):'No finding recorded'} {item.before?.severity?'/ '+item.before.severity:''}</small>
          <small>Selected · {item.after?words(item.after.status):'No finding recorded'} {item.after?.severity?'/ '+item.after.severity:''}</small>
          {item.change==='potential-regression' && <small>Matching objective · {words(item.earlierObjective)} → {words(item.selectedObjective)}</small>}
          {item.change==='not-reproduced' && <small>No linked independent resolution is recorded.</small>}
        </li>)}
      </ul>}
    </details>
    <details className="vi-disclosure"><summary>Coverage changes ({changedCriteria.length})</summary>
      <ul className="vi-items">{changedCriteria.map(item=><li key={item.id}><strong>{item.id} · {words(item.change)}</strong>
        <small>{words(item.before)} → {words(item.after)}</small>
      </li>)}</ul>
      {!changedCriteria.length && <p>Objective definitions and recorded statuses match.</p>}
    </details>
    <details className="vi-disclosure"><summary>Test receipts and measurements ({comparison.tests.length})</summary>
      {comparison.tests.length ? <ul className="vi-items">{comparison.tests.map((item,index)=><li key={index}>
        <strong>{words(item.suite)}</strong>
        <small>Earlier · {words(item.before?.status??(item.before?.exit_code!=null?'exit '+item.before.exit_code:null))}, {amount(item.before?.duration_ms)}</small>
        <small>Selected · {words(item.after?.status??(item.after?.exit_code!=null?'exit '+item.after.exit_code:null))}, {amount(item.after?.duration_ms)}</small>
        {item.before?.counts && <small>Earlier tests · {item.before.counts.passed} passed / {item.before.counts.failed} failed / {item.before.counts.total} total</small>}
        {item.after?.counts && <small>Selected tests · {item.after.counts.passed} passed / {item.after.counts.failed} failed / {item.after.counts.total} total</small>}
        {!item.comparable && <small>Comparable receipts are unavailable.</small>}
      </li>)}</ul> : <p>No independently recorded test receipts.</p>}
    </details>
    <details className="vi-disclosure"><summary>Evidence changes</summary>
      <p className="vi-muted">A reference present in only one run could reflect capture or scope differences.</p>
      {[['Earlier only','previousOnly'],['Selected only','currentOnly']].map(([label,key])=>{
        const items=[...comparison.evidence[key],...comparison.criteria.flatMap(criterion=>criterion.evidence[key])];
        return <div key={key}><h4>{label} ({items.length})</h4>
          <ul className="vi-items">{items.map((item,i)=><li key={i}>
            <code>{item.path??item.reference??item.kind??item.type??'Recorded evidence'}</code>
            {(item.detail??item.summary) && <small>{item.detail??item.summary}</small>}
          </li>)}</ul>
        </div>;
      })}
    </details>
  </>;
}

function CompletionFacts({facts}) {
  const delivery=facts.delivery;
  return <>
    <dl className="vi-facts">
      <div><dt>Implementation candidate</dt><dd>{revision(facts.candidate.revision)}<small>{facts.candidate.recorded?words(facts.candidate.state):'No matching implementation receipt'}</small></dd></div>
      <div><dt>Local test evidence</dt><dd>{facts.independent.coverage.testsRecorded} recorded independent test receipts</dd></div>
      <div><dt>Independent Verifier</dt><dd>{words(facts.independent.outcome)}</dd></div>
      <div><dt>Repair history</dt><dd>{facts.repairHistory.length} recorded repair {facts.repairHistory.length===1?'receipt':'receipts'}</dd></div>
      <div><dt>Candidate publication</dt><dd>{delivery?.pr_number?'PR #'+delivery.pr_number:'No exact candidate PR recorded'}</dd></div>
      <div><dt>GitHub CI</dt><dd>{delivery?.candidateCI.length?delivery.candidateCI.map(item=>
        <small key={item.id+'/'+item.attempt}>{item.name??'Workflow'} · {words(item.conclusion??item.status)}</small>):'No exact candidate receipt'}
        {delivery?.landedCI&&<small>Landed CI · {words(delivery.landedCI.state)}</small>}</dd></div>
      <div><dt>Integration</dt><dd>{delivery?.merge?<><span>Merged to main</span><small>{revision(delivery.merge.revision)}</small></>:'No merge receipt recorded'}</dd></div>
      <div><dt>Deployment</dt><dd>{delivery?.deployment?'Deployment recorded':'No deployment recorded'}
        {!!facts.deploymentRefs.length&&<small>{facts.deploymentRefs.length} deployment references linked in the Task</small>}</dd></div>
      <div><dt>Owner acceptance</dt><dd>{words(facts.ownerAcceptance.state)}
        {facts.ownerAcceptance.at&&<small>{new Date(facts.ownerAcceptance.at).toLocaleString()}</small>}</dd></div>
    </dl>
    {!!facts.candidate.changedPaths.length && <details className="vi-disclosure"><summary>Recorded changed paths</summary>
      <ul className="vi-items">{facts.candidate.changedPaths.map(path=><li key={path}><code>{path}</code></li>)}</ul>
    </details>}
  </>;
}

export function TaskCompletionRecap({taskId,headers,runHref,binding}) {
  const query=useEvidence({taskId,headers,binding});
  const {data}=query;
  if (query.loading&&!data) return <p className="vi-muted" role="status">Loading completion evidence…</p>;
  if (!data?.completion) return <p className="vi-muted">{query.error||'An independent report is unavailable for a completion recap.'}</p>;
  return <section className="vi-panel vi-task" aria-label="Task completion recap">
    <Heading icon={ShieldCheck}>Completion recap</Heading>
    <p className="vi-muted">{data.completion.candidate.current?'Current candidate evidence':'Historical candidate evidence'} · <a href={runHref(data.identity.run)}>Open verification run</a></p>
    <CompletionFacts facts={data.completion}/>
    <VerifierAdvisory key={JSON.stringify(data.identity)} capability="INT-25" subject={analysisSubject(data.identity)} headers={headers}
      action="Generate completion recap"/>
  </section>;
}

export function VerifierIntelligence({run,related,headers,section,runHref,onInspect,renderFindings}) {
  const [compareTo,setCompareTo]=useState('');
  const [visualBaseline,setVisualBaseline]=useState('');
  const [advisory,setAdvisory]=useState(null);
  const earlier=related.filter(item=>item.requested_at==null || run.requested_at==null || item.requested_at<=run.requested_at);
  const comparing=section==='Evidence' ? visualBaseline : section==='Related runs' ? compareTo : '';
  const query=useEvidence({runId:run.id,compareTo:comparing,headers,
    binding:[run.revision,run.report_digest,run.updated_at,run.current].join('/')});
  const {data}=query;
  if (!data || data.identity.run!==run.id || data.identity.revision!==run.revision || data.identity.report!==(run.report_digest??null)) {
    return <p id="intelligence-verifier-run" className="vi-muted" role="status">{query.loading?'Loading verification evidence…':
      query.error||'Verification intelligence is unavailable for this run.'}</p>;
  }
  const subject=analysisSubject(data.identity);
  if (section==='Evidence') return <div id="intelligence-verifier-run"><VerifierVisualReview data={data} related={earlier} compareTo={visualBaseline}
    onCompare={setVisualBaseline} headers={headers} refresh={query.refresh}/></div>;
  if (section==='Related runs') {
    const compareSubject=subject && data.comparisonIdentity?.report && data.comparisonIdentity.run===compareTo
      ? {...subject,compareTo,comparisonReport:data.comparisonIdentity.report} : null;
    return <section id="intelligence-verifier-run" className="panel vi-panel" aria-label="Compare attempts">
      <Heading icon={GitCompare}>Compare attempts</Heading>
      {!earlier.length ? <p>No earlier run is recorded for this Task.</p> : <>
        <label className="vi-selection">Earlier verification run<select value={compareTo} onChange={event=>setCompareTo(event.target.value)}>
          <option value="">Choose a run</option>
          {earlier.map(item=><option key={item.id} value={item.id}>{item.revision.slice(0,12)} · {words(item.outcome??item.state)} · {item.id.slice(0,8)}</option>)}
        </select></label>
        {compareTo && (query.loading ? <p role="status">Loading comparison…</p> : <>
          <AttemptComparison comparison={data.comparison} runHref={runHref}/>
          {compareSubject && <VerifierAdvisory key={JSON.stringify(compareSubject)} capability="INT-23" subject={compareSubject}
            headers={headers} action="Explain differences" onInspect={onInspect}/>}
        </>)}
      </>}
    </section>;
  }
  const findingView=section==='Findings';
  return <section id="intelligence-verifier-run" className="panel vi-panel" aria-label={findingView?'Finding interpretation':'Verification evidence summary'}>
    <Heading icon={ListChecks}>{findingView?'Finding interpretation':'Verification evidence summary'}</Heading>
    {!findingView&&<Coverage data={data} run={run}/>}
    {!subject&&<p className="vi-muted">A finalized independent report is required for advisory analysis.</p>}
    {subject&&<VerifierAdvisory key={JSON.stringify(subject)} capability="INT-23" subject={subject} headers={headers}
      action={findingView?'Summarize findings':'Analyze evidence'} onReady={setAdvisory} onInspect={onInspect}/>}
    {findingView&&<FindingGroups findings={run.findings} advisory={advisory} renderFindings={renderFindings}/>}
  </section>;
}

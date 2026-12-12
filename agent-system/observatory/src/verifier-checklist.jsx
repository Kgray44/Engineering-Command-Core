import React, {useId} from 'react';
import {BadgeCheck, CircleAlert, CircleDot, CircleX, Clock3, ListChecks} from 'lucide-react';
import './verifier-checklist.css';

const states = {
  running:[CircleDot,'Checking now'],pending:[Clock3,'Pending'],
  'awaiting-result':[Clock3,'Awaiting result'],passed:[BadgeCheck,'Passed'],
  failed:[CircleX,'Failed'],blocked:[CircleAlert,'Blocked'],
  unverified:[CircleAlert,'No result'],skipped:[CircleAlert,'Skipped'],
  'not-applicable':[CircleAlert,'Not applicable'],inconclusive:[CircleAlert,'Inconclusive'],
};

const runMessages = {
  queued:'Waiting for the Verifier to start.',
  interrupted:'Verification stopped without a recorded verdict.',
  cancelled:'This verification was cancelled.',
  'externally-blocked':'Verification stopped before a verdict could be recorded.',
};

export function VerifierChecklist({checklist, fallbackCriteria=[], stale=false, unavailable=false, loading=false, id, actions}) {
  const headingId=useId();
  const criteria=checklist?.criteria??fallbackCriteria.map(({id,description})=>({id,description,status:'pending'}));
  const recorded=checklist?.report_state==='recorded';
  const checking=criteria.find(item=>item.id===checklist?.criterion_in_progress&&item.status==='running');
  const counts=criteria.reduce((result,{status})=>({...result,[status]:(result[status]??0)+1}),{});
  const progress=loading ? 'Loading the independent Verifier status.' :
    stale ? 'Last recorded status. Refresh is unavailable.' :
    unavailable ? 'The current Verifier status could not be loaded.' :
    checklist?.operational_status==='waiting-for-storage' ? 'Waiting for checkout space. No checks have started and no verdict is recorded.' :
    checklist?.worker_stale&&!recorded ? 'The Verifier stopped reporting progress. No verdict is recorded.' :
    checklist ? (checking ? 'Checking now: '+checking.description :
      checklist.report_state==='prepared' ? 'Report prepared; ECC has not recorded its verdict yet.' :
      recorded ? (checklist.purpose==='custody'?'ECC recorded the Git custody receipt.':'ECC recorded the independent report.') :
      checklist.report_state==='not-recorded' ? (runMessages[checklist.state]??'No independent verdict was recorded for this run.') :
      (runMessages[checklist.state]??'No check in progress has been recorded yet.')) :
    'No current Verifier run is recorded for this candidate.';
  return <section className="panel verifier-checklist" id={id} aria-labelledby={headingId}>
    <header>
      <div className="vc-title"><ListChecks size={22} aria-hidden="true"/><h2 id={headingId} tabIndex={-1}>Verification checklist</h2></div>
      {checklist?.revision&&<small className="vc-revision">{checklist.current===false?'Historical candidate':'Candidate'} <code>{checklist.revision.slice(0,12)}</code></small>}
    </header>
    <p className="vc-progress" role="status">{progress}</p>
    {!recorded&&checklist?.report_state==='not-recorded'&&checklist.report_prepared&&
      <p>The worker prepared a report, but ECC has no saved verdict or findings for it.</p>}
    {checklist?.purpose==='completion'&&<p>Pre-PR completion check only. Full review and required CI are separate.</p>}
    {checklist?.purpose==='custody'&&<p>Git custody only. The Verifier did not assess Task goals in this step.</p>}
    {criteria.length>0&&<><p className="vc-counts">{counts.passed??0} passed · {counts.failed??0} failed · {criteria.length} checks</p>
      <ol className="vc-rows">{criteria.map(criterion=>{
        const status=stale&&criterion.status==='running'?'awaiting-result':criterion.status;
        const [Icon,label]=states[status]??states.unverified;
        return <li key={criterion.id} className={'vc-row vc-'+status}>
          <div className="vc-objective"><strong>{criterion.description??criterion.id}</strong>
            <span className="vc-status"><Icon size={16} aria-hidden="true"/>{label}</span></div>
          {criterion.finding&&<p className="vc-finding"><strong>Finding:</strong> {criterion.finding}</p>}
          {criterion.repair&&<p><strong>Requested correction:</strong> {criterion.repair}</p>}
          {criterion.evidence?.length>0&&<details><summary>Evidence ({criterion.evidence.length})</summary>
            <ul>{criterion.evidence.map((proof,i)=><li key={i}><code>{proof.path}</code> {proof.detail}</li>)}</ul>
          </details>}
          {criterion.advisories?.map(item=><p key={item.id}><strong>Advisory:</strong> {item.summary}
            {item.repair&&<> <strong>Suggested change:</strong> {item.repair}</>}</p>)}
        </li>;
      })}</ol></>}
    {actions}
  </section>;
}

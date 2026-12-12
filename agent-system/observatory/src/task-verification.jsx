import React, {useEffect,useState} from 'react';
import {ShieldCheck} from 'lucide-react';
import './task-verification.css';
import {VerifierChecklist} from './verifier-checklist.jsx';
import {verifierRunHref,verifierTaskHref} from './verifier-routes.mjs';
import {statusLabel,statusTone} from './verifier-dashboard-data.mjs';

const descriptions = {
  active:'Independent verification running',queued:'Independent verification queued',passed:'Current candidate passed',
  'repair-required':'Blocking findings recorded','externally-blocked':'Verification blocked',
  rejected:'Candidate rejected',interrupted:'Verification interrupted',superseded:'Historical verification',cancelled:'Verification cancelled',
};
const tone = {active:'running',queued:'proposed',passed:'passed','repair-required':'failed',rejected:'failed',
  'externally-blocked':'blocked',interrupted:'blocked'};

export function TaskVerification({taskId, headers, version, criteria}) {
  const [snapshot,setSnapshot] = useState(null);
  useEffect(()=>{
    const controller = new AbortController();
    let pending = false;
    let timer;
    const read = async () => {
      if (pending || document.hidden || controller.signal.aborted) return;
      pending = true;
      try {
        const response = await fetch('/api/verifier/v1?'+new URLSearchParams({view:'task',task_id:taskId}),{
          headers,cache:'no-store',signal:controller.signal,
        });
        if (!response.ok) throw Error('Verification status unavailable');
        const data = await response.json();
        if (!controller.signal.aborted) setSnapshot({taskId,version,data,stale:false});
      } catch {
        if (!controller.signal.aborted) setSnapshot(previous=>previous?.taskId===taskId && previous.version===version && previous?.data
          ? {...previous,stale:true} : {taskId,version,data:null,unavailable:true});
      } finally {
        pending = false;
      }
    };
    read();
    timer = window.setInterval(read,15_000);
    document.addEventListener('visibilitychange',read);
    return ()=>{
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',read);
    };
  },[taskId,headers,version]);

  const matching=snapshot?.taskId===taskId && snapshot.version===version ? snapshot : null;
  const data=matching?.data;
  const checklist=data?.checklist?.task_id===taskId && data?.checklist?.current ? data.checklist : null;
  const current=data?.reviews?.find(review=>review.id===checklist?.run_id) ?? data?.reviews?.find(review=>review.current);
  const latest=current??data?.reviews?.[0];
  const purpose=latest?.purpose??(latest?.id===checklist?.run_id?checklist?.purpose:null);
  const display=latest ? latest.operational_status ? statusLabel(latest.operational_status) :
    purpose==='custody'?'Open Git custody check':purpose==='completion'?'Open completion check':
    descriptions[latest.state]??'Open independent review' : data?'Awaiting independent verification':'';
  const eligible = data?.access?.dispatch_enabled && data.candidate?.eligible && !data.candidate.review_id && !matching?.stale;
  const actions=<div className="task-verification-links">
    <a className="quiet-button" href={verifierTaskHref(taskId)}><ShieldCheck size={15} aria-hidden="true"/> Verification history</a>
    {eligible&&<a className="quiet-button" href={verifierTaskHref(taskId,true)}>Start verification</a>}
    {latest&&<a className={'status status-'+(latest.operational_status?statusTone(latest.operational_status):(tone[latest.state]??'unavailable'))} href={verifierRunHref(latest.id,taskId)}>
      <span className="status-light" aria-hidden="true"/>{display}</a>}
    {!latest&&display&&<small>{display}</small>}
    {matching?.stale&&<small role="status">Verification status may be stale</small>}
  </div>;
  return <VerifierChecklist id="task-verifier-checklist" checklist={checklist} stale={matching?.stale} loading={!matching}
    unavailable={matching?.unavailable} fallbackCriteria={criteria} actions={actions}/>;
}

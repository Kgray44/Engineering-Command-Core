import React, {useEffect,useState} from 'react';
import {ShieldCheck} from 'lucide-react';
import './task-verification.css';
import {verifierRunHref,verifierTaskHref} from './verifier-routes.mjs';

const descriptions = {
  active:'Independent verification running',queued:'Independent verification queued',passed:'Current candidate passed',
  'repair-required':'Blocking findings recorded','externally-blocked':'Verification blocked',
  rejected:'Candidate rejected',interrupted:'Verification interrupted',superseded:'Historical verification',cancelled:'Verification cancelled',
};
const tone = {active:'running',queued:'proposed',passed:'passed','repair-required':'failed',rejected:'failed',
  'externally-blocked':'blocked',interrupted:'blocked'};

export function TaskVerification({taskId, headers, version}) {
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
        const data = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) setSnapshot({taskId,data,stale:false});
      } catch {
        if (!controller.signal.aborted) setSnapshot(previous=>previous?.taskId===taskId ? {...previous,stale:true} : null);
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

  const data = snapshot?.taskId===taskId ? snapshot.data : null;
  const current=data?.reviews?.find(review=>review.current);
  const latest=current??data?.reviews?.[0];
  const display=latest ? descriptions[latest.state]??'Independent review recorded' : data?'Awaiting independent verification':'';
  const eligible = data?.access?.dispatch_enabled && data.candidate?.eligible && !data.candidate.review_id && !snapshot?.stale;
  return <div className="task-verification-links">
    <a className="quiet-button" href={verifierTaskHref(taskId)}><ShieldCheck size={15} aria-hidden="true"/> Verification history</a>
    {eligible&&<a className="quiet-button" href={verifierTaskHref(taskId,true)}>Start verification</a>}
    {latest&&<a className={'status status-'+(tone[latest.state]??'unavailable')} href={verifierRunHref(latest.id,taskId)}>
      <span className="status-light" aria-hidden="true"/>{display}</a>}
    {!latest&&display&&<small>{display}</small>}
    {snapshot?.stale&&<small role="status">Verification status may be stale</small>}
  </div>;
}
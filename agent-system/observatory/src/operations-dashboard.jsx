import React, { useMemo, useState } from 'react';
import { Activity, ArrowRight, CheckCircle2, CircleAlert, Clock3, Radio, ShieldCheck } from 'lucide-react';
import { taskAttemptHref, taskHref, taskSectionHref } from './task-workspace.mjs';

const queues = [
  { id:'active', title:'Executing', icon:Activity, detail:'Live engine activity', tone:'running' },
  { id:'waiting', title:'Queued or paused', icon:Clock3, detail:'Ready, scheduled or paused', tone:'waiting' },
  { id:'review', title:'Awaiting review', icon:ShieldCheck, detail:'Tasks at the review stage', tone:'review' },
  { id:'issues', title:'Needs attention', icon:CircleAlert, detail:'Blocked or failed Tasks', tone:'warning' },
  { id:'accepted', title:'Accepted', icon:CheckCircle2, detail:'Explicitly accepted outcomes', tone:'accepted' },
];
const stamp = row => row.finished_at ?? row.started_at ?? row.created_at ?? '';
const time = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : null;

function duration(start, end) {
  if (!start || !end) return null;
  const elapsed = Math.floor((Date.parse(end) - Date.parse(start)) / 1000);
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  return [Math.floor(elapsed / 3600) && Math.floor(elapsed / 3600) + 'h',
    Math.floor(elapsed / 60) % 60 && (Math.floor(elapsed / 60) % 60) + 'm',
    elapsed % 60 + 's'].filter(Boolean).join(' ');
}

function OperationList({ rows, empty, Status, kind }) {
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? rows : rows.slice(0, 5);
  if (!rows.length) return <div className="ecc-operation-empty"><span>{empty}</span></div>;
  return <>
    <ul className="ecc-operation-list">
      {visible.map(({ task, project, attempt, latest, detail, elapsed }) => <li key={task.id}>
        <div className="ecc-operation-title">
          <a href={kind === 'issues' ? taskSectionHref(task.id, 'attempts') : taskHref(task.id)}>{task.title}</a>
          {(project || task.repository) && <small>{[project, task.repository].filter(Boolean).join(' · ')}</small>}
        </div>
        <div className="ecc-operation-fact">
          <Status value={task.state}/>
          <small>{detail}</small>
          {(time(latest) || elapsed) && <small>{[time(latest), elapsed && elapsed + ' elapsed at snapshot'].filter(Boolean).join(' · ')}</small>}
        </div>
        {attempt?.id && <a className="ecc-operation-attempt" href={taskAttemptHref(task.id, attempt.id)}>
          Attempt {attempt.attempt_number ?? 'details'} <ArrowRight size={13} aria-hidden="true"/>
        </a>}
      </li>)}
    </ul>
    {rows.length > 5 && <button type="button" className="text-button ecc-show-operations" aria-expanded={showAll}
      onClick={()=>setShowAll(!showAll)}>{showAll ? 'Show fewer' : 'Show all ' + rows.length}</button>}
  </>;
}

export function OperationsDashboard({ tasks, attempts, events, summaries, activity, catalog, engineState,
  dispatch, dispatchStatus, refreshedAt, demo, Status, onMetric, attentionOnly = false }) {
  const operational = useMemo(()=>{
    const attemptByTask = new Map();
    const eventByTask = new Map();
    const projects = new Map((catalog?.projects ?? []).map(project=>[project.id,project.name]));
    for (const attempt of attempts) {
      const current = attemptByTask.get(attempt.task_id);
      if (!current || stamp(attempt) > stamp(current)) attemptByTask.set(attempt.task_id, attempt);
    }
    for (const event of events) {
      const attempt = attemptByTask.get(event.task_id);
      if (attempt && (event.attempt_id !== attempt.id || event.revision !== attempt.revision)) continue;
      const current = eventByTask.get(event.task_id);
      if (!current || event.occurred_at > current.occurred_at) eventByTask.set(event.task_id, event);
    }
    const groups = { active:[], reportedRunning:[], waiting:[], issues:[] };
    for (const task of tasks) {
      const group = activity.byTask.get(task.id);
      if (!Object.hasOwn(groups, group)) continue;
      const summary = summaries.get(task.id);
      const attempt = attemptByTask.get(task.id);
      const event = eventByTask.get(task.id);
      const detail = event
        ? [event.phase, event.operation, event.state].filter(value=>typeof value==='string').join(' · ').replaceAll('_',' ')
        : group === 'reportedRunning' ? 'Last reported running'
          : attempt ? 'Attempt ' + String(attempt.state).replaceAll('_',' ') : String(task.state).replaceAll('_',' ');
      const latest = [event?.occurred_at, attempt && stamp(attempt), task.updated_at].filter(Boolean).sort().at(-1);
      groups[group].push({task, attempt, detail, latest, project:projects.get(summary?.project_id),
        elapsed:group === 'active' && refreshedAt ? duration(attempt?.started_at,new Date(refreshedAt).toISOString()) : null});
    }
    for (const rows of Object.values(groups)) rows.sort((a,b)=>String(b.latest??'').localeCompare(String(a.latest??'')));
    return groups;
  },[tasks,attempts,events,summaries,activity,catalog,refreshedAt]);
  const { counts } = activity;
  const observed = engineState === 'available';
  const slots = Number.isSafeInteger(dispatch?.total_slots) && Number.isSafeInteger(dispatch?.active_slots);
  const workerAt = time(dispatchStatus.at);
  return <section className="ecc-operations" aria-label="Current engineering operations">
    <div className="ecc-operation-metrics">
      {queues.map(({id,title,icon:Icon,detail,tone})=><a key={id} href={taskHref(undefined,id)}
        data-tone={tone} onClick={onMetric} className="ecc-operation-metric">
        <span><Icon size={15} aria-hidden="true"/>{title}</span>
        <strong>{id === 'active' && !observed ? '—' : counts[id]}</strong>
        <small>{id === 'active' && !observed ? 'Live engine unavailable' : detail}</small>
      </a>)}
    </div>
    {!demo && <div className="ecc-worker-strip">
      <Radio size={16} aria-hidden="true"/>
      <strong>{dispatchStatus.label}</strong>
      {slots && <span>{dispatch.active_slots} of {dispatch.total_slots} execution slots occupied</span>}
      {workerAt && <time dateTime={dispatchStatus.at}>Heartbeat {workerAt}</time>}
      {!attentionOnly && <a href="#operations">Execution workspace <ArrowRight size={14} aria-hidden="true"/></a>}
    </div>}
    <div className="ecc-operation-grid">
      <section className="panel ecc-operation-panel" aria-labelledby="ecc-inflight-title">
        <div className="panel-heading"><h2 id="ecc-inflight-title">In flight</h2>
          <a className="text-button" href={taskHref(undefined,'active')} onClick={onMetric}>Executing Tasks <ArrowRight size={13}/></a>
        </div>
        <OperationList rows={operational.active} Status={Status} kind="active"
          empty={observed ? 'No Tasks are executing.' : 'No confirmed execution is available.'}/>
        {!!operational.reportedRunning.length && <details className="ecc-operation-disclosure">
          <summary>{operational.reportedRunning.length} last reported running</summary>
          <OperationList rows={operational.reportedRunning} Status={Status} kind="reportedRunning"/>
        </details>}
      </section>
      <section className="panel ecc-operation-panel" aria-labelledby="ecc-attention-title">
        <div className="panel-heading"><h2 id="ecc-attention-title">Needs attention</h2>
          <a className="text-button" href={taskHref(undefined,'issues')} onClick={onMetric}>At-risk Tasks <ArrowRight size={13}/></a>
        </div>
        <OperationList rows={operational.issues} Status={Status} kind="issues"
          empty="No blocked or failed Tasks in this snapshot."/>
      </section>
    </div>
    {attentionOnly && <section className="panel ecc-operation-panel" aria-labelledby="ecc-waiting-title">
      <div className="panel-heading"><h2 id="ecc-waiting-title">Waiting for execution</h2>
        <a className="text-button" href={taskHref(undefined,'waiting')} onClick={onMetric}>Open queue <ArrowRight size={13}/></a>
      </div>
      <OperationList rows={operational.waiting} Status={Status} kind="waiting" empty="No queued, scheduled or paused Tasks."/>
    </section>}
  </section>;
}

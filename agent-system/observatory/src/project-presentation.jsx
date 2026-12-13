import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, ExternalLink, GitBranch, Search } from 'lucide-react';
import { motion } from 'motion/react';
import { WorkspaceIcon } from './category-icon-picker.jsx';
import { projectColorStyle } from './workspace-icon-manifest.mjs';
import { taskEngineRequest } from './task-engine-client.mjs';
import { taskHref } from './task-workspace.mjs';

export const projectSections = [
  ['overview', 'Overview'], ['subprojects', 'Subprojects'], ['tasks', 'Tasks'],
  ['milestones', 'Milestones'], ['dependencies', 'Dependencies'],
  ['verification', 'Delivery'], ['evidence', 'Artifacts'], ['telemetry', 'Telemetry'],
  ['history', 'History'],
];

export const projectHref = (id, section = 'overview') => '#projects/' + id + (section === 'overview' ? '' : '/' + section);
export const progressTitle = progress => progress?.tasks ? progress.tasks.completed + '/' + progress.tasks.total + ' Tasks complete' : '';

export function useProjectPreference(key, initial, storage = 'sessionStorage') {
  const [value, setValue] = useState(() => {
    try {
      return JSON.parse(window[storage].getItem(key)) ?? initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      window[storage].setItem(key, JSON.stringify(value));
    } catch {
      // Browsing and editing still work when storage is disabled.
    }
  }, [key, storage, value]);
  return [value, setValue];
}

export function ProjectCard({ item, Status, mode = 'grid', interaction, drag, grip, branch, label, depth }) {
  const progress = item.progress;
  return <div className={'project-card ' + (mode === 'grid' ? 'project-root-card' : 'project-mode-card')} style={projectColorStyle(item.color)}>
    <motion.a className="project-card-link" href={projectHref(item.id)} aria-label={label ?? item.name}
      style={depth ? { '--project-depth': Math.min(depth, 6) } : undefined} {...interaction} {...drag}>
      <WorkspaceIcon id={item.icon}/>
      <strong className="project-card-name">{item.name}</strong>
      {item.description && mode === 'grid' && <small className="project-card-description">{item.description}</small>}
      <span className="project-card-status"><Status value={item.status}/> <small>{item.priority} priority</small></span>
      {progress && <small className="project-card-measures">{progressTitle(progress)} · {progress.tasks.active} running · {progress.tasks.blocked} blocked · {progress.milestones.accepted}/{progress.milestones.total} milestones accepted</small>}
      {item.owner_review === 'pending' && <small>Owner review pending</small>}
      {mode === 'grid' && <span className="project-card-action">Open project <ChevronRight size={15} aria-hidden="true"/></span>}
    </motion.a>
    {grip}{branch}
  </div>;
}

export function ProjectRoadmap({ items, Status }) {
  const order = [...items].sort((a, b) => (a.target_date || a.start_date || '9999')
    .localeCompare(b.target_date || b.start_date || '9999'));
  const scheduled = order.filter(item => item.start_date || item.target_date);
  const unscheduled = order.filter(item => !item.start_date && !item.target_date);
  const date = value => value ? <time dateTime={value}>{new Date(value + 'T00:00:00').toLocaleDateString()}</time> : 'Unspecified';
  const render = (title, rows) => rows.length > 0 && <section className="project-roadmap-phase">
    <h3>{title}</h3>
    <ol className="project-record-list">{rows.map(item => <li key={item.id} style={projectColorStyle(item.color)}>
      <WorkspaceIcon id={item.icon} size={18}/>
      <div className="project-record-description">
        <a href={projectHref(item.id)}>{item.name}</a>
        {item.progress && <small>{progressTitle(item.progress)} · {item.progress.milestones.accepted}/{item.progress.milestones.total} milestones accepted</small>}
      </div>
      <span><small>Start</small>{date(item.start_date)}</span>
      <span><small>Target</small>{date(item.target_date)}</span>
      <Status value={item.status}/>
      <a href={projectHref(item.id, 'milestones')} aria-label={'Milestones for ' + item.name}>Milestones <ArrowRight size={13} aria-hidden="true"/></a>
    </li>)}</ol>
  </section>;
  return <>{render('Scheduled projects', scheduled)}{render('Unscheduled projects', unscheduled)}</>;
}

export function ProjectTaskList({ tasks, dependencies, project, taskMilestones, milestones, Status }) {
  const [query, setQuery] = useState('');
  const [state, setState] = useState('');
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const milestoneById = new Map(milestones.map(item => [item.id, item]));
  const gateById = new Map(dependencies.map(item => [item.milestone_id, item]));
  const matches = tasks.filter(task => (!state || task.state === state) &&
    [task.title, task.id, task.branch].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  return <>
    {tasks.length > 0 && <div className="project-section-filters">
      <label>Find linked Tasks <span className="search"><Search size={15} aria-hidden="true"/>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)}/>
      </span></label>
      <label>Task state <select value={state} onChange={event => setState(event.target.value)}>
        <option value="">All states</option>
        {[...new Set(tasks.map(task => task.state))].sort().map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}
      </select></label>
      <small role="status">{matches.length} of {tasks.length} Tasks</small>
    </div>}
    <ul className="project-record-list">{matches.map(task => <li key={task.id}>
      <div className="project-record-description">
        <a href={taskHref(task.id)}>{task.title}</a>
        {task.branch && <code>{task.branch}</code>}
        {task.blockers.map(item => <small key={item.type + ':' + item.id}>
          {item.type === 'milestone' ? gateById.get(item.id)?.name ?? item.id :
            item.type === 'project' ? project.name : taskById.get(item.id)?.title ?? item.id} · {item.state}
        </small>)}
        {taskMilestones.filter(link => link.task_id === task.id).map(link => <small key={link.milestone_id}>{milestoneById.get(link.milestone_id)?.name}</small>)}
      </div>
      <Status value={task.state}/>
      <small>{task.priority} priority</small>
      <small>{task.attempts} {task.attempts === 1 ? 'attempt' : 'attempts'}</small>
    </li>)}</ul>
    {!matches.length && <p>{tasks.length ? 'No linked Tasks match.' : 'No linked Tasks.'}</p>}
  </>;
}

export function AssociateProjectTask({ headers, busy, submit, repository }) {
  const [open, setOpen] = useState(false);
  const [registry, setRegistry] = useState(null);
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [reload, setReload] = useState(0);
  const pending = useRef(false);
  const heading = useId();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    taskEngineRequest({ op: 'list', include_archived: true }, headers, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setRegistry((data.tasks ?? []).filter(item => item.project_id === null));
      setError('');
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [open, headers, reload]);

  const term = query.trim().toLowerCase();
  const matching = (registry ?? []).filter(({ task }) => [task.title, task.id].some(value => value?.toLowerCase().includes(term)));
  const selected = matching.find(item => item.task.id === selection);

  async function associate(event) {
    event.preventDefault();
    if (!selected || pending.current) return;
    pending.current = true;
    setReading(true);
    setError('');
    try {
      const latest = await taskEngineRequest({ op: 'get', task_id: selected.task.id }, headers);
      if (latest.project_id !== null || !Number.isSafeInteger(latest.version) || latest.version < 1) {
        setError('This Task is no longer available for association. Choose another Task.');
        setSelection('');
        setReload(value => value + 1);
        return;
      }
      const result = await submit({ op: 'link_task', task_id: latest.task.id, expected_version: latest.version }, () => {
        setSelection('');
        setQuery('');
        setOpen(false);
      });
      if (!result) {
        setError('Association did not complete. Review the service message and try again.');
        setReload(value => value + 1);
      }
    } catch (failure) {
      setError(failure.message);
    } finally {
      pending.current = false;
      setReading(false);
    }
  }

  return <details className="project-association" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary id={heading}>Associate an existing Task</summary>
    <form className="form" aria-labelledby={heading} onSubmit={associate}>
      <label>Search unassigned Tasks <input type="search" value={query} placeholder="Task title or ID"
        onChange={event => { setQuery(event.target.value); setSelection(''); }}/></label>
      {!registry && !error && <p role="status">Reading the Task registry…</p>}
      {error && <p role="alert">{error} <button type="button" className="text-button"
        onClick={() => setReload(value => value + 1)}>Reload Tasks</button></p>}
      {registry && <label>Task to associate <select required value={selection} onChange={event => setSelection(event.target.value)}>
        <option value="">{matching.length ? 'Choose a Task' : 'No unassigned Tasks match'}</option>
        {matching.map(({ task, lifecycle }) => <option key={task.id} value={task.id}>{task.title} · {lifecycle.state.replaceAll('_', ' ')} · {task.id}</option>)}
      </select></label>}
      {selected && <small className="project-association-context">{repository} · <code>{selected.task.id}</code> · Registry revision {selected.version}</small>}
      <button className="quiet-button" disabled={busy || reading || !selected}>{reading ? 'Checking Task revision…' : 'Link Task'}</button>
    </form>
  </details>;
}

const historyDomains = {
  project_changed: 'Project', milestone_changed: 'Milestone', task_linked: 'Task',
  milestone_linked: 'Milestone', milestone_gate_set: 'Dependency',
};
const eventDomain = item => historyDomains[item.kind] ?? (item.task_id ? 'Task' : 'Project');

export function ProjectHistory({ history, tasks, Status }) {
  const [domain, setDomain] = useState('');
  const types = [...new Set(history.map(eventDomain))].sort();
  const records = history.filter(item => !domain || eventDomain(item) === domain).slice().reverse();
  const taskById = new Map(tasks.map(task => [task.id, task]));
  return <>
    <div className="project-section-filters">
      <label>Event type <select value={domain} onChange={event => setDomain(event.target.value)}>
        <option value="">All events</option>{types.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <small role="status">{records.length} of {history.length} events</small>
    </div>
    <ol className="project-timeline">{records.map(item => <li key={[item.kind, item.milestone_id, item.event_id ?? item.version].join(':')}>
      <div><small>{eventDomain(item)}</small> <time dateTime={item.occurred_at}>{new Date(item.occurred_at).toLocaleString()}</time></div>
      <strong>{item.name ?? item.kind.replaceAll('_', ' ')}</strong>{item.status && <Status value={item.status}/>}
      {item.task_id && <a href={taskHref(item.task_id)}>{taskById.get(item.task_id)?.title ?? item.task_id}</a>}
      <details><summary>Source record</summary>
        <dl>{Object.entries(item).map(([key, value]) => <div key={key}><dt>{key.replaceAll('_', ' ')}</dt><dd><code>{String(value ?? 'Unavailable')}</code></dd></div>)}</dl>
      </details>
    </li>)}</ol>
    {!records.length && <p>No project history in this view.</p>}
  </>;
}

export function ProjectArtifacts({ artifacts, tasks }) {
  const [query, setQuery] = useState('');
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const rows = artifacts.filter(item => [item.name, item.kind, item.uri, taskById.get(item.task_id)?.title]
    .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  return <>
    {artifacts.length > 0 && <div className="project-section-filters"><label>Find artifacts <input type="search"
      value={query} onChange={event => setQuery(event.target.value)}/></label><small role="status">{rows.length} of {artifacts.length} artifacts</small></div>}
    <ul className="project-record-list">{rows.map((item, index) => {
      const task = taskById.get(item.task_id);
      return <li key={item.task_id + ':' + item.uri + ':' + index}>
        <div className="project-record-description"><strong>{item.name ?? item.kind ?? 'Task artifact'}</strong>
          {item.kind && <small>{item.kind}</small>}</div>
        <a className="text-button" href={taskHref(item.task_id)}>{task?.title ?? 'Open Task'}</a>
        {/^https:\/\//i.test(item.uri ?? '') && <a className="text-button" href={item.uri} target="_blank" rel="noreferrer">Open artifact <ExternalLink size={13} aria-hidden="true"/></a>}
      </li>;
    })}</ul>
    {!rows.length && <p>{artifacts.length ? 'No artifacts match.' : 'No artifacts are linked to this project.'}</p>}
    <p>Open a linked Task to inspect its evidence or export its report.</p>
  </>;
}

export function ProjectCoverage({ progress, telemetry }) {
  const number = value => value?.toLocaleString() ?? 'Unavailable';
  const bars = [
    { title: 'Task completion', count: progress.tasks.completed, total: progress.tasks.total },
    { title: 'Milestones accepted', count: progress.milestones.accepted, total: progress.milestones.total },
    { title: 'Attempts with recorded token usage', count: telemetry.measured_attempts, total: telemetry.attempts },
  ];
  return <div className="project-coverage-chart" role="group" aria-label="Project activity and measurement coverage">
    {bars.map(({ title, count, total }) => <div key={title}>
      <span>{title}</span><strong>{number(count)} / {number(total)}</strong>
      {total > 0 ? <progress value={count} max={total} aria-label={title}/> : <small>No records in scope</small>}
    </div>)}
  </div>;
}

export function ProjectDependencyList({ dependencies, tasks, Status, onRemoveGate, busy }) {
  const taskById = new Map(tasks.map(task => [task.id, task]));
  return <ul className="project-record-list project-dependency-list">{dependencies.map(item => <li key={item.task_id + item.milestone_id}>
    <div className="project-record-description"><small>Prerequisite milestone</small><a href={projectHref(item.project_id, 'milestones')}>{item.name}</a></div>
    <ArrowRight aria-hidden="true" size={17}/>
    <div className="project-record-description"><small>Dependent Task</small><a href={taskHref(item.task_id)}>{taskById.get(item.task_id)?.title ?? item.task_id}</a></div>
    <Status value={item.status}/>
    {onRemoveGate && Number.isSafeInteger(item.gate_event_id) && taskById.has(item.task_id) &&
      <details>
        <summary>Remove prerequisite</summary>
        <button type="button" className="quiet-button" disabled={busy}
          onClick={() => onRemoveGate({ task_id: item.task_id, milestone_id: item.milestone_id,
            expected_version: taskById.get(item.task_id).version, expected_gate_event_id: item.gate_event_id })}>
          Confirm removal
        </button>
      </details>}
  </li>)}</ul>;
}

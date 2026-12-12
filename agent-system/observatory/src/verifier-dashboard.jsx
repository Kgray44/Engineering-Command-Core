import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  Activity, ArrowLeft, CheckCircle2, ChevronRight, CircleAlert, CircleX, Clock3, Plus, Radio, Search,
} from 'lucide-react';
import {
  amount, dates, dateWindow, elapsed, outcomes, queryString, readDashboardFilters,
  rememberDashboardFilters, scopeLabel, shortId, statusLabel, statusTone, timeOf, titleCase,
  triggerLabel, triggerOptions, verifierRequest, when,
} from './verifier-dashboard-data.mjs';
import {VerifierActivityChart, VerifierAnalytics, VerifierMetrics} from './verifier-analytics.jsx';
import {ProjectSelects, VerifierDispatchDialog} from './verifier-dispatch-dialog.jsx';
import './verifier-dashboard.css';

const ready = (data) => data?.access?.enabled === true;
const sameQuery = (state, query) => state.query === query;
const declined = new Set([401, 403, 404, 405]);

function useReadVerifier(params, {headers, enabled, revision, poll = 0, debounce = 0}) {
  const query = queryString(params);
  const [view, setView] = useState({status:'loading', data:null, at:null});
  useEffect(() => {
    if (!enabled) return;
    const stop = new AbortController();
    let timer;
    let inFlight = false;
    let errors = 0;
    setView(previous => sameQuery(previous, query) ? previous : {query, status:'loading', data:null, at:null});
    async function refresh() {
      if (document.hidden || inFlight || stop.signal.aborted) return;
      inFlight = true;
      try {
        const data = await verifierRequest({headers, params:Object.fromEntries(new URLSearchParams(query)), signal:stop.signal});
        if (stop.signal.aborted) return;
        if (!data?.access || typeof data.access.enabled !== 'boolean') throw Error('Verifier access state is missing.');
        errors = 0;
        setView({query, status:ready(data) ? 'ready' : 'disabled', data:ready(data) ? data : null, at:Date.now()});
      } catch (failure) {
        if (stop.signal.aborted) return;
        errors += 1;
        const status = [401, 403].includes(failure.status) ? 'restricted' :
          [404, 405].includes(failure.status) ? 'unavailable' : 'error';
        setView(previous => !declined.has(failure.status) && sameQuery(previous, query) && previous.data ?
          {...previous, status:'stale'} : {query, status, data:null, at:null});
      } finally {
        inFlight = false;
        if (poll && !stop.signal.aborted) timer = window.setTimeout(refresh, Math.min(60_000, poll * (2 ** Math.min(errors, 3))));
      }
    }
    function visibility() {
      if (!document.hidden && !inFlight) {
        window.clearTimeout(timer);
        refresh();
      }
    }
    timer = window.setTimeout(refresh, debounce);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      stop.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [debounce, enabled, headers, poll, query, revision]);
  return enabled && sameQuery(view, query) ? view : {status:'loading', data:null, at:null};
}

function Outcome({value}) {
  const tone = statusTone(value);
  const Icon = tone === 'passed' ? CheckCircle2 : ['failed', 'rejected'].includes(tone) ? CircleX :
    tone === 'blocked' ? CircleAlert : tone === 'running' ? Activity : Clock3;
  return <span className={'status verifier-outcome status-' + tone}>
    <Icon size={15} aria-hidden="true"/>{statusLabel(value)}
  </span>;
}

function ReadStatus({status, onRetry}) {
  const messages = {
    loading:'Loading verification records…',
    unavailable:'Verifier is not available in this application.',
    disabled:'Independent verification is disabled for this application.',
    restricted:'You do not have access to these verifications.',
    error:'Could not load verification records.',
    stale:'Could not refresh. Showing the last successful response.',
  };
  return messages[status] ? <div className="verifier-read-status">
    <p role="status">{messages[status]}</p>
    {['error', 'stale'].includes(status) && <button type="button" className="quiet-button" onClick={onRetry}>Try again</button>}
  </div> : null;
}

function LiveElapsed({startedAt, fixed}) {
  const started = timeOf(startedAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (started === null || Number.isFinite(fixed)) return;
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 1_000);
    update();
    return () => window.clearInterval(timer);
  }, [fixed, started]);
  return elapsed(Number.isFinite(fixed) ? fixed : started === null ? null : Math.max(0, now - started));
}

function VerificationProgress({objectives}) {
  const known = Number.isInteger(objectives?.declared) && objectives.declared > 0 &&
    Number.isInteger(objectives?.completed) && objectives.completed >= 0 && objectives.completed <= objectives.declared;
  return <div className="verifier-progress">
    <div><span>{known ? objectives.completed + ' of ' + objectives.declared + ' objectives recorded' : 'Execution in progress'}</span>
      {known && <span>{objectives.passed ?? '—'} passed · {objectives.failed ?? '—'} failed · {objectives.blocked ?? '—'} blocked
        {Number.isInteger(objectives.pending) && <> · {objectives.pending} pending</>}
      </span>}
    </div>
    {known ? <progress max={objectives.declared} value={objectives.completed} aria-label="Recorded verification objectives"/> :
      <progress aria-label="Verification in progress"/>}
  </div>;
}

function RunTitle({run, title}) {
  return <span className="verifier-run-title">
    <strong>{title}</strong>
    <small>{[run.id, scopeLabel(run), shortId(run.revision)].filter(Boolean).join(' · ')}</small>
  </span>;
}

function ActiveRun({run, title, href}) {
  const stage = run.stage ? titleCase(run.stage) : run.started_at ? 'Worker executing' : 'Awaiting worker start';
  return <a href={href} className="verifier-active-run">
    <Activity size={19} className="verifier-active-icon" aria-hidden="true"/>
    <div className="verifier-active-body">
      <RunTitle run={run} title={title}/>
      <p>{stage}{run.activity && run.activity !== run.stage && <> · {run.activity}</>}</p>
      <div className="verifier-run-facts">
        <span>Task {run.task_id}</span>
        <span>{triggerLabel(run.trigger)}</span>
        <span>Worker {run.worker_id ?? 'unreported'}</span>
        <span>Started {when(run.started_at)}</span>
        <span>Queue {elapsed(run.queue_ms)}</span>
        <span>{run.worker_stale === true ? 'Stale heartbeat' : 'Heartbeat'} {when(run.heartbeat_at)}</span>
        {run.last_event_at && <span>Last event {when(run.last_event_at)}</span>}
        {Number.isInteger(run.repair_count) && run.repair_count > 0 && <span>{run.repair_count} linked repair attempts</span>}
      </div>
      {run.blocker && <p className="verifier-run-blocker">{run.blocker}</p>}
      {run.operational_status==='report-pending' ? <p>ECC is waiting for the independent report.</p> :
        <VerificationProgress objectives={run.objectives}/>}
    </div>
    <div className="verifier-active-end">
      <Outcome value={run.operational_status ?? run.state}/>
      <span><LiveElapsed startedAt={run.started_at} fixed={null}/></span>
      <ChevronRight size={17} aria-hidden="true"/>
    </div>
  </a>;
}

function QueuedRun({run, title, href, headers, onChange}) {
  const [confirm,setConfirm] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function cancel() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await verifierRequest({headers, body:{op:'cancel', id:run.id}});
      if (result.review?.id !== run.id || result.review.state !== 'cancelled') throw Error('Cancellation unconfirmed');
      onChange();
      setConfirm(false);
    } catch (failure) {
      setError(failure.status === 409 ? 'This request can no longer be cancelled from the queue.' :
        'Cancellation could not be confirmed. Refresh and check the current state.');
    } finally {
      setBusy(false);
    }
  }
  return <li>
    <a href={href} className="verifier-queue-run">
      <Clock3 size={17} aria-hidden="true"/><RunTitle run={run} title={title}/>
      <div>
        <strong>{run.queue_reason ? titleCase(run.queue_reason) : 'Waiting reason unreported'}</strong>
        <small>{triggerLabel(run.trigger)} · Requested {when(run.requested_at)}</small>
        <small>{run.eligible === true ? 'Eligible for scheduling' : run.eligible === false ? 'Awaiting eligibility' : 'Scheduling eligibility unreported'}
          {Number.isInteger(run.queue_position) && <> · Position {run.queue_position}</>}
          {run.priority && <> · {titleCase(run.priority)} priority</>}</small>
        <small>{run.scope ?? 'Independent verification'}
          {run.requirements?.length > 0 && <> · {run.requirements.join(', ')}</>}</small>
        {run.blocker && <small className="verifier-run-blocker">{run.blocker}</small>}
      </div>
      <ChevronRight size={17} aria-hidden="true"/>
    </a>
    {run.can_cancel && <div className="verifier-queue-actions">
      {confirm ? <>
        <span>Cancel this queued verification?</span>
        <button type="button" className="quiet-button" onClick={() => setConfirm(false)} disabled={busy}>Keep queued</button>
        <button type="button" className="quiet-button" onClick={cancel} disabled={busy}>
          {busy ? 'Cancelling…' : 'Confirm cancellation'}
        </button>
      </> : <button type="button" className="text-button" onClick={() => setConfirm(true)}>Cancel queued request</button>}
      {error && <small role="alert">{error}</small>}
    </div>}
  </li>;
}

function WorkerStatus({workers, runHref, automatic}) {
  const observed = Array.isArray(workers) ? workers : null;
  const available = observed?.filter(worker => worker.status === 'available').length;
  const occupied = observed?.filter(worker => ['busy','occupied'].includes(worker.status)).length;
  return <details className="verifier-fleet">
    <summary><Radio size={17} aria-hidden="true"/> Verification workers
      <span>{observed?.length ? available + ' available · ' + occupied + ' occupied' : 'Availability unreported'}</span>
    </summary>
    <p>Automatic verification {typeof automatic === 'boolean' ? (automatic ? 'is enabled for at least one Task in scope.' :
      'is disabled for this scope.') : 'policy availability is unreported.'}</p>
    {observed?.length ? <ul>{observed.map(worker => <li key={worker.worker_id}>
      <div><strong>{worker.worker_id}</strong><span className="verifier-worker-state">{titleCase(worker.status)}</span></div>
      <small>Last heartbeat {when(worker.last_seen_at)}{worker.version && <> · Version {worker.version}</>}
        {Number.isInteger(worker.completed) && <> · {worker.completed} completed</>}</small>
      {worker.capabilities?.length > 0 && <small>{worker.capabilities.join(', ')}</small>}
      {worker.environment && <small>{worker.environment}</small>}
      {worker.active_review_id && <a className="text-button" href={runHref(worker.active_review_id)}>Open assigned run</a>}
    </li>)}</ul> : <p>No verifier worker heartbeat has been recorded for this scope.</p>}
  </details>;
}

function ActiveOperations({view, titleFor, runHref, retry, headers, queuePage, onQueuePage}) {
  const operations = view.data;
  const active = operations?.active ?? [];
  const queue = operations?.queue ?? [];
  const queuePages = operations?.page_size ? Math.ceil(operations.queue_count / operations.page_size) : 1;
  return <section className="verifier-operations" aria-labelledby="verifier-active-heading">
    <header className="panel-heading verifier-section-header">
      <div><h2 id="verifier-active-heading">Active verifications</h2></div>
      {operations && <span className="verifier-active-count">{amount(operations.active_count)} active</span>}
    </header>
    <ReadStatus status={view.status} onRetry={retry}/>
    {operations && <>
      {active.length ? <div className="verifier-active-list">{active.map(run =>
        <ActiveRun key={run.id} run={run} title={titleFor(run)} href={runHref(run.id)}/>)}</div> :
        <p className="verifier-empty">No independent verifications are running in this scope.</p>}
      {operations.active_count > active.length && active.length > 0 &&
        <p>Showing {active.length} of {operations.active_count} active runs.</p>}
      <section className="verifier-queue" aria-labelledby="verifier-queue-heading">
        <header className="panel-heading verifier-section-header">
          <div><h2 id="verifier-queue-heading">Verification queue</h2></div>
          <span>{amount(operations.queue_count)} waiting</span>
        </header>
        {queue.length ? <ul>{queue.map(run => <QueuedRun key={run.id} run={run} title={titleFor(run)}
          href={runHref(run.id)} headers={headers} onChange={retry}/>)}</ul> :
          <p className="verifier-empty">No verification requests are waiting in this scope.</p>}
        {queuePages > 1 && <nav className="verifier-pagination" aria-label="Queue pages">
          <button type="button" className="quiet-button" disabled={queuePage <= 1}
            onClick={() => onQueuePage(queuePage - 1)}>Previous</button>
          <span>Page {queuePage} of {queuePages}</span>
          <button type="button" className="quiet-button" disabled={queuePage >= queuePages}
            onClick={() => onQueuePage(queuePage + 1)}>Next</button>
        </nav>}
      </section>
      <WorkerStatus workers={operations.workers} runHref={runHref} automatic={operations.automatic}/>
    </>}
  </section>;
}

function Choice({label, value, choices, empty, onChange}) {
  return <label>{label}<select value={value} onChange={event => onChange(event.target.value)}>
    {empty && <option value="">{empty}</option>}
    {choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select></label>;
}

function HistoryRun({run, title, href}) {
  const preliminary=run.purpose==='custody'?'Git custody only':run.purpose==='completion'?'Pre-PR completion check':null;
  const value=run.purpose==='custody'&&run.outcome==='custody-sealed'?'custody-sealed':
    run.operational_status??(run.state==='superseded'&&run.outcome?run.outcome:run.state);
  return <li>
    <a className="verifier-history-run" href={href}>
      <RunTitle run={run} title={title}/>
      <span><Outcome value={value}/><small>{run.current === true ? 'Current candidate' :
        run.current === false ? 'Historical candidate' : 'Applicability unreported'}</small></span>
      <span className="verifier-history-detail">{preliminary??triggerLabel(run.trigger)}
        <small>{run.worker_id ?? 'Worker unreported'}</small></span>
      <span className="verifier-history-detail">{elapsed(run.execution_ms)}
        <small>{when(run.completed_at ?? run.updated_at)}</small></span>
      <span className="verifier-history-detail">
        {Number.isInteger(run.objectives?.passed) ? run.objectives.passed + ' passed' : 'Objectives unreported'}
        <small>{Number.isInteger(run.blocking_findings) ? run.blocking_findings + ' blocking' : 'Findings unreported'}
          {Number.isInteger(run.nonblocking_findings) && <> · {run.nonblocking_findings} nonblocking</>}
          {Number.isInteger(run.repair_count) && run.repair_count > 0 && <> · {run.repair_count} repair attempts</>}</small>
      </span>
      <ChevronRight size={17} aria-hidden="true"/>
    </a>
  </li>;
}

const severityChoices = [['blocking','Blocking'], ['blocked','Verification blocked'], ['nonblocking','Nonblocking'],
  ['critical','Critical'],['high','High'],['medium','Medium'],['low','Low'],['info','Informational']];
const sortChoices = [
  ['newest', 'Newest first'], ['oldest', 'Oldest first'],
  ['duration', 'Longest duration'], ['shortest', 'Shortest duration'], ['status', 'Outcome'],
];
const historyStateChoices = [
  ...outcomes.map(([key, label]) => [key.replaceAll('_', '-'), label]),
  ['active','Active'], ['queued','Queued'],
];

function History({view, filters, change, titleFor, runHref, headline, retry, workers}) {
  const history = view.data;
  const knownWorkers = [...new Set([filters.worker, ...(workers ?? []).map(worker => worker.worker_id),
    ...(history?.workers ?? []).map(worker => typeof worker === 'string' ? worker : worker.worker_id),
    ...(history?.reviews ?? []).map(review => review.worker_id)])];
  const pages = Math.max(1, history?.page_size ? Math.ceil(history.total / history.page_size) : 1);
  return <section className="panel verifier-history" aria-labelledby="verifier-history-heading">
    <header className="panel-heading verifier-section-header">
      <div><h2 ref={headline} id="verifier-history-heading" tabIndex={-1}>Verification history</h2></div>
      {history && <span>{amount(history.total)} retained runs</span>}
    </header>
    <form className="verifier-history-filters" role="search" aria-label="Filter verification history"
      onSubmit={event => event.preventDefault()}>
      <label className="verifier-input-with-icon">Search runs
        <span><Search size={15} aria-hidden="true"/><input type="search" value={filters.q} maxLength={120}
          onChange={event => change({q:event.target.value})} placeholder="Task title, run ID, or revision"/></span>
      </label>
      <Choice label="Outcome" value={filters.state} empty="All outcomes"
        choices={historyStateChoices} onChange={state => change({state})}/>
      <Choice label="Trigger" value={filters.trigger} empty="All triggers" choices={triggerOptions} onChange={trigger => change({trigger})}/>
      <Choice label="Finding severity" value={filters.severity} empty="All severities" choices={severityChoices}
        onChange={severity => change({severity})}/>
      <label>Worker ID<input value={filters.worker} maxLength={160} list="verifier-history-workers"
        placeholder="All workers" onChange={event => change({worker:event.target.value})}/>
        <datalist id="verifier-history-workers">{knownWorkers.filter(Boolean).map(worker => <option key={worker} value={worker}/>)}</datalist>
      </label>
      <Choice label="Sort" value={filters.sort} choices={sortChoices} onChange={sort => change({sort})}/>
    </form>
    <ReadStatus status={view.status} onRetry={retry}/>
    {history?.reviews?.length > 0 ? <>
      <ul className="verifier-history-list" aria-label="Historical verification runs">{history.reviews.map(run =>
        <HistoryRun key={run.id} run={run} title={titleFor(run)} href={runHref(run.id)}/>)}</ul>
      {pages > 1 && <nav className="verifier-pagination" aria-label="Verification history pages">
        <button type="button" className="quiet-button" disabled={filters.page <= 1}
          onClick={() => {change({page:filters.page - 1}); headline.current?.focus();}}>Previous</button>
        <span>Page {history.page ?? filters.page} of {pages}</span>
        <button type="button" className="quiet-button" disabled={filters.page >= pages}
          onClick={() => {change({page:filters.page + 1}); headline.current?.focus();}}>Next</button>
      </nav>}
    </> : history && <div className="verifier-empty">
      <p>{filters.page > 1 || Object.keys(filters).some(key => ['q','state','trigger','severity','worker'].includes(key) && filters[key]) ?
        'No runs match this page and these filters.' : 'No independent reviews have been recorded in this scope.'}</p>
      {filters.page > 1 && <button type="button" className="quiet-button" onClick={() => change({page:1})}>Return to first page</button>}
    </div>}
  </section>;
}

export function VerifierDashboard({
  taskId, tasks = [], projects: suppliedProjects = [], headers, demo, refreshVersion,
  runHref, baseHref = '#verifier', initialDispatch = false, actionSlot = null,
}) {
  const [filters,setFilters] = useState(() => readDashboardFilters(taskId));
  const [now,setNow] = useState(Date.now);
  const [reload,setReload] = useState(0);
  const [queuePage,setQueuePage] = useState(1);
  const [launch,setLaunch] = useState(initialDispatch);
  const historyHeading = useRef(null);
  const revision = String(refreshVersion) + ':' + reload;
  const period = dateWindow(filters, now);
  const scope = {task_id:taskId, project_id:filters.project_id, subproject_id:filters.subproject_id};
  const dashboard = useReadVerifier({view:'dashboard', ...scope, ...period},
    {headers, enabled:!demo && period !== null, revision, poll:60_000});
  const operations = useReadVerifier({view:'operations', ...scope, page:queuePage},
    {headers, enabled:!demo, revision, poll:12_000});
  const population = useRef('');
  const [populationRevision,setPopulationRevision] = useState(0);
  useEffect(() => {
    if (!operations.data) return;
    const next = operations.data.queue_count + ':' + (operations.data.active ?? []).map(run => run.id).sort().join(',');
    if (population.current !== next) {
      population.current = next;
      setPopulationRevision(previous => previous + 1);
    }
  }, [operations.data]);
  const history = useReadVerifier({
    view:'history', ...scope, ...period, q:filters.q.trim(), state:filters.state, trigger:filters.trigger,
    severity:filters.severity, worker:filters.worker, sort:filters.sort, page:filters.page,
  }, {headers, enabled:!demo && period !== null, revision:revision + ':' + populationRevision,
    debounce:filters.q || filters.worker ? 250 : 0});
  useEffect(() => rememberDashboardFilters(taskId, filters), [filters, taskId]);
  useEffect(() => setNow(Date.now()), [filters.range, refreshVersion, reload]);
  const titles = useMemo(() => new Map(tasks.map(task => [task.id, task.title])), [tasks]);
  const titleFor = run => run.title ?? titles.get(run.task_id) ?? run.task_id;
  const projects = dashboard.data?.projects ?? suppliedProjects;
  const retry = () => setReload(previous => previous + 1);

  function change(next) {
    setFilters(previous => ({...previous, page:1, ...next}));
    if (Object.hasOwn(next,'project_id') || Object.hasOwn(next,'subproject_id')) setQueuePage(1);
  }

  if (demo) return <section className="panel verifier-empty">
    <h2>Independent verification in Live</h2>
    <p>Switch to Live to inspect requests, worker activity and retained verification evidence.</p>
  </section>;

  const status = operations.at ? operations.status : dashboard.status;
  const last = operations.at ?? dashboard.at;
  const dispatchEnabled = (operations.data?.access ?? dashboard.data?.access)?.dispatch_enabled === true;
  const accessLost = ['restricted','disabled','unavailable'].includes(dashboard.status) ||
    ['restricted','disabled','unavailable'].includes(operations.status);
  const rangeLabel = dates.find(([id]) => id === filters.range)?.[1] ?? 'All time';
  const showAction = !accessLost && (dispatchEnabled || dashboard.status === 'loading' ||
    !dashboard.data && operations.status === 'loading');
  const newVerification = showAction && <button type="button" className="primary-button"
    onClick={() => setLaunch(true)} disabled={!dispatchEnabled}>
    <Plus size={16} aria-hidden="true"/> New verification
  </button>;
  return <div className="verifier-dashboard">
    {newVerification && actionSlot && createPortal(newVerification, actionSlot)}
    <section className="panel verifier-toolbar" aria-label="Verification scope">
      <div className="verifier-freshness">
        {taskId && <a className="text-button" href={baseHref}><ArrowLeft size={15} aria-hidden="true"/> All verification reviews</a>}
        {taskId && <p>Reviews for {titles.get(taskId) ?? taskId}</p>}
        <span className={'verifier-connection ' + (status === 'ready' ? 'verifier-connected' : '')}>
          <Radio size={16} aria-hidden="true"/>
          {status === 'ready' ? 'Live records' : status === 'stale' ? 'Stale connection' :
            status === 'loading' ? 'Connecting' : 'Live connection unavailable'}
        </span>
        <small>{last ? 'Last refresh ' + when(last) : 'Awaiting first refresh'}</small>
      </div>
      {!actionSlot && newVerification}
      {!accessLost && <div className="verifier-scope">
        <Choice label="Date range" value={filters.range} choices={dates} onChange={range => change({range})}/>
        {filters.range === 'custom' && <>
          <label>From<input type="date" value={filters.start} onChange={event => change({start:event.target.value})}/></label>
          <label>Through<input type="date" min={filters.start} value={filters.end} onChange={event => change({end:event.target.value})}/></label>
        </>}
        {!taskId && <ProjectSelects projects={projects} projectId={filters.project_id} subprojectId={filters.subproject_id}
          onProject={project_id => change({project_id, subproject_id:''})}
          onSubproject={subproject_id => change({subproject_id})}/>}
      </div>}
    </section>
    {!accessLost && <>
      {period === null ? <p role="status">Select a complete date range for analytics and history.</p> :
        <ReadStatus status={dashboard.status} onRetry={retry}/>}
      {period !== null && <>
        <VerifierMetrics metrics={dashboard.data?.metrics} onOutcome={state => {
          change({state}); historyHeading.current?.focus();
        }}/>
        <VerifierActivityChart activity={dashboard.data?.charts?.activity} rangeLabel={rangeLabel}/>
      </>}
      <ActiveOperations view={operations} titleFor={titleFor} runHref={runHref} retry={retry}
        headers={headers} queuePage={queuePage} onQueuePage={setQueuePage}/>
      {period !== null && <>
        <History view={history} filters={filters} change={change} titleFor={titleFor} runHref={runHref}
          headline={historyHeading} retry={retry} workers={operations.data?.workers}/>
        <VerifierAnalytics metrics={dashboard.data?.metrics} charts={dashboard.data?.charts}
          definitions={dashboard.data?.definitions}/>
      </>}
      {launch && dispatchEnabled && <VerifierDispatchDialog headers={headers} taskId={taskId} projects={projects}
        runHref={runHref} onClose={() => setLaunch(false)} onQueued={retry}/>}
      {!dispatchEnabled && status === 'ready' && <p className="verifier-empty">Manual dispatch is unavailable for this application.</p>}
    </>}
    {accessLost && <ReadStatus status={['restricted','disabled','unavailable'].includes(dashboard.status) ?
      dashboard.status : operations.status} onRetry={retry}/>}
  </div>;
}

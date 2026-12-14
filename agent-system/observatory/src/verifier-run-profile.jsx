import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowDownToLine, ArrowLeft, ArrowRight, BadgeCheck, ChevronDown, Circle,
  CircleAlert, CircleDot, CircleX, Clock3, Copy, GitBranch, GitCommitHorizontal,
  ListChecks, ShieldCheck,
} from 'lucide-react';
import {activityHref} from './github-activity.mjs';
import {taskAttemptHref, taskHref} from './task-workspace.mjs';
import {
  activeRun, deriveRunEvidence, elapsedBetween, list, mergeRunEvents, runElapsed, stateKey, timestamp,
} from './verifier-run-data.mjs';
import {VerifierIntelligence} from './verifier-intelligence.jsx';
import {VerifierChecklist} from './verifier-checklist.jsx';
import {statusLabel} from './verifier-dashboard-data.mjs';
import './verifier-run-profile.css';

const sections = ['Overview', 'Objectives', 'Timeline', 'Findings', 'Tests', 'Logs', 'Evidence', 'Related runs'];
const runLabels = {
  active:'Running', running:'Running', verifying:'Running', queued:'Queued', passed:'Passed', failed:'Failed',
  'repair-required':'Repair required', 'externally-blocked':'Externally blocked', cancelled:'Cancelled',
  rejected:'Rejected', superseded:'Superseded', interrupted:'Interrupted', inconclusive:'Inconclusive',
  'awaiting-verification':'Awaiting verification', 'waiting-for-storage':'Waiting for checkout space',
  blocked:'Blocked', pending:'Pending', unverified:'Unverified', skipped:'Skipped', 'not-applicable':'Not applicable',
};
const statuses = {
  passed:[BadgeCheck, 'passed'], failed:[CircleX, 'failed'], rejected:[CircleX, 'failed'],
  'repair-required':[CircleX, 'failed'], blocked:[CircleAlert, 'blocked'], interrupted:[CircleAlert, 'blocked'],
  'externally-blocked':[CircleAlert, 'blocked'], queued:[Clock3, 'proposed'], pending:[Clock3, 'proposed'],
  active:[CircleDot, 'running'], running:[CircleDot, 'running'], verifying:[CircleDot, 'running'],
  'awaiting-verification':[Clock3, 'proposed'],
  'waiting-for-storage':[CircleAlert, 'blocked'], 'report-pending':[Clock3, 'proposed'], 'worker-stopped-reporting':[CircleAlert, 'blocked'],
};
const eventLabels = {
  queued:'Verification queued', assigned:'Worker assigned', worker_started:'Worker started',
  candidate_validated:'Candidate identity confirmed', investigation_started:'Independent investigation started',
  objective_started:'Objective investigation started', objective_completed:'Objective result recorded',
  command_started:'Command started', command_completed:'Command completed',
  report_prepared:'Independent report prepared', finalized:'Verification finalized',
  execution_interrupted:'Execution interrupted', repair_requested:'Repair requested',
  workspace_preparing:'Preparing isolated verification checkout',
  workspace_storage_denied:'Storage reserve prevented independent verification',
  workspace_unavailable:'Verification workspace unavailable',
};
const suites = {node_test:'Node.js test runner', npm_test:'npm test', vitest:'Vitest',
  playwright:'Playwright', pytest:'pytest', cargo_test:'cargo test', go_test:'go test', dotnet_test:'dotnet test'};
const provenance = {
  verifier:'Independent Verifier', independent:'Independent Verifier', implementation:'Implementation worker',
  ci:'Repository CI', imported:'Imported evidence',
};
const eventPageSize = 25;
const dateFormat = new Intl.DateTimeFormat(undefined, {dateStyle:'medium', timeStyle:'medium'});
const timeFormat = new Intl.DateTimeFormat(undefined, {timeStyle:'medium'});
const label = value => typeof value === 'string' && value ? value.replace(/[_-]+/g, ' ') : 'Unknown';
const suiteLabel = value => suites[value] ?? label(value);
const githubId = value => Number.isSafeInteger(value) && value > 0;
const revisionId = value => typeof value === 'string' && /^[0-9a-f]{40,64}$/.test(value);
const validRunId = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const defaultRunHref = id => '#verifier/run/' + encodeURIComponent(id);

function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'Unknown';
  if (ms === 0) return '0s';
  if (ms < 1_000) return Math.round(ms) + 'ms';
  const total = Math.floor(ms / 1_000);
  const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60, seconds = total % 60;
  return [hours && hours + 'h', minutes && minutes + 'm', seconds && seconds + 's'].filter(Boolean).join(' ');
}

function when(value, short = false) {
  const millis = timestamp(value);
  return millis === null ? 'Unknown' : (short ? timeFormat : dateFormat).format(millis);
}

function Status({value}) {
  const key = stateKey(value);
  const [Icon, tone] = statuses[key] ?? [Circle, 'unavailable'];
  return <span className={'status vr-status status-' + tone}><Icon size={15} aria-hidden="true"/>{runLabels[key] ??
    (key==='report-pending'||key==='worker-stopped-reporting' ? statusLabel(key) : label(key))}</span>;
}

function emptyProfile(runId) {
  return {id:runId, status:'loading', review:null, events:[], related_runs:[], lineage:[], more:false, refreshedAt:null};
}

function useRunProfile(runId, headers, demo, refreshVersion) {
  const [snapshot, setSnapshot] = useState(() => emptyProfile(runId));
  const [busy, setBusy] = useState(false);
  const state = useRef(snapshot);
  const load = useRef(null);

  useEffect(() => {
    if (demo) return undefined;
    const abort = new AbortController();
    let pending = false;
    let timer;
    let failures = 0;
    const apply = value => {
      state.current = value;
      setSnapshot(value);
    };
    if (state.current.id !== runId) apply(emptyProfile(runId));

    async function refresh() {
      if (abort.signal.aborted || pending || document.hidden) return;
      window.clearTimeout(timer);
      pending = true;
      setBusy(true);
      const previous = state.current;
      try {
        const params = new URLSearchParams({run_id:runId});
        const after = previous.events.at(-1)?.sequence;
        if (after) params.set('after', after);
        const response = await fetch('/api/verifier/v1?' + params, {
          headers, cache:'no-store', signal:abort.signal,
        });
        if (abort.signal.aborted) return;
        if ([401, 403, 404, 405].includes(response.status)) {
          apply({...emptyProfile(runId), status:response.status < 404 ? 'restricted' : 'unavailable'});
          return;
        }
        if (!response.ok) throw Error('Run refresh failed');
        const data = await response.json();
        if (abort.signal.aborted) return;
        if (data.review?.id !== runId) throw Error('Unexpected run identity');
        const events = mergeRunEvents(previous.events, data.events);
        failures = 0;
        apply({...previous, status:'ready', review:data.review, events, related_runs:list(data.related_runs),
          lineage:list(data.lineage), more:Number.isSafeInteger(data.next_event_cursor), refreshedAt:Date.now()});
      } catch {
        if (!abort.signal.aborted) {
          failures += 1;
          apply({...previous, status:'error'});
        }
      } finally {
        pending = false;
        if (!abort.signal.aborted) {
          setBusy(false);
          const current = state.current;
          const live = stateKey(current.review?.state) === 'queued' || activeRun(current.review);
          if (failures || live) {
            const delay = failures ? Math.min(30_000, 5_000 * 2 ** (failures - 1)) : current.more ? 500 : 5_000;
            timer = window.setTimeout(refresh, delay);
          }
        }
      }
    }

    function onVisibility() {
      if (!document.hidden) refresh();
    }
    load.current = refresh;
    refresh();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      abort.abort();
      load.current = null;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [runId, headers, demo, refreshVersion]);

  return {snapshot:snapshot.id === runId ? snapshot : emptyProfile(runId), busy, loadMore:() => load.current?.()};
}

function CopyValue({value, name = 'Copy ' + value}) {
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage('Copied');
    } catch {
      setMessage('Select the identifier to copy it');
    }
  }
  return <span className="vr-copy"><code>{value}</code>
    <button type="button" className="icon-button" onClick={copy} aria-label={name}
      title={name}><Copy size={14} aria-hidden="true"/></button>
    <span className="vr-copy-result" role="status">{message}</span>
  </span>;
}

function Fields({items}) {
  return <dl className="vr-fields">{items.map(([name, value]) => <div key={name}>
    <dt>{name}</dt><dd>{value ?? 'Unknown'}</dd>
  </div>)}</dl>;
}

function Section({title, children, aside}) {
  return <section className="panel vr-section"><header className="panel-heading"><h3>{title}</h3>{aside}</header>{children}</section>;
}

function EvidenceRows({items, defaultSource}) {
  if (!items.length) return <p className="vr-muted">No evidence references recorded.</p>;
  return <ul className="vr-evidence">{items.map((item, index) => <li key={item.id ?? index}>
    <div className="vr-inline"><strong>{item.label ?? label(item.type)}</strong>
      {item.objective_id && <code>{item.objective_id}</code>}</div>
    {(item.reference ?? item.path) && <code>{item.reference ?? item.path}</code>}
    {item.detail && <p>{item.detail}</p>}
    <small>{provenance[item.provenance ?? item.source] ?? defaultSource ?? 'Provenance unknown'}</small>
  </li>)}</ul>;
}

function Objectives({criteria, tests, findings, preview = false, onShowAll, onInspect}) {
  const shown = preview ? criteria.slice(0, 12) : criteria;
  return <Section title="Verification objectives" aside={criteria.length > 0 && <span className="vr-muted">{criteria.length} declared</span>}>
    {shown.length ? <ul className="vr-objectives">{shown.map(criterion => {
      const linked = tests.filter(test => test.criterion_id === criterion.id || test.objective_id === criterion.id);
      const linkedFindings = findings.filter(item => item.objective_id === criterion.id);
      return <li key={criterion.id}><details><summary>
        <ListChecks size={15} className="vr-objective-icon" aria-hidden="true"/>
        <span>{criterion.title ?? criterion.description ?? criterion.id}</span>
        <Status value={criterion.status}/><ChevronDown size={15} aria-hidden="true"/>
      </summary><div className="vr-objective-body">
        {criterion.title && criterion.description && <p>{criterion.description}</p>}
        <Fields items={[
          ['Objective ID', <code>{criterion.id}</code>],
          ['Source requirement', criterion.source_requirement],
          ['Verification method', criterion.method],
          ['Required evidence', criterion.required_evidence],
          ['Priority', criterion.mandatory === true ? 'Mandatory' : criterion.mandatory === false ? 'Advisory' : null],
          ['Started', when(criterion.started_at)],
          ['Completed', when(criterion.completed_at)],
          ['Duration', duration(elapsedBetween(criterion.started_at, criterion.completed_at))],
        ]}/>
        {criterion.expected && <p><strong>Expected result</strong><br/>{criterion.expected}</p>}
        {(criterion.observed ?? criterion.finding) &&
          <p><strong>Independent result</strong><br/>{criterion.observed ?? criterion.finding}</p>}
        {criterion.reason && <p><strong>Disposition</strong><br/>{criterion.reason}</p>}
        {criterion.repair && <p><strong>Requested correction</strong><br/>{criterion.repair}</p>}
        {(linked.length > 0 || linkedFindings.length > 0) && <div className="vr-inline">
          {linked.length > 0 && <button type="button" className="text-button" onClick={() => onInspect('Tests', criterion.id)}>
            Recorded tests ({linked.length}) <ArrowRight size={14} aria-hidden="true"/></button>}
          {linkedFindings.length > 0 && <button type="button" className="text-button" onClick={() => onInspect('Findings', criterion.id)}>
            Related findings ({linkedFindings.length}) <ArrowRight size={14} aria-hidden="true"/></button>}
        </div>}
        {list(criterion.evidence).length > 0 &&
          <EvidenceRows items={criterion.evidence} defaultSource="Independent Verifier report"/>}
      </div></details></li>;
    })}</ul> : <p className="vr-muted">No declared objectives were retained for this run.</p>}
    {preview && shown.length < criteria.length &&
      <button className="quiet-button" type="button" onClick={onShowAll}>View all objectives</button>}
  </Section>;
}

function Findings({findings, runHref}) {
  return <Section title="Findings">
    {findings.length ? <ul className="vr-records">{findings.map((finding, index) =>
      <li className="panel" key={finding.id ?? finding.objective_id + ':' + index}>
        <div className="vr-inline">
          <strong>{finding.title ?? (finding.status === 'blocked' ? 'Verification blockage' : 'Failed objective')}</strong>
          {finding.status && <Status value={finding.status}/>}
          {finding.blocking === true && <span className="vr-status vr-status-failed">Blocking</span>}
          {finding.blocking === false && <span className="vr-muted">Nonblocking</span>}
        </div>
        {(finding.summary ?? finding.finding) && <p>{finding.summary ?? finding.finding}</p>}
        <Fields items={[
          ['Finding ID', finding.id],
          ['Objective', finding.objective_id],
          ['Severity', finding.severity && label(finding.severity)],
          ['Category', finding.category && label(finding.category)],
          ['Location', finding.location],
          ['Repair state', finding.repair_state && label(finding.repair_state)],
        ]}/>
        {finding.expected && <p><strong>Expected behavior</strong><br/>{finding.expected}</p>}
        {finding.observed && <p><strong>Observed behavior</strong><br/>{finding.observed}</p>}
        {finding.repair && <p><strong>Requested correction</strong><br/>{finding.repair}</p>}
        {validRunId(finding.resolved_by?.run_id) && revisionId(finding.resolved_by?.revision) &&
          <p><a className="text-button" href={runHref(finding.resolved_by.run_id)}>
            View independent resolution <ArrowRight size={14} aria-hidden="true"/>
          </a>{' · '}<code>{finding.resolved_by.revision.slice(0, 12)}</code></p>}
        {list(finding.evidence).length > 0 &&
          <EvidenceRows items={finding.evidence} defaultSource="Independent Verifier report"/>}
      </li>)}</ul> : <p className="vr-muted">There are no recorded findings for this run.</p>}
  </Section>;
}

function Tests({tests, citations, onSelectEvidence}) {
  return <Section title="Test execution">
    {tests.length ? <ul className="vr-records">{tests.map((test, index) => {
      const hasExitCode = Number.isInteger(test.exit_code);
      const counts = test.counts ?? test;
      return <li className="panel" key={test.id ?? index}>
        <div className="vr-inline"><strong>{test.suite ? suiteLabel(test.suite) : 'Test execution'}</strong>
          {hasExitCode && <Status value={test.exit_code === 0 ? 'passed' : 'failed'}/>}
          {!hasExitCode && <span className="vr-muted">Exit status unknown</span>}</div>
        <Fields items={[
          ['Provenance', provenance[test.provenance ?? test.source] ?? (test.command_id ? 'Independent Verifier' : null)],
          ['Objective', test.criterion_id ?? test.objective_id],
          ['Environment', test.environment],
          ['Started', when(test.started_at)],
          ['Completed', when(test.completed_at)],
          ['Duration', duration(test.duration_ms)],
          ['Exit code', hasExitCode ? test.exit_code : null],
          ['Passed tests', counts.passed],
          ['Failed tests', counts.failed],
          ['Skipped tests', counts.skipped],
          ['Total tests', counts.total],
          ...(Number.isSafeInteger(counts.cancelled) ? [['Cancelled tests', counts.cancelled]] : []),
          ...(Number.isSafeInteger(counts.todo) ? [['Todo tests', counts.todo]] : []),
        ]}/>
        {test.command && <p><code>{test.command}</code></p>}
        {test.summary && <p>{test.summary}</p>}
      </li>;
    })}</ul> : <p className="vr-muted">No independent test execution was recorded for this run.</p>}
    {citations > 0 && <p>{citations} test evidence {citations === 1 ? 'reference is' : 'references are'} available.
      {' '}<button className="text-button" type="button" onClick={onSelectEvidence}>Inspect evidence <ArrowRight size={14}/></button></p>}
  </Section>;
}

function EventContent({event, isLog}) {
  const payload = event.payload ?? {};
  const title = event.kind === 'objective_completed' && payload.status ?
    'Objective ' + label(payload.status) : eventLabels[event.kind] ?? label(event.kind);
  const issue = ['warning', 'error'].includes(payload.severity) ||
    ['failed', 'blocked', 'repair-required', 'externally-blocked', 'rejected'].includes(stateKey(payload.status));
  return <details><summary>
    {issue ? <CircleAlert className="vr-event-issue" size={15} aria-hidden="true"/> : <CircleDot size={15} aria-hidden="true"/>}
    <strong>{isLog && payload.message ? payload.message : title}</strong>
    <time dateTime={timestamp(event.recorded_at) === null ? undefined : new Date(timestamp(event.recorded_at)).toISOString()}>
      {when(event.recorded_at, true)}
    </time>
  </summary><div className="vr-event-body">
    <Fields items={[
      ['Recorded', when(event.recorded_at)],
      ['Source', label(event.source ?? event.category)],
      ['Sequence', event.sequence],
      ...(payload.criterion_id ? [['Objective', payload.criterion_id]] : []),
      ...(payload.status ? [['Recorded status', <Status value={payload.status}/>]] : []),
      ...(payload.suite ? [['Test suite', suiteLabel(payload.suite)]] : []),
      ...(payload.tree ? [['Candidate tree', <CopyValue value={payload.tree}/>]] : []),
      ...(event.kind==='workspace_storage_denied'&&Number.isSafeInteger(payload.required_bytes)
        ? [['Required above the reserve', (payload.required_bytes/(1024**3)).toFixed(2)+' GiB']] : []),
      ...(Number.isInteger(payload.exit_code) ? [['Exit code', payload.exit_code]] : []),
      ...(Number.isFinite(payload.duration_ms) ? [['Recorded duration', duration(payload.duration_ms)]] : []),
    ]}/>
    {payload.message && !isLog && <p>{payload.message}</p>}
    {isLog && <CopyValue name="Copy execution excerpt" value={[
      when(event.recorded_at), title, payload.suite && suiteLabel(payload.suite), payload.message,
      Number.isInteger(payload.exit_code) ? 'Exit code ' + payload.exit_code : null,
    ].filter(Boolean).join(' · ')}/>}
  </div></details>;
}

function Events({events, live, isLog = false, preview = false, more, busy, loadMore, onShowAll}) {
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [visible, setVisible] = useState(eventPageSize);
  const [follow, setFollow] = useState(false);
  const records = useRef(null);
  const categories = [...new Set(events.map(event => event.category).filter(Boolean))];
  const selected = events.filter(event => {
    const data = event.payload ?? {};
    const category = isLog ? data.severity ?? 'info' : event.category;
    const query = search.trim().toLowerCase();
    const searchable = [eventLabels[event.kind] ?? label(event.kind), data.suite && suiteLabel(data.suite), data.message, data.criterion_id]
      .filter(Boolean).join(' ').toLowerCase();
    return (filter === 'all' || filter === category) && (!query || searchable.includes(query));
  });
  const hasHighlights = preview && selected.length > 6;
  const shown = hasHighlights ? [...selected.slice(0, 3), ...selected.slice(-3)] :
    preview ? selected : follow ? selected.slice(-visible) : selected.slice(0, visible);

  useEffect(() => {
    if (follow && records.current) records.current.scrollTop = records.current.scrollHeight;
  }, [follow, selected.at(-1)?.sequence, shown.length]);

  const label = isLog ? 'Execution logs' : hasHighlights ? 'Execution timeline highlights' : 'Execution timeline';
  const showMore = !preview && (selected.length > shown.length || more);
  return <Section title={label} aside={events.length > 0 && <span className="vr-muted">{events.length} loaded</span>}>
    {isLog && <p className="vr-muted">Worker-recorded stages and sanitized execution observations.</p>}
    {hasHighlights && <p className="vr-muted">First three and latest three loaded records.</p>}
    {!preview && <div className="vr-event-tools">
      <label className="vr-select">{isLog ? 'Severity' : 'Category'}
        <select value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">{isLog ? 'All severities' : 'All categories'}</option>
          {(isLog ? [...new Set(events.map(event => event.payload?.severity ?? 'info'))] : categories).map(value =>
            <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      {isLog && <label className="vr-select">Search logs
        <input type="search" value={search} onChange={event => setSearch(event.target.value)}/>
      </label>}
      {(live || events.length > 0) && <button className="quiet-button" type="button" aria-pressed={follow}
        onClick={() => setFollow(!follow)}><ArrowDownToLine size={15} aria-hidden="true"/> Follow latest</button>}
    </div>}
    {shown.length > 0 ? <div ref={records} className={preview ? undefined : 'vr-event-scroll'} tabIndex={preview ? undefined : 0}
      role={preview ? undefined : 'region'} aria-label={preview ? undefined : label}>
      <ol className="vr-events">{shown.map(event => <li key={event.sequence}><EventContent event={event} isLog={isLog}/></li>)}</ol>
    </div> : <p className="vr-muted">{events.length ? 'No execution records match these filters.' :
      'No detailed execution records are available.'}</p>}
    {preview && (selected.length > shown.length || more) && <button className="quiet-button" type="button"
      onClick={onShowAll}>View full timeline</button>}
    {showMore && <button className="quiet-button" type="button" disabled={busy && selected.length <= shown.length}
      onClick={() => selected.length > shown.length ? setVisible(visible + eventPageSize) : loadMore()}>
      {busy && selected.length <= shown.length ? 'Loading records…' : 'Load more records'}
    </button>}
  </Section>;
}

function RelatedRuns({run, related, lineage, runHref}) {
  const inLineage = new Set(lineage.map(item => item.run_id));
  return <Section title="Related execution history">
    <ul className="vr-related">
      {run.attempt_id && !lineage.some(item => item.attempt_id === run.attempt_id) && <li><GitCommitHorizontal size={16} aria-hidden="true"/>
        <a className="text-button" href={taskAttemptHref(run.task_id, run.attempt_id)}>Inspect implementation attempt</a></li>}
      {lineage.map((item, index) => <li key={item.id ?? index}><GitBranch size={16} aria-hidden="true"/>
        <div>{item.run_id && item.run_id !== run.id ? <a className="text-button" href={runHref(item.run_id)}>
          {item.title ?? 'Open related verification'}</a> : item.attempt_id ?
          <a className="text-button" href={taskAttemptHref(run.task_id, item.attempt_id)}>
            {item.title ?? 'Open related implementation attempt'}</a> : githubId(item.pr_number) ?
          <a className="text-button" href={activityHref('pulls', item.pr_number)}>{item.title} · PR #{item.pr_number}</a> :
          <strong>{item.title ?? label(item.kind)}</strong>}
          {item.detail && <p>{item.detail}</p>}
          <div className="vr-inline">
            {revisionId(item.revision) && <code title={item.revision}>{item.revision.slice(0, 12)}</code>}
            {(item.occurred_at ?? item.recorded_at) != null && <small>{when(item.occurred_at ?? item.recorded_at)}</small>}
          </div></div>{item.state && <Status value={
            ['implementation', 'repair'].includes(item.kind) && stateKey(item.state) === 'verifying' ?
              'awaiting-verification' : item.state
          }/>}</li>)}
      {related.filter(item => !inLineage.has(item.id)).map(item => <li key={item.id}><ShieldCheck size={16} aria-hidden="true"/>
        <a className="text-button" href={runHref(item.id)}>{item.title ?? item.id} <ArrowRight size={14} aria-hidden="true"/></a>
        <Status value={item.outcome ?? item.state}/></li>)}
      {githubId(run.pr_number) && <li><GitBranch size={16} aria-hidden="true"/>
        <a className="text-button" href={activityHref('pulls', run.pr_number)}>Open pull request #{run.pr_number}</a></li>}
      {githubId(run.ci_run_id) && <li><ListChecks size={16} aria-hidden="true"/>
        <a className="text-button" href={activityHref('runs', run.ci_run_id)}>Open CI run {run.ci_run_id}</a></li>}
    </ul>
    {!related.length && !lineage.length && <p className="vr-muted">No linked repair attempts or reverification runs are recorded.</p>}
  </Section>;
}

function ExecutionDuration({run}) {
  const [now, setNow] = useState(Date.now);
  const live = activeRun(run);
  useEffect(() => {
    if (!live) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [live]);
  return duration(runElapsed(run, now));
}

function SummaryMetrics({run, criteria, findings}) {
  const passed = criteria.filter(criterion => criterion.status === 'passed').length;
  const completed = criteria.filter(criterion => !['pending', 'running', 'unverified'].includes(criterion.status)).length;
  const blocking = run.blocking_findings ?? findings.filter(finding => finding.blocking === true).length;
  const objectiveCountKnown = criteria.length > 0 && (completed > 0 || activeRun(run) || stateKey(run.state) === 'queued');
  const metrics = [
    ['Execution time', <ExecutionDuration run={run}/>, activeRun(run) && run.started_at ? 'Elapsed' : null],
    ['Queue time', duration(run.queue_ms ?? elapsedBetween(run.queued_at ?? run.requested_at, run.assigned_at))],
    ['Objectives passed', objectiveCountKnown ? passed + ' / ' + criteria.length : 'Unknown',
      criteria.length ? completed + (completed === 1 ? ' disposition recorded' : ' dispositions recorded') : null],
    ['Findings', findings.length ? String(findings.length) : run.outcome ? '0 recorded' : 'Unknown',
      blocking ? blocking + ' blocking' : null],
  ];
  return <dl className="vr-metrics">{metrics.map(([title, value, note]) => <div className="metric vr-metric" key={title}>
    <dt className="metric-top">{title}</dt><dd>{value}{note && <small>{note}</small>}<span className="metric-rule" aria-hidden="true"/></dd>
  </div>)}</dl>;
}

function RunIdentity({run, events, lineage}) {
  const showRevision = value => revisionId(value) ? <CopyValue value={value}/> : null;
  const tree = run.tree ?? events.findLast(event => event.kind === 'candidate_validated')?.payload?.tree;
  const delivery = lineage.find(item => item.kind === 'delivery' && item.revision === run.revision);
  return <Section title="Candidate and authority">
    <Fields items={[
      ['Repository', run.repository],
      ['Branch', run.branch],
      ['Base commit', showRevision(run.base_revision)],
      ['Reviewed candidate', showRevision(run.revision)],
      ['Candidate tree', showRevision(tree)],
      ['Specification revision', run.spec_version],
      ['Policy version', run.policy_version],
      ['Verification policy', run.policy_mode && label(run.policy_mode)],
      ['Candidate artifact', run.artifact_id],
      ['Evidence identity', showRevision(run.report_digest) ?? run.evidence_id],
      ['Delivery disposition', (run.delivery_state ?? delivery?.state) && label(run.delivery_state ?? delivery.state)],
    ]}/>
    {revisionId(run.revision) && /^[\w.-]+\/[\w.-]+$/.test(run.repository ?? '') &&
      <a className="text-button" href={'https://github.com/' + run.repository + '/commit/' + run.revision}>
        Open reviewed candidate <ArrowRight size={14} aria-hidden="true"/></a>}
    <p className="vr-muted">Independent assurance applies to the recorded candidate and objective revision.
      CI, owner acceptance, and protected integration have separate decisions.</p>
  </Section>;
}

function RunTiming({run, events}) {
  const telemetry = run.telemetry;
  const eventTime = kind => events.find(event => event.kind === kind)?.recorded_at;
  const milestones = [
    ['Worker start to candidate validation', run.started_at, eventTime('candidate_validated')],
    ['Investigation to prepared report', eventTime('investigation_started'), eventTime('report_prepared')],
    ['Prepared report to finalization', eventTime('report_prepared'), run.completed_at],
  ].flatMap(([name, start, end]) => {
    const elapsed = elapsedBetween(start, end);
    return elapsed === null ? [] : [[name, duration(elapsed)]];
  });
  return <Section title="Execution timing">
    <Fields items={[
      ['Requested', when(run.requested_at)],
      ['Queued', when(run.queued_at ?? eventTime('queued'))],
      ['Assigned', when(run.assigned_at)],
      ['Worker started', when(run.started_at)],
      ['Completed', when(run.completed_at)],
      ['Worker heartbeat', when(run.heartbeat_at)],
      ['Worker startup', duration(elapsedBetween(run.assigned_at, run.started_at))],
      ['Execution time', <ExecutionDuration run={run}/>],
      ['Request to completion', duration(elapsedBetween(run.requested_at, run.completed_at))],
      ...milestones,
      ...list(run.timings).map(item => [item.label ?? label(item.stage), duration(item.duration_ms)]),
    ]}/>
    {telemetry && <details className="vr-disclosure"><summary>Measured session usage</summary><Fields items={[
      ['Observed session duration', duration(telemetry.duration_ms)],
      ['Requested model', telemetry.selection?.model],
      ['Observed model', telemetry.observed_model],
      ['Requested thinking level', telemetry.selection?.thinking],
      ['Observed thinking level', telemetry.observed_thinking],
      ['Input tokens', telemetry.usage?.input_tokens],
      ['Cached input tokens', telemetry.usage?.cached_input_tokens],
      ['Output tokens', telemetry.usage?.output_tokens],
      ['Reasoning output tokens', telemetry.usage?.reasoning_output_tokens],
    ]}/></details>}
  </Section>;
}

function AssessmentSummary({run, criteria, findings, terminal, lineage, onFindings}) {
  const counts = criteria.reduce((totals, criterion) => {
    totals[criterion.status] = (totals[criterion.status] ?? 0) + 1;
    return totals;
  }, Object.create(null));
  const observed = ['passed', 'failed', 'blocked', 'unverified', 'skipped', 'inconclusive']
    .filter(status => counts[status] > 0).map(status => counts[status] + ' ' + status).join(' · ');
  const repair = lineage.find(item => item.kind === 'repair_requested' && item.run_id === run.id);
  const blocking = findings.find(finding => finding.blocking === true);
  const primaryFinding = blocking ?? findings[0];
  const findingSummary = primaryFinding?.summary ?? primaryFinding?.finding;
  const next = run.next_action ?? (repair ? 'A repair request is linked in Related runs.' :
    run.outcome === 'repair-required' && !primaryFinding ? 'The independent report recorded a repair requirement.' :
    run.outcome === 'passed' ? 'Open the Task to inspect its delivery and authorization status.' : null);
  return <Section title="Execution summary">
    {run.objective && <p><strong>Task objective</strong><br/>{run.objective}</p>}
    {run.summary && <p><strong>Independent assessment</strong><br/>{run.summary}</p>}
    {observed && <p><strong>Recorded objective results</strong><br/>{observed}</p>}
    {terminal && !observed && <p className="vr-muted">No independent objective dispositions were retained.</p>}
    {findingSummary && <p><strong>{blocking ? 'Blocking finding' : 'Recorded finding'}</strong><br/>{findingSummary}</p>}
    {findings.length > 0 && <button type="button" className="quiet-button" onClick={onFindings}>
      Inspect findings <ArrowRight size={14} aria-hidden="true"/>
    </button>}
    {next && <p><strong>Follow-up</strong><br/>{next}</p>}
  </Section>;
}

function RunActions({run, headers, runHref, refresh}) {
  const [action, setAction] = useState(null);
  const [problem, setProblem] = useState('');
  const operationId = useRef(null);
  const pending = useRef(false);

  async function send(op) {
    if (pending.current) return;
    pending.current = true;
    setAction(op);
    setProblem('');
    try {
      const body = {op, id:run.id};
      if (op === 'reverify') {
        operationId.current ??= crypto.randomUUID();
        body.operation_id = operationId.current;
      }
      const response = await fetch('/api/verifier/v1', {method:'POST', cache:'no-store',
        headers:{...headers, 'content-type':'application/json'}, body:JSON.stringify(body)});
      if (response.status === 409) {
        setProblem('The run or candidate changed. The latest record is being refreshed.');
        refresh();
        return;
      }
      if (response.status === 401 || response.status === 403) {
        setProblem('This action requires Verifier owner access.');
        return;
      }
      if (!response.ok) throw Error('Action could not be confirmed');
      const {review} = await response.json();
      if (op === 'reverify') {
        if (!validRunId(review?.id) || review.task_id !== run.task_id || review.revision !== run.revision) {
          throw Error('Unexpected reverification identity');
        }
        window.location.hash = runHref(review.id);
      } else {
        if (review?.id !== run.id) throw Error('Unexpected cancellation identity');
        refresh();
      }
    } catch {
      setProblem('Could not confirm the request. Refresh the run or retry this action.');
    } finally {
      pending.current = false;
      setAction(null);
    }
  }

  if (!run.can_cancel && !run.can_reverify && !problem) return null;
  return <div className="vr-inline">
    {run.can_reverify && <button className="quiet-button" type="button" disabled={action !== null}
      aria-describedby="vr-diagnostic-authority" onClick={() => send('reverify')}>
      {action === 'reverify' ? 'Requesting review…' : 'Request diagnostic reverification'}
    </button>}
    {run.can_reverify && <small id="vr-diagnostic-authority" className="vr-muted">
      Creates a separate independent assessment. Repair and delivery require their own authorization.
    </small>}
    {run.can_cancel && <button className="quiet-button" type="button" disabled={action !== null}
      onClick={() => send('cancel')}>{action === 'cancel' ? 'Cancelling…' : 'Cancel queued verification'}</button>}
    {problem && <small role="status">{problem}</small>}
  </div>;
}

export function VerifierRunProfile({
  runId, headers, demo, refreshVersion, backHref = '#verifier', runHref = defaultRunHref, primaryHeading = false,
}) {
  const [section, setSection] = useState('Overview');
  const [objectiveFilter, setObjectiveFilter] = useState(null);
  const nav = useRef(null);
  const title = useRef(null);
  const {snapshot, busy, loadMore} = useRunProfile(runId, headers, demo, refreshVersion);
  const {review:run, events, related_runs:related, lineage} = snapshot;
  const live = activeRun(run);
  const evidence = useMemo(() => run ? deriveRunEvidence(run, events) : null, [run, events]);
  const terminal = run && !live && stateKey(run.state) !== 'queued';
  useEffect(() => { setSection('Overview'); setObjectiveFilter(null); }, [runId]);
  useEffect(() => {
    if (primaryHeading && run?.id && document.activeElement === document.body) title.current?.focus({preventScroll:true});
  }, [primaryHeading, run?.id]);

  function openSection(name, filter = null) {
    setSection(name);
    setObjectiveFilter(filter);
    nav.current?.children[sections.indexOf(name)]?.focus({preventScroll:true});
  }

  const back = <a className="text-button vr-back" href={backHref}><ArrowLeft size={16} aria-hidden="true"/> The Verifier</a>;
  if (demo || !run) {
    const messages = {
      loading:'Loading verification run…', error:'Could not load this verification run.',
      unavailable:'This verification run is unavailable in this application.',
      restricted:'You do not have access to this verification run.',
    };
    return <div className="verifier-run-profile">{back}
      <div className="panel" role="status">{demo ? 'Switch to Live to inspect a persisted verification run.' :
        messages[snapshot.status]}</div>
    </div>;
  }
  const {criteria, findings, tests} = evidence;
  const evidenceItems = [...evidence.evidence, ...list(run.evidence)];
  const currentStage = events.findLast(event => event.category === 'lifecycle');
  const relatedProps = {run, related, lineage, runHref};
  const eventProps = {events, live, more:snapshot.more, busy, loadMore};
  const testReferences = evidenceItems.filter(item => ['test', 'native'].includes(item.type)).length;
  const objectiveProps = {criteria, tests, findings, onInspect:openSection};
  const checklist=run.checklist??{
    revision:run.revision,current:run.current,state:run.state,worker_stale:run.worker_stale,
    report_state:run.outcome?'recorded':terminal?'not-recorded':'pending',
    report_prepared:events.some(event=>event.kind==='report_prepared'),
    criterion_in_progress:criteria.findLast(item=>item.status==='running')?.id,
    criteria,
  };
  const Heading = primaryHeading ? 'h1' : 'h2';
  return <article className="verifier-run-profile" aria-label="Verification run">
    <header className="vr-header">
      <div className="vr-header-meta">{back}<span className="vr-freshness">
        {snapshot.status === 'error' ? 'Refresh failed · last recorded state' :
          'Refreshed ' + when(snapshot.refreshedAt, true)}
      </span><Status value={run.outcome ?? run.operational_status ?? run.state}/></div>
      <Heading ref={title} tabIndex={primaryHeading ? -1 : undefined}>{run.title ?? run.task_id}</Heading>
      <div className="vr-run-subtitle">
        <span>{run.purpose==='custody'?'Git custody only':run.purpose==='completion'?'Pre-PR completion check':
          run.diagnostic?'Diagnostic reverification':'Independent candidate verification'}</span>
        <span>{run.trigger ? label(run.trigger) : 'Trigger unknown'}</span>
        {run.project_name && <span>{run.project_name}{run.subproject_name ? ' / ' + run.subproject_name : ''}</span>}
        <a className="text-button" href={taskHref(run.task_id)}>Open Task <ArrowRight size={14} aria-hidden="true"/></a>
      </div>
      <div className="vr-header-meta"><span className="vr-muted">Run <CopyValue value={run.id}/></span>
        {run.worker_id && <span className="vr-muted">Worker <code>{run.worker_id}</code></span>}
        {run.current === false && stateKey(run.outcome ?? run.state) !== 'superseded' && <Status value="superseded"/>}
      </div>
      {live && run.operational_status!=='report-pending' && (run.stage || currentStage) && <p className="vr-current-stage"><CircleDot size={15} aria-hidden="true"/>
        {run.activity ?? eventLabels[run.stage ?? currentStage.kind] ?? label(run.stage ?? currentStage.kind)}</p>}
      {(run.continuation_blocker ?? run.blocker ?? run.queue_reason ?? run.interruption_reason) && <p className="notice">
        <CircleAlert size={16} aria-hidden="true"/>{run.continuation_blocker ?? run.blocker ?? run.queue_reason ?? (run.interruption_reason==='model_unavailable'?'This Codex account cannot use the selected Verifier model. Choose an available model before retrying.':label(run.interruption_reason))}</p>}
      <RunActions key={run.id} run={run} headers={headers} runHref={runHref} refresh={loadMore}/>
    </header>
    <SummaryMetrics run={run} criteria={criteria} findings={findings}/>
    <nav className="vr-nav" ref={nav} aria-label="Verification run sections">
      {sections.map(name => <button key={name} type="button" id={name==='Overview'?'intelligence-verifier-overview':undefined}
        aria-current={name === section ? 'true' : undefined}
        onClick={() => openSection(name)}>{name}</button>)}
    </nav>
    {terminal && !events.length && <p className="notice">Historical run · Detailed execution telemetry is unavailable.</p>}
    {objectiveFilter && <div className="vr-inline">
      <span>Objective <code>{objectiveFilter}</code></span>
      <button className="text-button" type="button" onClick={() => openSection(section)}>Clear objective filter</button>
    </div>}
    {section === 'Overview' && <>
      <VerifierChecklist checklist={checklist} stale={snapshot.status==='error'}/>
      <AssessmentSummary run={run} criteria={criteria} findings={findings} terminal={terminal}
        lineage={lineage} onFindings={() => openSection('Findings')}/>
      <VerifierIntelligence key={run.id} run={run} related={related} headers={headers} section={section} runHref={runHref}
        onInspect={() => openSection('Evidence')}/>
      <Events {...eventProps} preview onShowAll={() => openSection('Timeline')}/>
      <RelatedRuns {...relatedProps}/>
      <RunIdentity run={run} events={events} lineage={lineage}/>
      <RunTiming run={run} events={events}/>
    </>}
    {section === 'Objectives' && <Objectives {...objectiveProps}/>}
    {section === 'Timeline' && <Events {...eventProps}/>}
    {section === 'Findings' && <Findings findings={objectiveFilter ? findings.filter(item => item.objective_id === objectiveFilter) : findings}
      runHref={runHref}/>}
    {section === 'Tests' && <Tests tests={objectiveFilter ? tests.filter(item => (item.criterion_id ?? item.objective_id) === objectiveFilter) : tests}
      citations={testReferences} onSelectEvidence={() => openSection('Evidence')}/>}
    {section === 'Logs' && <Events {...eventProps} isLog/>}
    {section === 'Evidence' && <Section title="Evidence references">
      <EvidenceRows items={evidenceItems} defaultSource="Independent Verifier report"/>
    </Section>}
    {section === 'Related runs' && <RelatedRuns {...relatedProps}/>}
    {['Findings','Evidence','Related runs'].includes(section) &&
      <VerifierIntelligence key={run.id} run={run} related={related} headers={headers} section={section} runHref={runHref}
        onInspect={() => openSection('Evidence')}
        renderFindings={items => <Findings findings={objectiveFilter ? items.filter(item=>item.objective_id===objectiveFilter) : items} runHref={runHref}/>}/>}
  </article>;
}

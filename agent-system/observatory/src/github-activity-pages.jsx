import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EngineeringTerm, PullIntelligence } from './command-intelligence.jsx';
import {
  Activity, ArrowLeft, ArrowUpRight, CircleAlert, CheckCircle2, CircleX, Clock3, GitMerge, GitPullRequest, Workflow
} from 'lucide-react';
import {
  activityGroup, activityHref, activityId, activityState, githubItemHref, pullRepositoryTotals, runRepositoryTotal, searchActivity
} from './github-activity.mjs';
import { RunFailureInvestigation } from './failure-investigation.jsx';
import { failedRun as investigationFailed } from './failure-investigation.mjs';
import { CIExecutionIntelligence } from './execution-intelligence.jsx';
import { CIControls } from './ci-controls.jsx';
import { taskHref } from './task-workspace.mjs';
import { ExactValue, OperationalSections, OperationsSearch } from './operations-controls.jsx';
import { ciRunLinksForPull, indexRepositoryTaskReferences, tasksForActivity, workflowWindow } from './operations-evidence.mjs';

const EMPTY = [];
const text = value => value === null || value === undefined || value === '' ? 'Unavailable' : String(value);
const stamp = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Unavailable';
const label = value => String(value || 'Unavailable').replaceAll('_', ' ');
const branch = value => value?.ref || 'Unavailable';
const sha = value => <ExactValue value={value?.sha}/>;
const repoFromUrl = url => url?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\//)?.[1];
const pullSections = [['summary','Summary'], ['changes','Changes'], ['reviews','Reviews'], ['work','Related work'], ['identity','Technical details']];
const emptyFilters = { query: '', state: '', group: '', oldest: false, trigger: '' };
const actor = value => typeof value === 'string' ? value : value?.login;
const entityName = kind => kind === 'pulls' ? 'Pull requests' : 'CI runs';
const activeRun = value => ['in_progress', 'queued', 'waiting', 'pending', 'requested'].includes(value);
const failedRun = value => ['failure', 'timed_out', 'startup_failure', 'action_required'].includes(value);
function duration(start, end) {
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return 'Unavailable';
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export function GitHubActivityList({ kind, group, filters = emptyFilters, setFilters, ui, ci, tasks = EMPTY, summaries, records }) {
  const { Metric, Panel, Rise, Status } = ui;
  const items = group?.items ?? EMPTY;
  const pr = kind === 'pulls';
  const repository = ui.repository ?? repoFromUrl(items.find(row => row.url)?.url);
  const taskReferences = useMemo(() => indexRepositoryTaskReferences(tasks, summaries, records, repository),
    [tasks, summaries, records, repository]);
  const triggers = useMemo(() => [...new Set(items.map(item => item.event).filter(Boolean))].sort(), [items]);
  const states = useMemo(() => [...new Set(items.map(item => activityState(kind, item)).filter(Boolean))].sort(), [items, kind]);
  const groups = useMemo(() => [...new Set(items.map(item => activityGroup(kind, item)).filter(Boolean))].sort(), [items, kind]);
  const rows = useMemo(() => searchActivity(kind, items, filters), [items, kind, filters]);
  const recentKnown = group && group.status !== 'unavailable';
  const countRecent = check => recentKnown
    ? items.filter(item => check(activityState(kind, item))).length.toLocaleString() : '—';
  const showTotal = value => Number.isSafeInteger(value) ? value.toLocaleString() : '—';
  const pullTotals = pullRepositoryTotals(group);
  const runTotal = runRepositoryTotal(group);
  const repoMeta = pr && pullTotals?.stale || group?.status === 'stale'
    ? 'Cached repository count' : 'Repository-wide GitHub count';
  const recentMeta = recentKnown ? 'Among the latest ' + items.length + ' runs' : 'Recent results unavailable';
  const stats = pr
    ? [['All pull requests', showTotal(pullTotals?.total), GitPullRequest, repoMeta],
      ['Open pull requests', showTotal(pullTotals?.open), Activity, repoMeta],
      ['Merged pull requests', showTotal(pullTotals?.merged), GitMerge, repoMeta],
      ['Closed without merge', showTotal(pullTotals?.closed), CircleX, repoMeta]]
    : [['All workflow runs', showTotal(runTotal), Workflow, repoMeta], ['Recent active runs', countRecent(activeRun), Clock3, recentMeta],
      ['Recent passed runs', countRecent(x => x === 'success'), CheckCircle2, recentMeta],
      ['Recent failed runs', countRecent(failedRun), CircleX, recentMeta]];
  const update = (key, value) => setFilters({ ...filters, [key]: value });
  const filtering = Boolean(filters.query || filters.state || filters.group || filters.oldest || filters.sort && filters.sort!=='newest' || filters.trigger || (filters.review && filters.review !== 'any'));

  return <div className="ops-repository-view">
    <div className="metrics github-activity-metrics">{stats.map(([name, value, Icon, meta], index) =>
      <Metric key={name} name={name} value={value} Icon={Icon} index={index} meta={meta}/>)}</div>
    <Rise><Panel title={entityName(kind)} right={<span className="panel-meta">{rows.length} of {items.length} recent results</span>}>
      {pr && !pullTotals && <p className="low">Repository totals are unavailable{group?.totals?.reason ? ' · ' + group.totals.reason : ''}.</p>}
      {pr && pullTotals && <p className="low">{pullTotals.stale ? 'Cached repository totals' : 'Repository totals'} · {stamp(pullTotals.observedAt)}</p>}
      <p className="low ops-result-scope">{repository ?? 'Repository unavailable'}{recentKnown && ' · Filters search the latest ' + items.length + ' observed records.'}</p>
      {group?.status === 'stale' && <p className="notice">Cached · Last successful refresh {stamp(group.observed_at)} · {group.reason}</p>}
      <div className="form github-activity-filters">
        <OperationsSearch label="Search" value={filters.query ?? ''} onChange={value => update('query', value)}
          placeholder={pr ? 'Title, number, author or branch' : 'Run, workflow, PR or revision'}/>
        <label>Status <select value={filters.state} onChange={event => update('state', event.target.value)}>
          <option value="">All statuses</option>{states.map(state => <option key={state} value={state}>{label(state)}</option>)}
        </select></label>
        <label>{pr ? 'Base branch' : 'Workflow'} <select value={filters.group} onChange={event => update('group', event.target.value)}>
          <option value="">{pr ? 'All branches' : 'All workflows'}</option>{groups.map(value => <option key={value}>{value}</option>)}
        </select></label>
        {pr && <label>Review requests <select value={filters.review??'any'} onChange={event => update('review', event.target.value)}>
          <option value="any">Any review status</option><option value="requested">Review requested</option>
          <option value="none">No outstanding requests</option><option value="unknown">Review requests unavailable</option>
        </select></label>}
        {!pr && triggers.length > 0 && <label>Trigger <select value={filters.trigger ?? ''} onChange={event => update('trigger', event.target.value)}>
          <option value="">All triggers</option>{triggers.map(value => <option key={value} value={value}>{label(value)}</option>)}
        </select></label>}
        {pr ? <label>Order <select value={filters.sort||'newest'} onChange={event=>update('sort',event.target.value)}>
          <option value="updated">Recently updated</option><option value="newest">Newest first</option><option value="oldest">Oldest first</option>
        </select></label> : <label>Order <select value={filters.oldest ? 'old' : 'new'} onChange={event => update('oldest', event.target.value === 'old')}>
          <option value="new">Newest first</option><option value="old">Oldest first</option>
        </select></label>}
      </div>
      {filtering && <button className="quiet-button" type="button" onClick={() => setFilters(emptyFilters)}>Reset filters</button>}
      {!rows.length && <p className="low">{group?.status === 'unavailable' ? group.reason
        : !group ? 'GitHub activity is available on the connected private Site.' : 'No results match the current filters.'}</p>}
      <ul className="github-activity-list">
        {rows.map(row => {
          const id = activityId(kind, row);
          const title = row.title || row.workflow || row.label || 'Untitled';
          const linkedTasks = tasksForActivity(taskReferences, kind, id, row.pull_requests);
          const prList = row.pull_requests?.map(value => '#' + (value.number ?? value)).join(', ');
          const metadata = pr
            ? [id && '#' + id, row.author && '@' + row.author, row.head_ref, row.base_ref && 'into ' + row.base_ref, row.draft && 'Draft']
            : ['Run ' + (row.run_number ?? id), row.workflow || row.label, row.branch, label(row.event), row.attempt && 'Attempt ' + row.attempt,
              prList && 'PR ' + prList];
          const body = <><div className="github-row-copy"><strong>{title}</strong>
            <small>{metadata.filter(Boolean).join(' · ')}</small>
            <small className="ops-entity-context">{linkedTasks.length ? linkedTasks.map(task => task.title).join(' · ') : 'No Task association observed'}</small></div>
            <Status value={activityState(kind, row) || 'unavailable'}/>
            <div><time title="Created" dateTime={row.created_at || undefined}>{stamp(row.created_at)}</time>
              {row.updated_at && row.updated_at !== row.created_at && <small className="low">Updated {stamp(row.updated_at)}</small>}</div>
            <ArrowUpRight size={16} aria-hidden="true"/></>;
          return <li key={id ?? row.url}>
            {id ? <a className="github-activity-row" href={activityHref(kind, id)}>{body}</a>
              : <div className="github-activity-row">{body}</div>}
          </li>;
        })}
      </ul>
    </Panel></Rise>
    {!pr && ci && <CIControls {...ci} repository={repository} Panel={Panel} Rise={Rise}/>}
  </div>;
}

function Facts({ fields }) {
  return <dl className="github-facts">{fields.map(([name, value]) => <div key={name}>
    <dt>{name}</dt><dd>{value ?? 'Unavailable'}</dd>
  </div>)}</dl>;
}

function names(list) {
  return Array.isArray(list) ? list.map(entry => entry?.name || actor(entry)).filter(Boolean).join(', ') || 'None' : 'Unavailable';
}

function SectionCoverage({ status, observedAt, reason }) {
  if (!status || status === 'available') return null;
  return <p className="low">{status === 'stale' ? 'Cached' : label(status)}
    {observedAt && ' · Last successful refresh ' + stamp(observedAt)}{reason && ' · ' + reason}</p>;
}

function PullDetails({ detail, Panel, Rise, Status, section, relatedTasks, relatedRuns, repository, intelligence }) {
  return <>
    <OperationalSections label="Pull request sections" selected={section}
      sections={pullSections.map(([key, name]) => [key, name, activityHref('pulls', detail.number, { section: key })])}/>
    {section === 'identity' && <Rise><Panel title="Pull request details" right={<Status value={detail.merged ? 'merged' : detail.state || 'unavailable'}/>}>
      <Facts fields={[
        ['Author', text(actor(detail.author))], ['Draft', typeof detail.draft === 'boolean' ? detail.draft ? 'Yes' : 'No' : 'Unavailable'],
        ['PR number', detail.number], ['Opened', stamp(detail.created_at)], ['Updated', stamp(detail.updated_at)],
        ['Closed', stamp(detail.closed_at)], ['Merged', stamp(detail.merged_at)],
        ['Base branch', branch(detail.base)], ['Base revision', sha(detail.base)],
        ['Head branch', branch(detail.head)], ['Head revision', sha(detail.head)],
        ['Merge revision', detail.merge_commit_sha ? <><ExactValue value={detail.merge_commit_sha}/>
          {' '}<a href={'#commits/'+detail.merge_commit_sha}>Inspect merge commit</a></> : 'Unavailable'],
        ['Assignees', names(detail.assignees)], ['Requested reviewers', names(detail.requested_reviewers)],
        ['Requested teams', names(detail.requested_teams)], ['Labels', names(detail.labels)],
        ['Milestone', text(detail.milestone?.title ?? detail.milestone)],
        ['Maintainer edits', typeof detail.maintainer_can_modify === 'boolean' ? detail.maintainer_can_modify ? 'Allowed' : 'Disabled' : 'Unavailable']
      ]}/>
    </Panel></Rise>}
    {section === 'summary' && <div className="ops-pr-summary">
    <Rise><Panel title="Change summary"><Facts fields={[
      ['Changed files', detail.changed_files], ['Additions', detail.additions], ['Deletions', detail.deletions],
      ['Commits', detail.commits], ['Comments', detail.comments], ['Review comments', detail.review_comments]
    ]}/></Panel></Rise>
    <Rise><Panel title="Description">{detail.body ? <p className="github-description">{detail.body}</p> :
      <p className="low">No description was returned by GitHub.</p>}
      {detail.body_truncated && <p className="low">Full description available on GitHub.</p>}</Panel></Rise>
    {intelligence}
    </div>}
    {section === 'changes' && <><Rise><Panel title="Changed files">
      <SectionCoverage status={detail.files_status} observedAt={detail.files_observed_at} reason={detail.files_reason}/>
      {detail.files_truncated && <p className="low">Showing a bounded file list. Open the pull request on GitHub for all files.</p>}
      {!detail.files?.length && <p className="low">{detail.files_status === 'available' ? 'No changed files were returned.' : 'Changed-file details are unavailable.'}</p>}
      <ul className="github-meta-list">{(detail.files ?? []).map(file => <li key={file.path}>
        <div><strong className="mono">{file.path}</strong>{file.previous_path && <small>From {file.previous_path}</small>}</div>
        <small>{label(file.status)} · +{text(file.additions)} / −{text(file.deletions)}</small>
      </li>)}</ul>
    </Panel></Rise>
    <Rise><Panel title="Commits">
      <SectionCoverage status={detail.commits_status} observedAt={detail.commits_observed_at} reason={detail.commits_reason}/>
      {detail.commits_truncated && <p className="low">Showing a bounded list. Open the pull request on GitHub for all commits.</p>}
      {!detail.commit_items?.length ? <p className="low">Individual commit observations are unavailable.</p> :
        <ul className="ops-related-links">{detail.commit_items.map(commit => <li key={commit.revision}>
          <a className="mono" href={'#commits/'+commit.revision+'?pr='+detail.number}>{commit.revision}</a>
          <ExactValue value={commit.revision}/><time dateTime={commit.committed_at || undefined}>{stamp(commit.committed_at)}</time>
          {repository && <a href={'https://github.com/' + repository + '/commit/' + commit.revision} target="_blank" rel="noreferrer">Open commit on GitHub</a>}
        </li>)}</ul>}
    </Panel></Rise></>}
    {section === 'reviews' && <Rise><Panel title="Submitted reviews">
      <SectionCoverage status={detail.reviews_status} observedAt={detail.reviews_observed_at} reason={detail.reviews_reason}/>
      {detail.reviews_truncated && <p className="low">Showing a bounded review list. Open the pull request on GitHub for all reviews.</p>}
      {!detail.reviews?.length && <p className="low">{detail.reviews_status === 'available' ? 'No submitted reviews were returned.' : 'Review details are unavailable.'}</p>}
      <ul className="github-meta-list">{(detail.reviews ?? []).map(review => <li key={review.id}>
        <div><strong>{text(actor(review.author))}</strong><small>{stamp(review.submitted_at)}</small></div>
        <Status value={review.state?.toLowerCase() || 'unavailable'}/>
      </li>)}</ul>
    </Panel></Rise>}
    {section === 'work' && <Rise><Panel title="Related engineering work">
      <TaskRelations tasks={relatedTasks}/>
      <h3>Candidate CI runs</h3>
      {relatedRuns.length ? <ul className="ops-related-links">{relatedRuns.map(run => <li key={run.id}>
        <a href={activityHref('runs', run.id)}>{run.title || run.workflow || 'Run ' + run.id}</a>
        <Status value={activityState('runs', run)}/>
      </li>)}</ul> : <p className="low">No run in the loaded GitHub window is linked to this pull request and its current head.</p>}
    </Panel></Rise>}
  </>;
}

function TaskRelations({ tasks }) {
  return tasks.length ? <ul className="ops-related-links" aria-label="Related Tasks">{tasks.map(task => <li key={task.id}>
    <a href={taskHref(task.id)}>{task.title}</a><small>{task.id}</small>
  </li>)}</ul> : <p className="low">No Task association is recorded in the loaded evidence.</p>;
}

function WorkflowJobs({ detail, jobId, Status }) {
  const selection = useRef(null);
  const window = useMemo(() => workflowWindow(detail), [detail]);
  const jobs = detail.jobs ?? EMPTY;
  const firstFailure = jobs.find(job => failedRun(job.conclusion));
  const inspected = jobs.find(job => job.id === jobId) ?? firstFailure ?? jobs[0];
  useEffect(() => {
    if (!jobId) return;
    let reveal;
    const afterRoute = requestAnimationFrame(() => {
      reveal = requestAnimationFrame(() => {
        selection.current?.focus({ preventScroll: true });
        selection.current?.scrollIntoView({ block: 'nearest' });
      });
    });
    return () => { cancelAnimationFrame(afterRoute); cancelAnimationFrame(reveal); };
  }, [jobId]);
  if (!jobs.length) return <p className="low">Job details are unavailable.</p>;
  const timed = new Map(window.jobs.map(job => [job.id, job]));
  const elapsedMs = (window.to ?? 0) - (window.from ?? 0);
  return <div className="ops-workflow">
    <div className="ops-workflow-list">
      <div className="ops-split-caption low">
        <span>{window.from === null ? 'Timing unavailable' : new Date(window.from).toISOString()}</span>
        {elapsedMs > 0 && <span>+{duration(new Date(window.from).toISOString(), new Date(window.to).toISOString())}</span>}
      </div>
      <p className="low">Observed job timing shares a time axis. GitHub’s projection does not include dependency edges.</p>
      <ul aria-label="Workflow jobs">{jobs.map(job => {
        const row = timed.get(job.id);
        const interval = row?.end != null && elapsedMs > 0;
        const title = job.name || 'Job ' + job.id;
        return <li key={job.id}>
          <a className="ops-job-link" aria-label={'Inspect job ' + title} aria-current={job.id === inspected?.id ? 'true' : undefined}
            href={activityHref('runs', detail.id, { job: job.id })}>
            <strong>{title}</strong><Status value={job.conclusion || job.status || 'unavailable'}/>
            <small>{duration(job.started_at, job.completed_at)}</small>
            {elapsedMs > 0 && <span className="ops-job-track" data-failed={failedRun(job.conclusion)} aria-hidden="true">
              {row && <i style={{
                left: (100 * (row.start - window.from) / elapsedMs) + '%',
                width: interval ? (100 * (row.end - row.start) / elapsedMs) + '%' : '2px',
              }}/>}
            </span>}
          </a>
        </li>;
      })}</ul>
    </div>
    {inspected && <section className="ops-job-inspector" aria-label="Job inspector">
      {jobId && inspected.id !== jobId && <p className="notice">The requested job is outside the available job window.</p>}
      <h3 ref={selection} tabIndex={-1}>{inspected.name || 'Job ' + inspected.id}</h3>
      <Status value={inspected.conclusion || inspected.status || 'unavailable'}/>
      <Facts fields={[
        ['Job ID', inspected.id], ['Started', stamp(inspected.started_at)],
        ['Completed', stamp(inspected.completed_at)], ['Observed duration', duration(inspected.started_at, inspected.completed_at)],
        ...(inspected.runner_name ? [['Runner', inspected.runner_name]] : []),
      ]}/>
      <p><a href={inspected.url || detail.url + '/job/' + inspected.id} target="_blank" rel="noreferrer">Open full job and logs on GitHub <ArrowUpRight size={14} aria-hidden="true"/></a></p>
      {inspected.steps_truncated && <p className="low">Open this job on GitHub for the full step list.</p>}
      {!inspected.steps?.length && <p className="low">No step observations were returned for this job.</p>}
      {inspected.steps?.length > 0 && <ol className="github-steps" aria-label="Job steps">{inspected.steps.map(step =>
        <li key={step.number} className={failedRun(step.conclusion) ? 'ops-failure-step' : undefined}>
          <div><strong>{step.number}. {step.name}</strong><small>{stamp(step.started_at)} → {stamp(step.completed_at)}</small></div>
          <Status value={step.conclusion || step.status || 'unavailable'}/>
          <small>{duration(step.started_at, step.completed_at)}</small>
        </li>)}</ol>}
    </section>}
  </div>;
}

function RunDetails({ detail, jobId, Panel, Rise, Status, controls, relatedTasks, providerUrl }) {
  const { queueMs } = useMemo(() => workflowWindow(detail), [detail]);
  const observed = detail.jobs?.length ?? 0;
  const failed = detail.jobs?.filter(job => failedRun(job.conclusion)).length ?? 0;
  return <>
    <Rise><Panel title="Jobs and steps" right={<span className="panel-meta">{observed}{Number.isSafeInteger(detail.total_jobs) ? ' of ' + detail.total_jobs : ''} shown</span>}>
      <dl className="ops-stats">
        <div><dt>Failed jobs in view</dt><dd>{observed ? failed : 'Unavailable'}</dd></div>
        <div><dt>Queue before first start</dt><dd>{queueMs === null ? 'Unavailable' : Math.floor(queueMs / 1000) + ' s'}</dd></div>
        <div><dt>Start to final run update</dt><dd>{detail.status === 'completed' ? duration(detail.started_at, detail.updated_at) : 'In progress or unavailable'}</dd></div>
      </dl>
      {detail.jobs_stale && <p className="low">Cached job data · {stamp(detail.jobs_observed_at)}</p>}
      {detail.jobs_truncated && <p className="low">This window contains the first set of jobs. Open the run on GitHub for the full job list.</p>}
      <WorkflowJobs detail={detail.url ? detail : { ...detail, url: providerUrl || githubItemHref('runs', detail.id) }} jobId={jobId} Status={Status}/>
      {controls}
    </Panel></Rise>
    <Rise><Panel title="Run details" right={<Status value={detail.conclusion || detail.status || detail.state || 'unavailable'}/>}>
      <Facts fields={[
        ['Workflow', detail.name], ['Trigger', detail.event], ['Actor', actor(detail.actor ?? detail.author)],
        ['Run ID', detail.id], ['Run number', detail.run_number], ['Attempt', detail.attempt], ['Status', label(detail.status)],
        ['Conclusion', label(detail.conclusion)], ['Branch', branch(detail.head)], ['Head revision', sha(detail.head)],
        ['Created', stamp(detail.created_at)], ['Started', stamp(detail.started_at)], ['Updated', stamp(detail.updated_at)],
        ['Workflow path', detail.path], ['Associated pull requests', Array.isArray(detail.pull_requests)
          ? detail.pull_requests.length ? detail.pull_requests.map(pr => <a key={pr.number ?? pr} href={activityHref('pulls', pr.number ?? pr)}>#{pr.number ?? pr} </a>) : 'None'
          : 'Unavailable']
      ]}/>
      <h3>Related Tasks</h3><TaskRelations tasks={relatedTasks}/>
    </Panel></Rise>
  </>;
}

export function GitHubActivityDetails(props) {
  return <ActivityDetails key={props.kind + ':' + props.id} {...props}/>;
}

function ActivityDetails({ kind, id, job, section = 'summary', group, headers, live, ui, investigation, runs, tasks = EMPTY, summaries }) {
  const { Panel, Rise, Status } = ui;
  const summary = group?.items?.find(row => activityId(kind, row) === id);
  const [response, setResponse] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [refreshIssue, setRefreshIssue] = useState('');
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    setPending(true);
    setRefreshIssue('');
    async function readDetails() {
      try {
        const result = await fetch('/api/github/' + kind + '/' + id, {
          cache: 'no-store', headers, signal: controller.signal
        });
        const data = await result.json();
        if (!controller.signal.aborted) {
          if (result.ok && data.detail) setResponse(data);
          else setRefreshIssue(data.reason || data.error || 'GitHub details are temporarily unavailable.');
        }
      } catch {
        if (!controller.signal.aborted) setRefreshIssue('GitHub details are temporarily unavailable.');
      } finally {
        if (!controller.signal.aborted) setPending(false);
      }
    }
    readDetails();
    return () => controller.abort();
  }, [kind, id, headers, live, refresh]);
  const detail = live ? response?.detail : null;
  const providerUrl = detail?.url || summary?.url || (ui.repository ? githubItemHref(kind, id, ui.repository) : null);
  const repository = ui.repository || repoFromUrl(providerUrl);
  const taskReferences = useMemo(() => indexRepositoryTaskReferences(tasks, summaries, investigation?.records, repository),
    [tasks, summaries, investigation?.records, repository]);
  const relatedTasks = tasksForActivity(taskReferences, kind, id, detail?.pull_requests ?? summary?.pull_requests);
  const relatedRuns = detail?.kind === 'pull' ? ciRunLinksForPull(runs?.items ?? investigation?.github?.ci?.items, detail) : EMPTY;
  const runFailed = detail?.kind === 'run' && investigationFailed(detail);
  const failedJob = detail?.jobs?.find(item => failedRun(item.conclusion));
  const failedStep = failedJob?.steps?.find(item => failedRun(item.conclusion));
  const displayTitle = detail?.title || summary?.title;
  const title = displayTitle ? (kind === 'pulls' ? '#' + id + ' · ' : '') + displayTitle
    : (kind === 'pulls' ? 'Pull request #' : 'CI run ') + id;
  return <div className="ops-repository-view ops-repository-detail">
    <div className="github-detail-actions">
      <a className="back" href={activityHref(kind)}><ArrowLeft size={15}/> {entityName(kind)}</a>
      <div className="ops-heading-actions">
        {detail?.kind === 'run' && detail.status === 'completed' && detail.workflow_id && detail.head?.sha &&
          <button type="button" className={runFailed ? 'primary-button' : 'quiet-button'} onClick={() => {
            const target = document.getElementById('ci-execution-intelligence');
            target?.querySelector('h3')?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: 'start' });
          }}>Investigate run</button>}
        {live && <button className="quiet-button" type="button" aria-disabled={pending} onClick={() => {
          if (!pending) setRefresh(value => value + 1);
        }}>Refresh details</button>}
        {providerUrl && <a className={runFailed ? 'quiet-button' : 'primary-button'} href={providerUrl} target="_blank" rel="noreferrer">Open on GitHub <ArrowUpRight size={16}/></a>}
      </div>
    </div>
    <Rise><Panel title={title} right={(detail || summary) && <Status value={activityState(kind, detail ?? summary) || 'unavailable'}/>}>
      {(repository || detail) && <p className="low">{[
        repository, detail?.kind === 'pull' && branch(detail.head) + ' → ' + branch(detail.base),
        detail?.kind === 'run' && [branch(detail.head), detail.event, 'Attempt ' + detail.attempt].filter(Boolean).join(' · '),
        detail?.updated_at && 'Updated ' + stamp(detail.updated_at),
      ].filter(Boolean).join(' · ')}</p>}
      <p className="low" role="status">{!live ? 'Detailed GitHub data is available in Live mode on the private Site.'
        : pending ? detail ? 'Refreshing GitHub details…' : 'Loading GitHub details…'
        : response ? <>{response.status === 'stale' ? 'Cached · ' : ''}{response.observed_at ? 'Last successful refresh ' + stamp(response.observed_at) : ''}{response.reason && ' ' + response.reason}</> : null}</p>
      {refreshIssue && <p className="notice" role="alert">{refreshIssue}{detail && ' Showing the previous observation.'}</p>}
      {runFailed && <div className="ops-failure-note">
        <strong><CircleAlert size={15} aria-hidden="true"/> {label(detail.conclusion || detail.status)}</strong>
        {failedJob ? <p><a href={activityHref('runs', detail.id, { job: failedJob.id })}>
          Inspect failed job · {failedJob.name || failedJob.id}
        </a>{failedStep && ' · Step ' + failedStep.number + ' ' + failedStep.name}</p> :
          <p>No failed job is identified in the available job observations.</p>}
        {relatedTasks.length > 0 && <TaskRelations tasks={relatedTasks}/>}
      </div>}
    </Panel></Rise>
    {detail?.kind === 'run' && <EngineeringTerm value={detail.conclusion}/>}
    {detail?.kind === 'pull' && <PullDetails detail={detail} Panel={Panel} Rise={Rise} Status={Status}
      section={section} repository={repository} relatedTasks={relatedTasks} relatedRuns={relatedRuns}
      intelligence={<PullIntelligence detail={detail} headers={headers} Panel={Panel}
        isCurrent={response?.status==='available'||response?.status==='partial'}/>}/>}
    {detail?.kind === 'run' && <RunDetails detail={detail} jobId={job} Panel={Panel} Rise={Rise} Status={Status}
      relatedTasks={relatedTasks} providerUrl={providerUrl}
      controls={<CIControls key={detail.id + ':' + detail.attempt} run={detail}
        headers={headers} live={live} repository={repository}/>}/>}
    {detail?.kind === 'run' && detail.status === 'completed' && !investigationFailed(detail) && <Rise><Panel title="Run logs">
      <CIExecutionIntelligence key={detail.id + ':' + detail.attempt} run={detail} headers={headers} canDiagnose={false}/>
    </Panel></Rise>}
    {detail?.kind === 'run' && investigation && <RunFailureInvestigation key={detail.id + ':' + detail.attempt}
      run={detail} headers={headers} ui={ui} {...investigation}/>}
  </div>;
}

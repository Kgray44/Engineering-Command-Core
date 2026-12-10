import React, {useState} from 'react';
import {Activity, CircleCheck, CircleX, Clock3, GitPullRequest, ListChecks, Wrench} from 'lucide-react';
import {amount, elapsed, proportion} from './verifier-dashboard-data.mjs';

function timed(value) {
  return Number.isFinite(value) ? elapsed(value) : '—';
}

export function VerifierMetrics({metrics, onOutcome}) {
  const cards = [
    ['Total verifications', amount(metrics?.total), 'Runs in the selected period', ListChecks, ''],
    ['Pass rate', proportion(metrics?.pass_rate), metrics?.pass_sample ?
      amount(metrics.pass_sample) + ' decided runs' : 'No decided runs in range', CircleCheck, 'passed'],
    ['Average duration', timed(metrics?.average_duration_ms), timingSample(metrics?.duration_sample), Clock3],
    ['Currently running', amount(metrics?.running), 'Runs in the selected period', Activity, 'active'],
    ['Blocking findings', amount(metrics?.blocking_findings), 'Recorded independent findings', CircleX],
    ['Repair success', proportion(metrics?.repair_success_rate), metrics?.repair_sample ?
      amount(metrics.repair_sample) + ' repair sequences' : 'No independently confirmed sample', Wrench],
  ];
  return <section className="verifier-metrics" aria-label="Verification statistics">
    {cards.map(([name, value, detail, Icon, outcome]) => {
      const content = <><div className="metric-top">{name}<Icon size={16} aria-hidden="true"/></div>
        <strong>{value}</strong><small>{detail}</small><span className="metric-rule" aria-hidden="true"/></>;
      return outcome === undefined ?
        <div className="metric verifier-metric" key={name}>{content}</div> :
        <button type="button" className="metric verifier-metric" key={name}
          onClick={() => onOutcome(outcome)} aria-label={name + ' ' + value + ', filter verification history'}>
          {content}
        </button>;
    })}
  </section>;
}

function timingSample(n) {
  return Number.isFinite(n) && n > 0 ? amount(n) + (n === 1 ? ' measured run' : ' measured runs') : 'No measured durations';
}

const outcomes = [
  ['passed', 'Passed'], ['failed', 'Failed'], ['blocked', 'Blocked'], ['other', 'Other'],
];

const counts = day => outcomes.map(([key, label]) => label + ' ' + amount(day[key])).join(', ');

function dateLabel(day) {
  if (typeof day.date === 'string' && /^\d{4}$/.test(day.date)) return day.date;
  const date = new Date(typeof day.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day.date) ?
    day.date + 'T00:00:00Z' : day.date);
  return Number.isFinite(date.valueOf()) ? date.toLocaleDateString(undefined, {
    timeZone:'UTC', month:'short',
    ...(/^\d{4}-\d{2}$/.test(day.date) ? {year:'numeric'} : {day:'numeric'}),
    ...(day.date?.includes?.('T') ? {hour:'numeric'} : {}),
  }) : 'Date unreported';
}

export function VerifierActivityChart({activity, rangeLabel}) {
  const [point, setPoint] = useState(null);
  const rows = Array.isArray(activity) ? activity : [];
  const sample = rows.reduce((sum, day) => sum + (day.total ?? 0), 0);
  const largest = Math.max(1, ...rows.map(day => day.total ?? 0));
  const selected = rows.find(day => day.date === point);
  const chartStyle = {'--verification-days': Math.max(rows.length, 1)};
  return <section className="panel verifier-activity" aria-labelledby="verifier-activity-heading">
    <header className="panel-heading verifier-section-header">
      <div><h2 id="verifier-activity-heading">Verification activity</h2>
        <p>{activity == null ? 'Waiting for recorded activity' :
          amount(sample) + (sample === 1 ? ' recorded run' : ' recorded runs') + ' · Date and time in UTC'}</p></div>
      <span>{rangeLabel}</span>
    </header>
    {rows.length && sample > 0 ? <>
      <div className="verifier-chart-scroll">
        <div className="verifier-chart-bars" style={chartStyle} data-density={rows.length <= 3 ? 'sparse' : undefined}>
          {rows.map((day, index) => {
            const label = dateLabel(day);
            return <button key={day.date} type="button" className="verifier-chart-point" title={label + ' UTC · ' + counts(day)}
              aria-label={label + ' UTC, ' + amount(day.total) + ' runs, ' + counts(day)}
              aria-pressed={point === day.date} onClick={() => setPoint(previous => previous === day.date ? null : day.date)}>
              <span className="verifier-chart-stack" aria-hidden="true">
                {outcomes.map(([key]) => day[key] > 0 && <span className={'verifier-bar-' + key} key={key}
                  style={{blockSize:(100 * day[key] / largest) + '%'}}/>)}
              </span>
              <span className="verifier-chart-label" aria-hidden="true">{(rows.length <= 10 ||
                index % Math.ceil(rows.length / 8) === 0 || index === rows.length - 1) ? label : ''}</span>
            </button>;
          })}
        </div>
      </div>
      <ul className="verifier-chart-legend" aria-label="Activity series">
        {outcomes.map(([key, label]) => <li key={key}><span className={'verifier-bar-' + key}/>{label}</li>)}
      </ul>
      {selected && <p className="verifier-chart-selection" role="status">{dateLabel(selected)} UTC · {counts(selected)}</p>}
    </> : <p className="verifier-empty">{activity == null ? 'Activity is unavailable.' :
      'No verification activity was recorded in this period.'}</p>}
  </section>;
}

function Breakdown({title, data}) {
  const rows = Array.isArray(data) ? data : [];
  const max = Math.max(1, ...rows.map(row => row.count ?? 0));
  return <div className="verifier-breakdown">
    <h3>{title}</h3>
    {rows.length ? <ul>{rows.map((row, index) => <li key={row.label + ':' + index}>
      <span>{row.label}</span><strong>{amount(row.count)}</strong>
      {Number.isFinite(row.count) && <span aria-hidden="true" className="verifier-breakdown-track">
        <span style={{inlineSize:(100 * row.count / max) + '%'}}/>
      </span>}
    </li>)}</ul> : <p>{data == null ? 'Unavailable' : 'No recorded activity'}</p>}
  </div>;
}

function TimingTrends({activity}) {
  const [series, setSeries] = useState('duration');
  const value = series === 'duration' ? 'average_duration_ms' : 'average_queue_ms';
  const samples = series === 'duration' ? 'duration_sample' : 'queue_sample';
  const observed = activity.reduce((sum, day) => sum + (day[samples] ?? 0), 0);
  const max = Math.max(1, ...activity.map(day => day[value] ?? 0));
  return <details className="verifier-timing-trend">
    <summary>Execution and queue timing by period</summary>
    <div className="verifier-timing-controls" aria-label="Timing trend">
      <button type="button" className="quiet-button" aria-pressed={series === 'duration'}
        onClick={() => setSeries('duration')}>Execution duration</button>
      <button type="button" className="quiet-button" aria-pressed={series === 'queue'}
        onClick={() => setSeries('queue')}>Queue wait</button>
      <span>{amount(observed)} measured samples</span>
    </div>
    {observed > 0 ? <div className="verifier-table-scroll">
      <table>
        <caption className="verifier-visually-hidden">{series === 'duration' ? 'Execution duration' : 'Queue wait'} by UTC period</caption>
        <thead><tr><th scope="col">UTC period</th><th scope="col">Average</th><th scope="col">Samples</th></tr></thead>
        <tbody>{activity.map(day => <tr key={day.date}>
          <th scope="row">{dateLabel(day)}</th>
          <td><div className="verifier-timing-value">
            <span>{timed(day[value])}</span>
            {Number.isFinite(day[value]) && <span aria-hidden="true" className="verifier-breakdown-track">
              <span style={{inlineSize:(100 * day[value] / max) + '%'}}/>
            </span>}
          </div></td>
          <td>{amount(day[samples])}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p>No measured intervals in this range.</p>}
  </details>;
}

export function VerifierAnalytics({metrics, charts, definitions}) {
  const facts = [
    ['Queued requests', amount(metrics?.queued), 'Requests in range awaiting execution'],
    ['Completed runs', amount(metrics?.completed), 'Terminal runs in range'],
    ['Passed runs', amount(metrics?.passed), 'Independent pass'],
    ['Failed runs', amount(metrics?.failed), 'Repair required or rejected'],
    ['Blocked or inconclusive', amount(metrics?.blocked), 'Cases without a verification decision'],
    ['Interrupted runs', amount(metrics?.interrupted), 'Runs with an interrupted execution'],
    ['First-attempt pass', proportion(metrics?.first_pass_rate), amount(metrics?.first_pass_sample) + ' lineages'],
    ['Eventual pass', proportion(metrics?.eventual_pass_rate), amount(metrics?.eventual_pass_sample) + ' lineages'],
    ['Median duration', timed(metrics?.median_duration_ms), timingSample(metrics?.duration_sample)],
    ['95th percentile duration', timed(metrics?.p95_duration_ms), 'Nearest rank · ' + timingSample(metrics?.duration_sample)],
    ['Average queue time', timed(metrics?.average_queue_ms), amount(metrics?.queue_sample) + ' measured waits'],
    ['Total execution time', timed(metrics?.total_execution_ms), timingSample(metrics?.duration_sample)],
    ['Nonblocking findings', amount(metrics?.nonblocking_findings), amount(metrics?.advisory_sample) + ' reports with advisory data'],
    ['Input tokens', amount(metrics?.input_tokens), amount(metrics?.input_token_sample) + ' measured runs'],
    ['Output tokens', amount(metrics?.output_tokens), amount(metrics?.output_token_sample) + ' measured runs'],
    ['Tasks requiring repair', amount(metrics?.repair_tasks), 'Tasks with a repair disposition'],
    ['Average attempts', Number.isFinite(metrics?.average_attempts) ?
      metrics.average_attempts.toLocaleString(undefined, {maximumFractionDigits:2}) : '—', 'Per candidate lineage'],
    ['Candidate-ready to pass', timed(metrics?.average_candidate_to_pass_ms),
      amount(metrics?.candidate_to_pass_sample) + ' measured runs'],
  ];
  return <details className="panel verifier-analytics">
    <summary><GitPullRequest size={18} aria-hidden="true"/> Verification analytics</summary>
    <p>{definitions?.pass_rate ?? 'Pass rate uses decided runs.'} {definitions?.duration ??
      'Queue and execution time are measured separately.'}</p>
    {definitions?.lineage && <p>{definitions.lineage}</p>}
    <dl className="verifier-analytics-facts">
      {facts.map(([name, value, detail]) => <div key={name}>
        <dt>{name}</dt><dd>{value}<small>{detail}</small></dd>
      </div>)}
    </dl>
    <div className="verifier-breakdowns">
      <Breakdown title="Findings by severity" data={charts?.severity}/>
      <Breakdown title="Findings by category" data={charts?.categories}/>
      <Breakdown title="Repair outcomes" data={charts?.repair}/>
      <Breakdown title="Verification by Project" data={charts?.projects}/>
      <Breakdown title="Verification by Subproject" data={charts?.subprojects}/>
      <Breakdown title="Recorded runs by worker" data={charts?.workers}/>
    </div>
    {charts?.activity?.length > 0 && <TimingTrends activity={charts.activity}/>}
  </details>;
}

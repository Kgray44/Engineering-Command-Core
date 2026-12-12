import { executionText } from './execution-ci-evidence.mjs';

export { analyzeCI, buildLogExcerpts, searchLogs } from './execution-ci-evidence.mjs';

const taskRef = id => ({id: 'task-' + id, label: 'Task ' + id, href: '#tasks/' + encodeURIComponent(id)});
const reviewRef = id => ({id: 'review-' + id, label: 'Independent Verifier report', href: '#verifier/run/' + encodeURIComponent(id)});
const atTime = date => typeof date === 'string' && Number.isFinite(Date.parse(date));
const datum = (id, label, href) => ({id, label, href});
const runnable = new Set(['admitted', 'queued', 'scheduled', 'running', 'pausing', 'verifying']);
const storageErrors = new Set(['storage_guard_timeout', 'storage_reserve_denied', 'storage_guard_unavailable']);

function assessStall(state, pulse, attempt, landedCI, lastActivity, observedAt, blockers) {
  if (landedCI && !['passed','failed','blocked','cancelled','superseded'].includes(landedCI.state ?? landedCI.status)) {
    return {state:'awaiting_ci', next:'Check the required GitHub jobs for the landed revision.'};
  }
  if (blockers.length) return {state:'awaiting_dependency', next:'Review the recorded prerequisite or external blocker.'};
  if (!runnable.has(state) || state === 'verifying') return {state:'unknown', next:'Review the current Task and verification state.'};
  if (storageErrors.has(pulse?.state)) return {state:'resource_contention', next:'Read the assigned worker’s latest storage admission result.'};
  if (['lease', 'time_limit'].includes(attempt?.failure_kind)) return {state:'potentially_stalled', next:'Reconcile the expired attempt and its possible side effects.'};
  if (!pulse?.seen_at) return {state:'missing_telemetry', next:'Check whether an eligible worker has published a pulse.'};
  if (pulse.fresh === false) return {state:'worker_offline', next:'Check whether the last reporting worker is reachable.'};
  if (attempt?.state === 'running' && pulse.state === 'busy' && atTime(lastActivity) && atTime(observedAt) &&
      Date.parse(observedAt) - Date.parse(lastActivity) >= 8 * 60_000) {
    return {state:'potentially_stalled', next:'Inspect the last meaningful activity and worker output before changing the run.'};
  }
  return {state:'unknown', next:state === 'running' ? 'Review the next recorded milestone or candidate.' : 'Wait for the existing dispatch checks.'};
}

export function summarizeExecution({task, lifecycle, attempts = [], events = [], pulse = null, reviews = [], landedCI = null,
  telemetry = [], prerequisites = [], observedAt = null}) {
  const evidence = [taskRef(task.id)];
  const relevant = events.filter(item => atTime(item.at) && !['heartbeat', 'worker_pulse', 'addenda_take'].includes(item.kind));
  const timeline = [...relevant, ...telemetry.filter(item => atTime(item.at))]
    .sort((a, b) => a.at.localeCompare(b.at) || String(a.operation_id ?? a.id).localeCompare(String(b.operation_id ?? b.id)));
  const unique = new Map();
  for (const event of timeline) {
    const key = event.operation_id ?? event.id;
    if (key && !unique.has(key)) unique.set(key, event);
  }
  const milestones = [...unique.values()].slice(-16).map(item => {
    const id = executionText(item.operation_id ?? item.id, 100);
    const ref = 'event-' + id;
    const category = item.reported === true ? 'trace:' : 'audit:';
    evidence.push(datum(ref, 'Open timeline record for ' + executionText(item.kind,100).replaceAll('_',' '),
      evidence[0].href + '?event=' + encodeURIComponent(category + id)));
    return {kind: executionText(item.kind, 100), at: item.at, ref, reported: item.reported === true};
  });
  const attempt = [...attempts].sort((a, b) => (a.attempt_number ?? 0) - (b.attempt_number ?? 0)).at(-1) ?? null;
  const matching = reviews.filter(item => item.attempt_id === attempt?.id && item.revision === attempt?.candidate_revision &&
    item.state === 'passed' && (item.snapshot?.purpose??'full')==='full').sort((a, b) => b.updated_at - a.updated_at)[0];
  const verified = matching ? {revision:matching.revision, at:new Date(matching.updated_at).toISOString(), ref:'review-' + matching.id} : null;
  if (matching) evidence.push(reviewRef(matching.id));
  const blockers = prerequisites.filter(item => item.blocked).map(item => executionText(item.label, 220));
  if (attempt?.failure && !runnable.has(lifecycle.state)) blockers.push(executionText(attempt.failure, 300));
  const stalled = assessStall(lifecycle.state, pulse, attempt, landedCI, milestones.at(-1)?.at ?? attempt?.started_at, observedAt,
    prerequisites.some(item => item.blocked) ? blockers : []);
  if (attempts.filter(item => item.state === 'failed' || item.state === 'orphaned').length >= 2 && stalled.state === 'unknown') {
    stalled.state = 'repeated_unsuccessful_execution';
    stalled.next = 'Compare the latest unsuccessful attempts before retrying.';
  }
  return {state: lifecycle.state, advisory: true, current_attempt: attempt && {id:attempt.id, state: attempt.state,
    candidate_revision: attempt.candidate_revision ?? null, started_at: attempt.started_at ?? null},
    milestones, independent_verification: verified, blockers, worker: pulse, stall: stalled, evidence,
    unverified: !verified, next: stalled.next, observed_at: observedAt};
}

const overlap = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
export function detectConflicts(task, others) {
  const result = [];
  for (const other of others) {
    if (other.id === task.id || !runnable.has(other.state)) continue;
    const paths = (task.paths ?? []).filter(a => (other.paths ?? []).some(b => overlap(a, b)));
    const dependencies = (task.dependencies ?? []).filter(id => (other.dependencies ?? []).includes(id));
    const sameProject = Boolean(task.project_id && task.project_id === other.project_id);
    if (!paths.length && !dependencies.length && !sameProject) continue;
    result.push({task_id: other.id, status: paths.length ? 'confirmed' : 'suspected', paths, dependencies,
      reason: paths.length ? 'Declared source paths overlap.' : dependencies.length ? 'Both Tasks reference a shared dependency.' :
        'Both active Tasks belong to the same project.', next: 'Review the concurrent scope and agree who will edit shared areas.',
      ref: taskRef(other.id)});
  }
  return result.sort((a, b) => Number(b.status === 'confirmed') - Number(a.status === 'confirmed') ||
    a.task_id.localeCompare(b.task_id)).slice(0, 10);
}

export function detectRepairLoop(attempts) {
  const groups = new Map();
  for (const attempt of attempts) {
    if (!attempt.signature || !attempt.id) continue;
    const prior = groups.get(attempt.signature) ?? new Map();
    prior.set(attempt.id, attempt);
    groups.set(attempt.signature, prior);
  }
  return [...groups].filter(([, group]) => group.size >= 2).map(([signature, group]) => {
    const outcomes = [...group.values()];
    const approaches = outcomes.map(item => item.approach?.trim().toLowerCase()).filter(Boolean);
    const trees = outcomes.map(item => item.tree).filter(Boolean);
    return {signature, attempt_ids:[...group.keys()], revisions:[...new Set(outcomes.map(item => item.revision).filter(Boolean))],
      repeated_approach: new Set(approaches).size < approaches.length || new Set(trees).size < trees.length,
      distinct_observed_trees: new Set(trees).size,
      next: 'Inspect the earliest shared failure and choose a diagnostic that distinguishes it from the previous attempts.'};
  });
}

export function buildRepair({review, task, attempt, history = [], lessons = []}) {
  if (review?.state !== 'repair-required' || review.task_id !== task.id || review.attempt_id !== attempt?.id ||
      review.revision !== attempt.candidate_revision || !Array.isArray(review.report?.criteria)) return null;
  const reportRef = reviewRef(review.id);
  const findings = review.report.criteria.map(item => ({id:item.id, status:item.status, finding:executionText(item.finding, 1200),
    treatment: item.status === 'failed' && item.repair ? executionText(item.repair, 1200) : null,
    ref: 'finding-' + item.id}));
  const knownPaths = [...new Set(review.report.criteria.flatMap(item => (item.evidence ?? []).map(proof => proof.path))
    .filter(path => typeof path === 'string' && /^[\w./@ -]{1,240}$/.test(path) && !path.startsWith('/') && !path.split('/').includes('..')))];
  return {advisory:true, task_id:task.id, source: {review_id:review.id, attempt_id:attempt.id,
    candidate_revision:review.revision, report_digest:review.report_digest ?? null},
    objective:'Address the independent findings within the authorized Task scope.',
    findings, affected_paths:knownPaths, previous_attempts:history, lessons,
    constraints: {criteria:task.acceptance?.criteria ?? [], non_goals:task.non_goals ?? [],
      verification: 'Submit the exact repaired candidate for fresh independent verification.'},
    evidence:[taskRef(task.id), reportRef, ...findings.map(item => datum(item.ref, 'Criterion ' + item.id, reportRef.href))]};
}

export function prepareContext({task, notes = [], unresolved = [], verification = [], observedWorkerTokens = null}) {
  const binding = {task, unresolved, verification};
  const known = new Set();
  const compact = notes.filter(note => {
    const key = JSON.stringify([note.ref, note.text]);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  const size = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  return {binding, notes:compact, advisory:true, measurement: {original_bytes:size({binding, notes}),
    prepared_bytes:size({binding, notes:compact}), observed_worker_tokens:Number.isSafeInteger(observedWorkerTokens) ? observedWorkerTokens : null}};
}

const bounded = text => typeof text === 'string' && text.length > 0 && text.length <= 600;
export const diagnosisCategories = ['product_defect','test_defect','infrastructure_failure','dependency_failure',
  'environment_configuration','resource_contention','timeout','suspected_intermittency','unknown'];

export function validateAdvice(value, evidence, findings = [], knownPaths = []) {
  const known = new Set(evidence.map(item => item.id));
  const findingIds = new Set(findings.map(item => item.id));
  const treated = new Set();
  const pathTokens = /\b(?:[\w@.-]+\/)+[\w.-]+\.[a-z0-9]{1,10}\b/gi;
  const safe = input => {
    const s = executionText(input, 600);
    return bounded(input) && bounded(s) && !/\[(?:url withheld|withheld untrusted content|credential withheld|value withheld|redacted)\]/.test(s) &&
      [...s.matchAll(pathTokens)].every(([path])=>knownPaths.includes(path)) &&
      !/\b(?:confirmed root cause|conclusively flaky|verification passed|approval granted)\b/i.test(s);
  };
  const safeRefs = refs => Array.isArray(refs) && refs.length <= 12 && new Set(refs).size === refs.length && refs.every(ref => known.has(ref));
  const lines = values => Array.isArray(values) && values.length <= 12 && values.every(safe);
  const referenced = items => Array.isArray(items) && items.length <= 12 && items.every(item => item &&
    safe(item.text) && safeRefs(item.refs) && item.refs.length);
  if (!value || !safe(value.summary) || !referenced(value.observations) || !referenced(value.hypotheses) ||
      !lines(value.next_checks) || !lines(value.limitations) || !Array.isArray(value.treatments) ||
      value.treatments.length > 20 || !value.treatments.every(item => {
        if (!item || !findingIds.has(item.finding_id) || treated.has(item.finding_id) || !safe(item.text) || !safeRefs(item.refs)) return false;
        treated.add(item.finding_id);
        return true;
      }) || (value.classification && !diagnosisCategories.includes(value.classification))) return null;
  const items = list => list.map(item => ({text:executionText(item.text, 600), refs:item.refs}));
  return {summary:executionText(value.summary, 600), observations:items(value.observations), hypotheses:items(value.hypotheses),
    next_checks:value.next_checks.map(item => executionText(item, 600)), limitations:value.limitations.map(item => executionText(item, 600)),
    treatments:value.treatments.map(item => ({finding_id:item.finding_id,text:executionText(item.text, 600),refs:item.refs})),
    classification:value.classification ?? 'unknown'};
}

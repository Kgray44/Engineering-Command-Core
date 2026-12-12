import { isRevision } from './github.mjs';

const list = value => Array.isArray(value) ? value : [];
const byId = items => new Map(list(items).filter(item=>item.id).map(item=>[item.id,item]));
const unique = values => [...new Set(values)];
const plain = value => typeof value === 'string' ? value : null;
const measured = value => Number.isFinite(value) && value >= 0 ? value : null;
const ceiling = 60;
const compareId = (a,b) => String(a).localeCompare(String(b));

export function verificationIdentity(scope, run) {
  if (!scope?.applicationId || !scope.owner || !scope.namespace || !run?.id || !run.task_id || !run.attempt_id ||
      scope.repository !== run.repository || !isRevision(run.revision)) return null;
  return {application:scope.applicationId, repository:scope.repository, namespace:scope.namespace,
    task:run.task_id, run:run.id, attempt:run.attempt_id, revision:run.revision,
    tree:isRevision(run.tree) ? run.tree : null, report:run.report_digest ?? null,
    state:run.state, outcome:run.outcome ?? null, current:run.current === true};
}

export function verificationCoverage(run) {
  const criteria = list(run.criteria);
  const results = {passed:[], failed:[], blocked:[], unexercised:[], unavailable:[]};
  for (const criterion of criteria) {
    const status = criterion.status;
    if (['passed','failed','blocked'].includes(status)) results[status].push(criterion.id);
    else results.unexercised.push(criterion.id);
    if (!list(criterion.evidence).length) results.unavailable.push(criterion.id);
  }
  return {...results, declared:criteria.length, reportRecorded:Boolean(run.report_digest),
    testsRecorded:list(run.tests).length};
}

export function groupFindings(findings, interpretations = []) {
  const remaining = new Set(list(findings));
  const originals = byId(findings);
  const groups = [];
  for (const interpretation of interpretations) {
    const members = interpretation.findingIds.map(id=>originals.get(id));
    if (!members.length || !members.every(item=>remaining.has(item)) ||
        new Set(members).size!==members.length) continue;
    groups.push({...interpretation, findings:members, advisory:true});
    members.forEach(item=>remaining.delete(item));
  }
  const objectives = new Map();
  for (const finding of remaining) {
    const key = finding.objective_id ?? Symbol();
    if (!objectives.has(key)) objectives.set(key,[]);
    objectives.get(key).push(finding);
  }
  return [...groups,...[...objectives.values()].map(members=>({
    kind:members.length > 1 ? 'related-behavior' : 'independent',
    label:members.length > 1 ? 'Same recorded objective' : 'Individual finding',
    findings:members, advisory:true,
  }))];
}

function criterionDefinition(item) {
  if (!item) return null;
  const description = item.description ?? item.title ?? null;
  if (!description) return null;
  return JSON.stringify([description,item.method ?? null,item.command ?? null,item.required_evidence ?? null,
    item.expected ?? null,item.requirement ?? null,item.oracle ?? null,item.negative_check ?? null]);
}

function evidenceKey(item) {
  return JSON.stringify([item.type ?? item.kind ?? null,item.path ?? item.reference ?? null,item.objective_id ?? null,
    item.detail ?? item.summary ?? null]);
}

function evidenceDelta(before, after) {
  const a = new Set(before.map(evidenceKey)), b = new Set(after.map(evidenceKey));
  return {previousOnly:before.filter(item=>!b.has(evidenceKey(item))),
    currentOnly:after.filter(item=>!a.has(evidenceKey(item)))};
}

function comparableTests(run) {
  const tests = new Map();
  for (const item of list(run.tests)) {
    if (!item.suite) continue;
    const key = JSON.stringify([item.suite,item.criterion_id ?? item.objective_id ?? null,
      item.command ?? item.label ?? null]);
    const result = {id:item.id, suite:item.suite, status:item.status ?? item.outcome ?? null,
      exit_code:item.exit_code ?? null, duration_ms:measured(item.duration_ms), counts:item.counts ?? null};
    tests.set(key,tests.has(key) ? null : result);
  }
  return tests;
}

export function compareVerificationRuns(before, after) {
  if (!before || !after || before.id === after.id || before.repository !== after.repository ||
      before.task_id !== after.task_id || (before.requested_at != null && after.requested_at != null && before.requested_at > after.requested_at) || !isRevision(before.revision) || !isRevision(after.revision)) {
    return {compatible:false, reason:'Select an earlier verification run from the same Task and repository.'};
  }
  const oldCriteria = byId(before.criteria), newCriteria = byId(after.criteria);
  const oldFindings = byId(before.findings), newFindings = byId(after.findings);
  const sameCriterion = new Set();
  const criteria = unique([...oldCriteria.keys(),...newCriteria.keys()]).sort(compareId).map(id=>{
    const old = oldCriteria.get(id), next = newCriteria.get(id);
    const signature = criterionDefinition(old);
    const comparable = Boolean(signature && signature === criterionDefinition(next));
    if (comparable) sameCriterion.add(id);
    return {id, before:old?.status ?? null, after:next?.status ?? null, comparable,
      change:!old ? 'added' : !next ? 'removed' : !comparable ? 'definition-changed' :
        old.status === next.status ? 'unchanged' : 'status-changed',
      evidence:evidenceDelta(list(old?.evidence),list(next?.evidence))};
  });
  const linkedPass = after.prior_review_id === before.id && !after.diagnostic && Boolean(after.report_digest);
  const findings = unique([...oldFindings.keys(),...newFindings.keys()]).sort(compareId).map(id=>{
    const old = oldFindings.get(id), next = newFindings.get(id);
    const objective = next?.objective_id ?? old?.objective_id;
    const sameScope = sameCriterion.has(objective) && (!old || old.objective_id === objective) && (!next || next.objective_id === objective);
    const priorPass = before.report_digest && oldCriteria.get(objective)?.status === 'passed';
    const resolution = !next && sameScope && linkedPass && ['failed','blocked'].includes(old?.status) &&
      newCriteria.get(objective)?.status === 'passed';
    const change = !old ? (sameScope && priorPass && next.status === 'failed' ? 'potential-regression' : 'new-finding') :
      !next ? resolution ? 'resolved' : 'not-reproduced' :
      !sameScope ? 'incomparable' : old.status === next.status ? 'persisting' : 'status-changed';
    return {id, objective, change, before:old ?? null, after:next ?? null,
      earlierObjective:oldCriteria.get(objective)?.status ?? null, selectedObjective:newCriteria.get(objective)?.status ?? null};
  });
  const oldTests = comparableTests(before), nextTests = comparableTests(after);
  const tests = unique([...oldTests.keys(),...nextTests.keys()]).sort(compareId).map(key=>{
    const old = oldTests.get(key), next = nextTests.get(key);
    const objective = JSON.parse(key)[1];
    return {before:old ?? null, after:next ?? null,
      comparable:Boolean(old && next && (!objective || sameCriterion.has(objective))), suite:JSON.parse(key)[0]};
  });
  const evidence = evidenceDelta(list(before.evidence),list(after.evidence));
  return {compatible:true, comparableObjectives:sameCriterion.size, sameCandidate:before.revision===after.revision,
    before:{id:before.id, attempt:before.attempt_id, revision:before.revision, state:before.state,outcome:before.outcome},
    after:{id:after.id, attempt:after.attempt_id, revision:after.revision, state:after.state,outcome:after.outcome},
    findings, criteria, tests, evidence};
}

export function completionFacts(review, {task,engine,deliveries = [],landedCI} = {}) {
  const latest = list(engine?.attempts).at(-1);
  const exact = attempt => attempt?.id===review.attempt_id && attempt.candidate_revision===review.revision;
  const attempt = list(engine?.attempts).find(exact);
  const run = deliveries.find(item=>item.task_attempt_id===review.attempt_id && item.head_sha===review.revision);
  const merged = run && ['merged','deployed'].includes(run.state) && isRevision(run.evidence?.merged_sha);
  const currentCandidate = exact(latest);
  const deploymentRefs = list(engine?.links).filter(item=>item.kind==='deployment' && typeof item.uri==='string' &&
    (item.revision===review.revision || (merged && item.revision===run.evidence.merged_sha)))
    .slice(0,10).map(({uri,revision})=>({uri,revision}));
  const workflowEvidence = new Map();
  const workflows = run?.evidence?.observed_head===review.revision ? list(run.evidence.workflows) : [];
  for (const item of [...list(run?.workflow_history),...workflows]) {
    if (item.head_sha!==review.revision || item.same_repository===false) continue;
    const key = item.run_id+':'+item.attempt;
    if (workflowEvidence.get(key)?.status==='completed' && item.status!=='completed') continue;
    workflowEvidence.set(key,item);
  }
  const repairs = list(engine?.verifier_repairs).slice(-20).map(item=>({
    review_id:item.review_id, revision:item.revision, recorded_at:item.recorded_at ?? null,
  }));
  return {
    taskState:engine?.state ?? null,
    candidate:{revision:review.revision, recorded:Boolean(attempt), current:currentCandidate, state:attempt?.state ?? null,
      changedPaths:list(attempt?.changed_paths).slice(0,ceiling)},
    independent:{review_id:review.id, outcome:review.outcome, coverage:verificationCoverage(review)},
    deploymentRefs,
    repairHistory:repairs,
    delivery:run ? {
      id:run.id, state:run.state, pr_number:run.pr_number ?? null, revision:run.head_sha,
      publication:run.publication?.status ?? null,
      candidateCI:[...workflowEvidence.values()].slice(-ceiling).map(item=>({
        id:item.run_id, attempt:item.attempt ?? null, name:plain(item.name), status:plain(item.status), conclusion:plain(item.conclusion),
      })),
      landedCI:landedCI?.integration_id===run.id ? {state:landedCI.state, revision:landedCI.head} : null,
      merge:merged ? {revision:run.evidence.merged_sha, at:run.evidence.merged_at ?? null} : null,
      deployment:merged && run.state === 'deployed' ? {state:run.state, revision:run.evidence.merged_sha} : null,
    } : null,
    ownerAcceptance:{state:currentCandidate ? task?.owner_acceptance ?? 'unavailable' : 'unavailable',
      at:currentCandidate && task?.owner_acceptance==='accepted' ? engine.accepted_at ?? null : null},
  };
}

import { cachedGitHubDetail } from './github-cache.mjs';
import { githubReader, isRevision } from './github.mjs';
import { githubStepLog } from './github-step-logs.mjs';
import { readLandedCIReceipts } from './landed-ci-receipts.mjs';
import { readTaskRows, storedTaskPrerequisites, taskAttemptRecord } from './task-engine.mjs';
import { taskTokenRows } from '../src/task-engine-client.mjs';
import { operationId } from './proposal-controls.mjs';
import { analyzeCI, executionText, searchLogs } from './execution-ci-evidence.mjs';
import { buildRepair, detectConflicts, detectRepairLoop, prepareContext, summarizeExecution } from './execution-intelligence.mjs';
import { searchEngineeringLessons } from './engineering-memory.mjs';

const positive = value => Number.isSafeInteger(value) && value > 0;
const taskID = value => operationId.test(String(value ?? '').replace(/^task_/,'')) && String(value).startsWith('task_');
const failureStates = new Set(['failure','timed_out','startup_failure','action_required','cancelled']);
const queryDB = db => (sql,...args) => db.prepare(sql).bind(...args);
const parse = value => JSON.parse(value);
const manifest = (id,label,href) => ({id,label,href});
const taskRef = id => '#tasks/' + id;
const reviewRef = id => '#verifier/run/' + id;
const repoPath = /^[\w.@/-]{1,220}$/;
const phaseName = input => String(input ?? '').replaceAll('_',' ');
const ciVersion = '2026-03-10';

export function validCISubject(body) {
  return positive(body.run_id) && positive(body.attempt) && positive(body.workflow_id) && isRevision(body.revision);
}

async function currentRun(fetcher,token,scope,subject,signal) {
  if (!token) return null;
  const deadline = AbortSignal.timeout(4500);
  const reader = githubReader(fetcher,signal ? AbortSignal.any([signal,deadline]) : deadline,token,Date.now,null,0,scope.repository);
  try {
    const {data} = await reader.get('/actions/runs/' + subject.run_id,256*1024);
    if (data.id !== subject.run_id || data.repository?.full_name !== scope.repository) return null;
    return data.run_attempt === subject.attempt && data.workflow_id === subject.workflow_id &&
      data.head_sha === subject.revision && data.status === 'completed';
  } catch { return null; }
}

async function ciCandidate(db,scope,subject) {
  const {results}=await queryDB(db)([
    'SELECT p.task_id,p.engine FROM proposals p WHERE p.owner_id=? AND p.namespace=? AND p.engine IS NOT NULL',
    "AND json_extract(p.record,'$.repository')=? AND EXISTS (SELECT 1 FROM json_each(p.engine,'$.ci_source_repair.jobs') j",
    "WHERE json_extract(j.value,'$.run_id')=? AND json_extract(j.value,'$.run_attempt')=? AND json_extract(j.value,'$.workflow_id')=?) LIMIT 2",
  ].join(' '),scope.owner,scope.namespace,scope.repository,subject.run_id,subject.attempt,subject.workflow_id).all();
  if (results.length!==1) return null;
  const {ci_source_repair:repair,attempts=[]}=parse(results[0].engine);
  const matching=attempts.filter(item=>item.candidate_revision===subject.revision);
  const history=matching.length===1?matching[0]:null;
  if (!history || repair.revision!==subject.revision) return null;
  return {revision:history.candidate_revision,head_sha:subject.revision,task_id:results[0].task_id,attempt_id:history.id,
    run_id:subject.run_id,run_attempt:subject.attempt,workflow_id:subject.workflow_id};
}

function sampleTargets(run, question) {
  const search = typeof question === 'string' && question.length > 0;
  const words = new Set((question?.toLowerCase().match(/\w{4,}/g) ?? []).filter(word=>!['where','what','when','which','were','that','from','actually','cause'].includes(word)));
  return run.jobs.flatMap(job=>(job.steps ?? []).flatMap(step=>{
    if (step.status !== 'completed' || ['skipped','cancelled'].includes(step.conclusion)) return [];
    const label = (String(step.name) + ' ' + String(job.name)).toLowerCase();
    const direct = [...words].filter(word=>label.includes(word)).length;
    const checkout = /checkout|check out/i.test(step.name ?? '');
    const score = (failureStates.has(step.conclusion)?5:0) + direct * (search?8:1) +
      (checkout?4:0) + (search && /test|run|init/i.test(step.name ?? '')?2:0);
    return score ? [{job,step,score,checkout}] : [];
  })).sort((a,b)=>b.score-a.score||a.step.number-b.step.number||a.job.id-b.job.id).slice(0,6);
}

export async function readExecutionCI({db,scope,fetcher,token,subject,question,signal,now=Date.now(),current=currentRun}) {
  const detail=await cachedGitHubDetail(db,fetcher,token,'runs',subject.run_id,now,scope.repository);
  const run=detail.detail;
  const shell=analyzeCI({repository:scope.repository,subject,run});
  if (shell.state!=='READY') return shell;
  if (!failureStates.has(run.conclusion) && !question) return {state:'NOT_ELIGIBLE'};
  if (detail.status==='stale' || run.jobs_stale) return {...shell,state:'SOURCE_UNAVAILABLE', missing_evidence:[...shell.missing_evidence,'Current run or job data']};
  const jobs=run.jobs ?? [];
  const targets=sampleTargets({...run,jobs},question);
  const logs=await Promise.all(targets.map(({job,step,checkout})=>githubStepLog({fetcher,token,repository:scope.repository,
    signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(6200)]) : AbortSignal.timeout(6200),
    apiVersion:ciVersion,paths:[], job:{head_sha:run.head.sha,workflow_id:run.workflow_id,run_id:run.id,
      attempt:run.attempt,job_id:job.id},step,excerptOptions:{query:question, checkout}})));
  const fresh=logs.some(item=>item.status==='observed') ? await current(fetcher,token,scope,subject,signal) : null;
  if (fresh===false) return {state:'STALE'};
  const candidate=await ciCandidate(db,scope,subject);
  const analysis=analyzeCI({repository:scope.repository,subject,run,logs:fresh===true?logs:[],candidate});
  analysis.source.detail_observed_at=detail.observed_at ?? null;
  if (fresh===true) {
    const checked=[...new Set(logs.flatMap(log=>log.checkout_revision ?? []))];
    analysis.source.checked_out_revision=checked.length===1 ? checked[0] : null;
    analysis.source.checkout_observations=logs.filter(log=>log.checkout_revision).map(log=>({
      revision:log.checkout_revision, job_id:log.job_id, step_number:log.step_number, href:analysis.source.href,
    }));
    if (checked.length===1) analysis.missing_evidence=analysis.missing_evidence.filter(item=>item!=='Actual checked-out revision');
    if (checked.length>1) analysis.missing_evidence.push('Checkout observations disagree across jobs');
  }
  const lessonScope = analysis.groups.filter(group=>group.failures.some(item=>item.symptom)).slice(0,3);
  const lessons=lessonScope.length ? (await searchEngineeringLessons({db,scope,query:lessonScope.map(x=>x.signature).join(' '),limit:3,now})
    .catch(()=>({lessons:[]}))).lessons : [];
  const output=question ? searchLogs(analysis,question) : analysis;
  return {...output, lessons, log_scope:{selected:targets.length, observed:fresh===true?analysis.observed_log_count:0}};
}

function extractScope(row) {
  const task=parse(row.record);
  const engine=parse(row.engine);
  const paths=(task.requirements ?? []).flatMap(ref=>{
    if (ref.kind!=='file' || typeof ref.uri!=='string') return [];
    const prefix='https://github.com/' + task.repository + '/blob/';
    if (!ref.uri.startsWith(prefix)) return repoPath.test(ref.uri)?[ref.uri]:[];
    const [,revision,path]=/^([^/]+)\/(.+)$/.exec(ref.uri.slice(prefix.length)) ?? [];
    return isRevision(revision) && repoPath.test(path)?[path]:[];
  });
  const repairPaths=(engine.ci_source_repair?.paths ?? []).filter(path=>typeof path==='string' && repoPath.test(path));
  return {id:row.task_id, title:executionText(task.title,140), project_id:row.project_id, state:engine.state,
    paths:[...new Set([...paths,...repairPaths])].filter(path=>!path.startsWith('/')&&!path.split('/').includes('..')).slice(0,24),
    dependencies:task.prerequisites?.task_ids ?? []};
}

const eligibleStates=['admitted','scheduled','queued','running','pausing','verifying'];
const fullReview = review => (review.snapshot?.purpose ?? 'full')==='full';
function repairHistory(reviews,events) {
  const receipts=new Map(events.filter(event=>event.review_id).map(event=>[event.review_id,event]));
  return reviews.filter(review=>fullReview(review) && review.state==='repair-required' && review.report?.criteria).map(review=>{
    const failed=review.report.criteria.filter(item=>item.status==='failed');
    const signature=failed.map(item=>item.id+': '+executionText(item.finding,160).toLowerCase().replace(/\b\d+\b/g,'#')).sort().join(' | ').slice(0,200);
    const receipt=receipts.get(review.id);
    return {id:review.attempt_id,revision:review.revision,tree:review.report.tree,signature,
      approach:receipt ? executionText(receipt.feedback,300) : null,review_id:review.id};
  });
}

function relatedLessons(lessons) {
  return lessons.map(lesson=>({id:lesson.id,signature:lesson.signature,status:lesson.status,
    resolution:lesson.resolution,applicability:lesson.applicability,applicability_note:lesson.applicability_note,
    evidence:lesson.evidence.slice(0,2).map(({id,href,revision})=>({id,href,revision}))}));
}

const bindTaskRows = (db,scope,...fields)=>queryDB(db)([
  'SELECT task_id,record,engine,project_id,version FROM proposals WHERE owner_id=? AND namespace=?',
  "AND json_extract(record,'$.repository')=? AND engine IS NOT NULL " + fields[0],
].join(' '),scope.owner,scope.namespace,scope.repository,...fields.slice(1));

export async function readExecutionTask({db,scope,taskId,reviewId,now=Date.now()}) {
  if (!taskID(taskId)) return {state:'SOURCE_UNAVAILABLE'};
  const row=await bindTaskRows(db,scope,'AND task_id=?',taskId).first();
  if (!row) return {state:'SOURCE_UNAVAILABLE'};
  const task=parse(row.record);
  const lifecycle=parse(row.engine);
  const q=queryDB(db);
  const [receipts,pulse,storedTelemetry,verifier,concurrent,landed,dependencies,project]=await Promise.all([
    q("SELECT event FROM task_engine_events WHERE owner_id=? AND namespace=? AND task_id=? AND COALESCE(json_extract(event,'$.kind'),'') NOT IN ('heartbeat','worker_pulse') ORDER BY version DESC LIMIT 80",
      scope.owner,scope.namespace,taskId).all(),
    lifecycle.attempts?.at(-1)?.worker_id ? q('SELECT seen_at,state,last_error FROM task_worker_liveness WHERE owner_id=? AND namespace=? AND worker_id=?',
      scope.owner,scope.namespace,lifecycle.attempts.at(-1).worker_id).first() : null,
    q('SELECT payload FROM task_telemetry WHERE owner_id=? AND namespace=? AND task_id=?',scope.owner,scope.namespace,taskId).first(),
    q([
      'SELECT id,task_id,task_version,attempt_id,revision,state,report,report_digest,updated_at,snapshot',
      'FROM verifier_reviews WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND cancelled_at IS NULL',
      "AND state IN ('passed','repair-required','rejected','externally-blocked') ORDER BY updated_at DESC,id LIMIT 24",
    ].join(' '),scope.owner,scope.namespace,scope.repository,taskId).all(),
    bindTaskRows(db,scope,"AND task_id<>? AND json_extract(engine,'$.state') IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC LIMIT 81",taskId,JSON.stringify(eligibleStates)).all(),
    readLandedCIReceipts({db,owner:scope.owner,namespace:scope.namespace,repository:scope.repository,taskRows:[row]}),
    task.prerequisites?.task_ids?.length
      ? readTaskRows({db,owner:scope.owner,namespace:scope.namespace,now,reconcileExpired:false,taskIds:task.prerequisites.task_ids})
      : [],
    row.project_id ? q('SELECT metadata,status,version FROM projects WHERE owner_id=? AND namespace=? AND id=?',
      scope.owner,scope.namespace,row.project_id).first() : null,
  ]);
  const attempts=lifecycle.attempts ?? [];
  const latest=attempts.at(-1);
  const events=receipts.results.map(item=>parse(item.event));
  const observations=storedTelemetry ? parse(storedTelemetry.payload).events ?? [] : [];
  const telemetry=observations.filter(item=>item.repository===scope.repository && item.task_id===taskId &&
    item.kind!=='heartbeat' && attempts.some(attempt=>attempt.id===item.attempt_id && attempt.revision===item.revision))
    .slice(-100).map(item=>({id:item.event_id ?? item.id,attempt_id:item.attempt_id,kind:'reported_' + item.kind + '_' + item.phase,
      at:item.occurred_at,reported:true}));
  const reviews=verifier.results.map(item=>({...item,report:item.report?parse(item.report):null,snapshot:parse(item.snapshot)}));
  const state=summarizeExecution({task,lifecycle,attempts,events,telemetry,reviews,landedCI:landed.get(taskId),
    pulse:pulse && {state:String(pulse.state).replace(/^cloud:/,''),seen_at:new Date(pulse.seen_at).toISOString(),fresh:now-pulse.seen_at<60_000},
    prerequisites:storedTaskPrerequisites(row,new Map(dependencies.filter(item=>parse(item.record).repository===scope.repository)
      .map(item=>[item.task_id,item]))).filter(item=>item.status!=='satisfied')
      .map(item=>({blocked:true,label:item.id+' · '+phaseName(item.state)})),observedAt:new Date(now).toISOString()});
  const activeScope=extractScope(row);
  const others=concurrent.results.slice(0,80).map(extractScope);
  const conflicts=detectConflicts(activeScope,others);
  const conflictCandidates=others.slice(0,20).map(({id,title,project_id,paths})=>({
    id,title,project_id,paths,ref:'conflict-task-'+id,
  }));
  const history=repairHistory(reviews,events);
  const loop=detectRepairLoop(history).map(item=>({...item,evidence:history.filter(entry=>item.attempt_ids.includes(entry.id))
    .map(entry=>manifest('review-' + entry.review_id,'Independent Verifier report',reviewRef(entry.review_id)))}));
  const exact=reviewId ? reviews.find(item=>fullReview(item) && item.id===reviewId) :
    reviews.find(item=>fullReview(item) && item.state==='repair-required' && item.attempt_id===latest?.id && item.revision===latest?.candidate_revision);
  const reviewedAttempt=exact && attempts.find(item=>item.id===exact.attempt_id);
  const lessons=(await searchEngineeringLessons({db,scope,query:history[0]?.signature ?? task.title,
    match:{project_id:row.project_id,task_type:task.classification?.primary},limit:4,now}).catch(()=>({lessons:[]}))).lessons;
  const repair=exact && reviewedAttempt ? buildRepair({review:exact,task,attempt:reviewedAttempt,history:history.filter(item=>item.review_id!==exact.id),lessons:relatedLessons(lessons)}) : null;
  const projectEvidence=project && manifest('project-' + row.project_id,'Open scoped Project','#projects/'+row.project_id);
  const dependencyEvidence=dependencies.filter(item=>parse(item.record).repository===scope.repository)
    .map(item=>manifest('dependency-'+item.task_id,'Open prerequisite Task',taskRef(item.task_id)));
  const notes=[
    ...(project ? [{text:'Project '+executionText(parse(project.metadata).name,120)+' · '+phaseName(project.status),ref:projectEvidence.id}] : []),
    ...dependencyEvidence.map(item=>({text:'Governed Task prerequisite',ref:item.id})),
    ...conflicts.map(item=>({text:item.reason,ref:item.ref.id})),
    ...relatedLessons(lessons).map(item=>({text:item.resolution,ref:item.evidence[0]?.id})),
    ...loop.map(item=>({text:item.next,ref:item.evidence[0]?.id})),
  ].filter(note=>note.text&&note.ref);
  const observed=latest ? taskTokenRows(null,task.id,[taskAttemptRecord(task,latest)],observations,scope.repository)[0] : null;
  const packet=prepareContext({task,notes,unresolved:state.blockers,
    verification:[task.acceptance?.profile_id].filter(Boolean),observedWorkerTokens:observed?.observed?.inputTokens});
  const traces=executionLogEntries({state,events,telemetry,latest});
  const sources=[...state.evidence,...(projectEvidence?[projectEvidence]:[]),...dependencyEvidence,
    ...conflicts.map(item=>item.ref),...conflictCandidates.map(item=>manifest(item.ref,'Open related Task',taskRef(item.id))),
    ...loop.flatMap(item=>item.evidence),
    ...(repair?.evidence ?? []), ...relatedLessons(lessons).flatMap(item=>item.evidence.map(proof=>manifest(proof.id,'Historical Verifier report',proof.href)))];
  const evidence=[...new Map(sources.map(item=>[item.id,item])).values()];
  return {state:'READY', version:row.version, progress:state, conflicts, repair, repair_loops:loop, lessons:relatedLessons(lessons),
    traces, conflict_candidates:conflictCandidates,
    conflicts_truncated:concurrent.results.length>80, evidence, context:packet, task_scope:activeScope,
    repair_status:repair && {current:exact.attempt_id===latest?.id && exact.revision===latest?.candidate_revision, budget_used:(lifecycle.verifier_repairs ?? []).length},
    task_title:task.title, source_links:[taskRef(taskId)], phase:phaseName(lifecycle.state)};
}

function executionLogEntries({state,events,telemetry,latest}) {
  const receipts=new Map(events.map(item=>[item.operation_id,item]));
  const traces=new Map(telemetry.map(item=>[item.id,item]));
  const scope=state.evidence[0].href;
  return state.milestones.flatMap(milestone=>{
    const rawId=milestone.ref.slice('event-'.length);
    const item=receipts.get(rawId) ?? traces.get(rawId);
    if (!item || latest && item.attempt_id && item.attempt_id!==latest.id) return [];
    const ref=state.evidence.find(value=>value.id===milestone.ref);
    return [{id:milestone.ref,at:milestone.at,coordinate:'task_event',href:ref?.href ?? scope,
      text:executionText([phaseName(milestone.kind),item.state,item.failure_kind,item.reason].filter(Boolean).join(' · '),400)}];
  });
}

export function readExecutionLogSearch(read, question) {
  if (read.state!=='READY') return read;
  const source={task_id:read.task_scope.id,attempt_id:read.progress.current_attempt?.id ?? null,
    href:read.source_links[0],observed_at:read.progress.observed_at};
  const result=searchLogs({state:'READY',source,coverage:'bounded_task_trace',excerpts:read.traces,
    evidence:read.evidence,observed_log_count:read.traces.length,missing_evidence:['Raw executor output is unavailable in this projection']},question);
  return {...result, explanation:result.excerpts.length?'These are matching Task audit or trace records.':
    'No matching Task audit or trace record was found in the current sample.'};
}

export function scopedExecutionTaskID(value) { return taskID(value); }

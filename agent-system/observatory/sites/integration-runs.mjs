import {dispatchAutomaticDeliveryPool} from './automatic-delivery-dispatch.mjs';
import {mintLandedObservation} from './landed-observation.mjs';
import {discoverGenerationWork,generationDiscoveryScope} from './delivery-generation-discovery.mjs';
import {collectSentGenerationLanding} from './delivery-generation-merge.mjs';
import {generationTransferOperation,generationTransferOperations} from './delivery-generation-worker.mjs';
import { initialPublicationPaths, initialPublicationReceipt, nativeInitialRoots } from './initial-publication-scope.mjs';
import { taskOperation } from './task-engine.mjs';
import { reserveSamePullAdvance, settleSamePullAdvance } from './same-pull-ledger.mjs';
import { allowedVerifierContinuationPaths, boundNativeContinuation, resolvePublishedVerifierRepair, resolveReviewedTaskRepair } from './same-pull-verifier.mjs';
import {inventoryOperations,automaticDeliveryInventory} from './automatic-delivery-inventory.mjs';
import {leaseQualificationOperation,qualifyDeliveryLeases} from './automatic-delivery-qualification.mjs';
import { deliveryPolicy, nextDeliveryAction } from './delivery-policy.mjs';
import { exactPRFirstGrant, reviewPurposeSQL } from './verifier-delivery-phase.mjs';
import { isRevision, REPO } from './github.mjs';
import { operationId } from './proposal-controls.mjs';
import { sha256 } from './task-telemetry.mjs';
import { activeRepair, repairablePath, safeDiagnostic, sourceBudget, validRepairUsage } from './source-repair.mjs';

export const integrationPath = '/api/integrations/v1';
const errors = (status, error) => ({ status, body: { error } });
const success = body => ({ status: 200, body });
const uuid = value => typeof value === 'string' && operationId.test(value);
// Native Codex session identifiers use UUIDv7; operation IDs still require UUIDv4.
const codexSessionId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const taskId = value => typeof value === 'string' && value.startsWith('task_') && uuid(value.slice(5));
const positive = value => Number.isSafeInteger(value) && value > 0;
const merged = run => ['merged', 'deployed'].includes(run.state);
const decode = row => row ? JSON.parse(row.record) : null;
const mergeMethods = new Set(['merge', 'squash', 'rebase']);
const finishedRequests = new Set(['failed', 'rejected', 'unavailable']);
const canSubmit = run => !run.merge_attempt || finishedRequests.has(run.merge_attempt.status);
const repairBackoff = 30_000;
const maxEvents = 100;
const transferLeaseMs = 3 * 60_000;
const repairWorkerOps = new Set(['repair_tick', 'repair_claim', 'repair_begin', 'repair_status', 'repair_report']);
export const integrationWorkerOps = new Set(['integration_claim', 'integration_begin', 'integration_report', 'ci_tick', ...repairWorkerOps]);
const sourceFor = run => run.reviewed_source ?? run.task;
const branchFor = run => 'aads/integration/' + (run.reviewed_source?.repair_id ?? run.id);
const repairsUsed = run => (run.source_repairs?.length ?? 0) + (run.repair_attempts?.length ?? 0);
const modelIdentity = /^[a-zA-Z0-9_.:-]{1,100}$/;
const unresolvedCI = new Set(['reserved','unknown','submitted']);
const stopAutomation = new Set(['policy','identity','permission','repository_or_credential','head_drift','base_drift','merge_conflict','pr_state']);
const repairFingerprint = diagnosis => sha256(JSON.stringify([diagnosis.head_sha, diagnosis.base_sha, diagnosis.pr_number,
  diagnosis.jobs.map(job=>({...job,steps:job.steps.map(({log,...step})=>step)}))]));

function applyEvidence(run, evidence) {
  const workflows = new Map((run.workflow_history ?? []).map(item => [item.run_id + ':' + item.attempt, item]));
  for (const item of evidence.workflows ?? []) {
    const key = item.run_id + ':' + item.attempt;
    // Never replace a previously recorded terminal observation with a delayed pending read.
    if (workflows.get(key)?.status === 'completed' && item.status !== 'completed') continue;
    workflows.set(key, item);
  }
  if (workflows.size) run.workflow_history = [...workflows.values()].slice(-75);
  run.evidence = evidence;
  run.state = evidence.state;
}

function configuredDeliveryTasks(value) {
  if (value === 'all') return null;
  if (typeof value !== 'string' || value.length > 1000) return [];
  try {
    const ids = JSON.parse(value);
    return Array.isArray(ids) && ids.length <= 2 && ids.every(taskId) &&
      new Set(ids).size === ids.length ? ids : [];
  } catch { return []; }
}

function scopedDeliveryTasks(access, requested) {
  const allowed = access.automatic_delivery_tasks;
  return allowed === null ? requested ?? null :
    Array.isArray(allowed) ? allowed.filter(id => !requested || requested.includes(id)) : [];
}

function validExistingPullScope(scope) {
  return scope&&Object.keys(scope).length===4&&positive(scope.number)&&isRevision(scope.head_sha)&&
    isRevision(scope.base_sha)&&scope.head_sha!==scope.base_sha&&initialPublicationPaths(scope.paths);
}

const sameExistingPullScope=(a,b)=>validExistingPullScope(a)&&validExistingPullScope(b)&&
  a.number===b.number&&a.head_sha===b.head_sha&&a.base_sha===b.base_sha&&samePaths(a.paths,b.paths);

function adoptedBindingCurrent(run) {
  const {adopted_existing_pr:scope,adopted_source:source,task}=run??{};
  return validExistingPullScope(scope)&&run.pr_number===scope.number&&run.head_sha===scope.head_sha&&
    task?.authorization==='scoped_independent_verifier'&&task.head_sha===scope.head_sha&&
    typeof source?.branch==='string'&&source.branch===run.published_branch&&source.branch===task.branch&&
    isRevision(source.tree_sha)&&source.tree_sha===task.tree_sha&&!run.reviewed_source&&!run.same_pull_advance&&!run.transfer;
}

const adoptedEvidenceCurrent=(run,evidence)=>adoptedBindingCurrent(run)&&evidence?.pr_number===run.pr_number&&
  evidence.observed_head===run.head_sha&&evidence.base_sha===run.adopted_existing_pr.base_sha&&
  evidence.tree_sha===run.adopted_source.tree_sha;
const adoptedOperations=new Set(['refresh','inspect_logs','merge','verify_landed','stop']);

function configuredVerifierGrant(value) {
  if (typeof value!=='string' || value.length>6400) return null;
  try {
    const grant=JSON.parse(value);
    if (!grant || !taskId(grant.task_id) || typeof grant.repository!=='string' ||
      !/^[\w.-]+\/[\w.-]+$/.test(grant.repository) || !positive(grant.spec_version) ||
      !positive(grant.expires_at) || (grant.lane_ruleset_id!==undefined&&!positive(grant.lane_ruleset_id))||
        (grant.initial_publication_paths!==undefined&&!initialPublicationPaths(grant.initial_publication_paths))||
        (grant.verifier_continuation_paths!==undefined&&!allowedVerifierContinuationPaths(grant.verifier_continuation_paths))||
        (grant.existing_pr!==undefined&&(!validExistingPullScope(grant.existing_pr)||grant.lane_ruleset_id!==undefined||
          grant.initial_publication_paths!==undefined||grant.verifier_continuation_paths!==undefined))) return null;
    return {task_id:grant.task_id,repository:grant.repository,spec_version:grant.spec_version,expires_at:grant.expires_at,
      ...(grant.lane_ruleset_id===undefined ? {} : {lane_ruleset_id:grant.lane_ruleset_id}),
      ...(grant.initial_publication_paths===undefined?{}:{initial_publication_paths:[...grant.initial_publication_paths]}),
      ...(grant.verifier_continuation_paths===undefined?{}:{verifier_continuation_paths:[...grant.verifier_continuation_paths]}),
      ...(grant.existing_pr===undefined?{}:{existing_pr:{...grant.existing_pr,paths:[...grant.existing_pr.paths].sort()}})};
  } catch { return null; }
}

function activeVerifierGrant(access,repository,now) {
  const grant=access.automatic_delivery_verifier_grant;
  return grant?.repository===repository && Array.isArray(access.automatic_delivery_tasks) &&
    access.automatic_delivery_tasks.includes(grant.task_id) && grant.expires_at>now &&
    grant.expires_at<=now+24*3600_000 ? grant : null;
}

function initialPathsFor(access,repository,task,now) {
  const grant=exactPRFirstGrant(access,repository,now);
  return grant?.task_id===task?.id&&initialPublicationPaths(grant.initial_publication_paths)
    ? grant.initial_publication_paths : null;
}

const samePaths=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
const exactTransferProof=(a,b)=>!!a && !!b && JSON.stringify(a)===JSON.stringify(b);

function configuredDeliverySourceRoots(value) {
  if(typeof value!=='string'||value.length>3600)return null;
  try{return nativeInitialRoots(JSON.parse(value));}catch{return null;}
}

export function integrationAccess(env, owner, namespace) {
  const token = env.GITHUB_INTEGRATION_MERGE_TOKEN;
  const publishToken = env.GITHUB_INTEGRATION_PUBLISH_TOKEN;
  const existing = [env.GITHUB_READ_TOKEN, env.GITHUB_PROPOSAL_TOKEN, env.GITHUB_ACTIONS_TOKEN];
  const scopedToken = value => typeof value === 'string' && /^(github_pat_|ghs_|ghu_)[A-Za-z0-9_]{20,}$/.test(value) &&
    !existing.includes(value);
  const enabled = namespace === 'live' && env.OBSERVATORY_INTEGRATION_MERGE_OWNER_ID === owner &&
    scopedToken(token) && token !== publishToken;
  const publish = namespace === 'live' && env.OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID === owner &&
    scopedToken(publishToken) && publishToken !== token;
  return { merge_enabled: enabled, publish_enabled: publish,
    ...(publish && env.OBSERVATORY_INTEGRATION_TRANSFER_ENABLED === 'true' ? { transfer_enabled: true } : {}),

    ...(namespace === 'live' && (enabled || publish) && env.OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID === owner &&
      typeof env.OBSERVATORY_AUTOMATIC_DELIVERY_SINCE === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(env.OBSERVATORY_AUTOMATIC_DELIVERY_SINCE) &&
      Number.isFinite(Date.parse(env.OBSERVATORY_AUTOMATIC_DELIVERY_SINCE)) ?
      { automatic_delivery_enabled:true, automatic_delivery_since:new Date(env.OBSERVATORY_AUTOMATIC_DELIVERY_SINCE).toISOString(),
        generations_enabled:env.OBSERVATORY_DELIVERY_GENERATIONS_ENABLED==='true',
        automatic_delivery_lease_qualification:env.OBSERVATORY_AUTOMATIC_DELIVERY_LEASE_MODE==='qualify',
        automatic_delivery_pool_publication_enabled:env.OBSERVATORY_AUTOMATIC_DELIVERY_POOL_PUBLICATION_ENABLED==='true',
        automatic_verifier_bootstrap_enabled:env.OBSERVATORY_AUTOMATIC_VERIFIER_BOOTSTRAP_ENABLED==='true',
        automatic_pool_lane_ruleset_id:typeof env.OBSERVATORY_AUTOMATIC_POOL_LANE_RULESET_ID==='string'&&
          /^[1-9][0-9]{0,12}$/u.test(env.OBSERVATORY_AUTOMATIC_POOL_LANE_RULESET_ID)?Number(env.OBSERVATORY_AUTOMATIC_POOL_LANE_RULESET_ID):undefined,
        landed_collection_enabled:env.ECC_LANDED_RECEIPT_COLLECTION_ENABLED==='true',
        automatic_delivery_tasks:configuredDeliveryTasks(env.OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE),
        automatic_delivery_lease_source_roots:configuredDeliverySourceRoots(env.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS),
        automatic_delivery_verifier_grant:configuredVerifierGrant(env.OBSERVATORY_AUTOMATIC_DELIVERY_VERIFIER_GRANT) } : {}),
    ...(namespace === 'live' && env.OBSERVATORY_INTEGRATION_SOURCE_REPAIR_OWNER_ID === owner ? { repair_enabled: true } : {}) };
}

// Command Core strips GitHub write credentials for UI and Verifier calls.
// This internal metadata is only used for preferences and Verifier policy.
export function reviewDeliveryAccess(env,owner,namespace) {
  return namespace==='live' && owner===env.OBSERVATORY_TASK_ENGINE_OWNER_ID && env.deliveryPolicyMetadata
    ? env.deliveryPolicyMetadata : integrationAccess(env,owner,namespace);
}

function acceptedCandidate(row, repository) {
  if (!row?.engine) return null;
  const task = JSON.parse(row.record);
  const lifecycle = JSON.parse(row.engine);
  const attempt = lifecycle.attempts.at(-1);
  if (task.repository !== repository || task.owner_acceptance !== 'accepted' ||
      !['completed', 'archived'].includes(lifecycle.state) || attempt?.state !== 'succeeded' ||
      !isRevision(attempt.revision) || !isRevision(attempt.candidate_revision) ||
      typeof attempt.branch !== 'string' || !/^codex\/[a-zA-Z0-9/_-]+$/.test(attempt.branch)) return null;
  return { id: task.id, attempt_id: attempt.id, head_sha: attempt.candidate_revision,
    parent_sha: attempt.revision, branch: attempt.branch, accepted_at: lifecycle.accepted_at ?? null };
}

function eligibleDeliveryCandidate(row,repository,grant) {
  const accepted=acceptedCandidate(row,repository);
  if (accepted || !grant || !row?.engine) return accepted;
  const task=JSON.parse(row.record), engine=JSON.parse(row.engine), attempt=engine.attempts.at(-1);
  if (task.repository!==repository || task.id!==grant.task_id || task.owner_acceptance!=='not_reviewed' ||
    engine.state!=='verifying' || engine.pending_spec || attempt?.state!=='verifying' || attempt.executor!=='codex' ||
    (attempt.spec_version??engine.spec_version??1)!==grant.spec_version || !codexSessionId(attempt.session_id) ||
    !isRevision(attempt.revision) || !isRevision(attempt.candidate_revision) || attempt.revision===attempt.candidate_revision ||
    typeof attempt.branch!=='string' || !/^codex\/[a-zA-Z0-9/_-]+$/.test(attempt.branch)) return null;
  return {id:task.id,attempt_id:attempt.id,head_sha:attempt.candidate_revision,parent_sha:attempt.revision,
    branch:attempt.branch,accepted_at:null,authorization:'scoped_independent_verifier'};
}

async function taskDeliverySequence(query,args,task) {
  if (task?.authorization!=='scoped_independent_verifier') return null;
  return await query(`SELECT id, expires_at, json_extract(configuration,'$.delivery_sequence') AS sequence,
          json_extract(configuration,'$.max_repairs') AS max_repairs
    FROM verifier_policies WHERE owner_id=? AND namespace=? AND repository=? AND task_id=?
    AND json_extract(configuration,'$.delivery_sequence') IN ('completion_first','pr_first')`,...args,task.id).first()??null;
}

const isStaged = sequence => sequence==='completion_first'||sequence==='pr_first';
const prePublicationPurpose = sequence => sequence==='pr_first'?'custody':'completion';
function activeSequence(policy, access, task, repository, now) {
  return policy?.expires_at>now&&isStaged(policy.sequence)&&exactPRFirstGrant(access,repository,now)?.task_id===task.id;
}

async function deliveryReview(query,args,row,task,{purpose='full',policyId=null}={}) {
  const engine=JSON.parse(row.engine), attempt=engine.attempts.at(-1);
  const exact=task.authorization==='scoped_independent_verifier';
  const proof=await query(`SELECT report,snapshot FROM verifier_reviews v
    WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND attempt_id=? AND revision=?
    AND state='passed' AND diagnostic_request_id IS NULL AND cancelled_at IS NULL
    AND ${reviewPurposeSQL('v')}=? AND (? IS NULL OR v.policy_id=?)
    AND task_version >= ? AND task_version <= ?
    ORDER BY updated_at DESC LIMIT 1`,...args,task.id,task.attempt_id,task.head_sha,
    purpose,policyId,policyId,row.version-(exact?0:1),row.version).first();
  if (!proof) return null;
  const report=JSON.parse(proof.report), snapshot=JSON.parse(proof.snapshot);
  if(!isRevision(report.tree)||snapshot.base_revision!==task.parent_sha||
    snapshot.spec_version!==(attempt.spec_version??engine.spec_version??1)||snapshot.revision!==task.head_sha||
    snapshot.implementation_session!==attempt.session_id) return null;
  if(purpose==='custody') return policyId&&report.outcome==='custody-sealed'&&report.session_id===undefined?
    {revision:task.head_sha,tree:report.tree,purpose}:null;
  return report.outcome==='passed'&&codexSessionId(report.session_id)&&report.session_id!==attempt.session_id?
    {revision:task.head_sha,tree:report.tree,purpose}:null;
}

function actionFor(body) {
  if (!uuid(body?.operation_id)) return null;
  const { op, operation_id } = body;
  if (op === 'start') {
    const { task_id, pr_number, head_sha } = body;
    const repairLimit = body.repair_limit ?? 3;
    if ((task_id !== undefined && !taskId(task_id)) || (pr_number !== undefined && !positive(pr_number)) ||
        (!task_id && (!positive(pr_number) || !isRevision(head_sha))) ||
        (head_sha !== undefined && !isRevision(head_sha)) || !positive(repairLimit) || repairLimit > 5) return null;
    return { op, operation_id, task_id, pr_number, head_sha, repair_limit: repairLimit };
  }
  if (!uuid(body.id) || !positive(body.expected_version)) return null;
  const action = { op, operation_id, id: body.id, expected_version: body.expected_version };
  if (['repair_claim','repair_tick','ci_tick'].includes(op) && uuid(body.worker_id)) return { ...action, worker_id: body.worker_id };
  if (['repair_begin','repair_report'].includes(op) && uuid(body.worker_id) && uuid(body.claim_id) && uuid(body.repair_id)) {
    const details = { ...action, worker_id: body.worker_id, claim_id: body.claim_id, repair_id: body.repair_id };
    if (op === 'repair_begin') return details;
    if (!['candidate','failed'].includes(body.status)) return null;
    if (body.status === 'candidate' && (!isRevision(body.candidate_sha) || !isRevision(body.tree_sha) ||
        !Array.isArray(body.changed_paths) || !body.changed_paths.length || body.changed_paths.length > 12 ||
        !body.changed_paths.every(repairablePath))) return null;
    if ((body.session_id !== undefined && !uuid(body.session_id)) || (body.turn_id !== undefined && !uuid(body.turn_id))) return null;
    const usage = validRepairUsage(body.usage);
    const identity = body.execution_identity;
    const execution_identity = identity?.source === 'codex_app_server_thread_start' &&
      typeof identity.model === 'string' && modelIdentity.test(identity.model) &&
      typeof identity.provider === 'string' && modelIdentity.test(identity.provider)
      ? { model:identity.model, provider:identity.provider, source:identity.source } : undefined;
    if (body.status === 'candidate' && (!uuid(body.session_id) || !uuid(body.turn_id) || !usage?.complete)) return null;
    return { ...details, status: body.status, session_id: body.session_id, turn_id: body.turn_id, usage, execution_identity,
      candidate_sha: body.candidate_sha, tree_sha: body.tree_sha, changed_paths: body.changed_paths };
  }
  if (['repair_source','arm_repair'].includes(op) && Array.isArray(body.paths) && body.paths.length && body.paths.length <= 12 &&
      body.paths.every(repairablePath) && (body.feedback === undefined || typeof body.feedback === 'string' && body.feedback.length <= 1000)) {
    const paths = [...new Set(body.paths)].sort();
    if (new Set(paths.map(path=>path.toLowerCase())).size !== paths.length) return null;
    if (op === 'arm_repair' && (!isRevision(body.head_sha) || !isRevision(body.base_sha))) return null;
    return { ...action, paths, feedback: safeDiagnostic(body.feedback, 1000)?.trim() || null,
      ...(op === 'arm_repair' ? {head_sha:body.head_sha,base_sha:body.base_sha} : {}) };
  }
  if (op === 'review_repair' && uuid(body.repair_id) && isRevision(body.candidate_sha) && isRevision(body.tree_sha) &&
      ['approve','reject'].includes(body.decision)) {
    return { ...action, repair_id: body.repair_id, candidate_sha: body.candidate_sha, tree_sha: body.tree_sha, decision: body.decision };
  }
  if (op === 'integration_claim' && uuid(body.worker_id)) return { ...action, worker_id: body.worker_id,
    supports_exact_cas:body.supports_exact_cas===true,supports_initial_scope:body.supports_initial_scope===true };
  if (['integration_begin', 'integration_report'].includes(op) && uuid(body.worker_id) && uuid(body.claim_id) &&
      (op === 'integration_begin' ? isRevision(body.tree_sha) && (body.shallow_base === undefined || isRevision(body.shallow_base)) :
        ['submitted', 'failed', 'unknown'].includes(body.status))) {
    return { ...action, worker_id: body.worker_id, claim_id: body.claim_id, tree_sha: body.tree_sha, shallow_base: body.shallow_base, status: body.status, initial_paths:body.initial_paths };
  }
  if (op === 'attach' && positive(body.pr_number)) return { ...action, pr_number: body.pr_number };
  if (op === 'publish' && isRevision(body.head_sha)) return { ...action, head_sha: body.head_sha };
  if (['refresh','stop','inspect_logs','disarm_ci_reruns','verify_landed','queue_repair_proof','queue_repair_advance',
    'reconcile_repair_proof','reconcile_transfer'].includes(op)) return action;
  if (op === 'arm_ci_reruns' && isRevision(body.head_sha) && isRevision(body.base_sha)) {
    return { ...action, head_sha:body.head_sha, base_sha:body.base_sha };
  }
  if (op === 'retry' && (body.feedback === undefined || (typeof body.feedback === 'string' && body.feedback.length <= 1000))) {
    return { ...action, feedback: body.feedback?.trim() || null };
  }
  if (op === 'rerun_job' && positive(body.job_id) &&
      (body.feedback === undefined || typeof body.feedback === 'string' && body.feedback.length <= 1000)) {
    return { ...action, job_id: body.job_id, feedback: body.feedback?.trim() || null };
  }
  if (op === 'merge' && mergeMethods.has(body.method) && isRevision(body.head_sha) && isRevision(body.base_sha)) {
    return { ...action, method: body.method, head_sha: body.head_sha, base_sha: body.base_sha };
  }
  return null;
}



// The first repair-lane integration owns publication across Task attempts.
// A stopped run or expired grant must not silently fall back to another PR.
const retainedLane = `EXISTS (SELECT 1 FROM integration_runs prior
  WHERE prior.owner_id=p.owner_id AND prior.namespace=p.namespace AND prior.task_id=p.task_id
    AND json_extract(prior.record,'$.repository')=json_extract(p.record,'$.repository')
    AND (json_extract(prior.record,'$.published_branch')='aads/repair-pr/' || prior.id
      OR json_type(prior.record,'$.adopted_existing_pr')='object'))`;

function matchesReviewedRepairBase(run,advance) {
  if (run.state!=='merged') return !run.evidence?.base_sha || run.evidence.base_sha===advance.base;
  // Merge readback reports current main, not the pre-merge base. Only the
  // immutable exact-head merge reservation can supply that base afterward.
  const {merge_attempt:merge,evidence}=run;
  return merge?.base_sha===advance.base && merge.head_sha===advance.candidate && merge.checks?.length>0 &&
    evidence?.state==='merged' && evidence.pr_number===advance.pr_number &&
    evidence.observed_head===advance.candidate && evidence.tree_sha===advance.tree && isRevision(evidence.merged_sha);
}

async function observedRepairReview({query,scope,run,row,grant,now}) {
  const recorded=run.reviewed_source, advance=run.same_pull_advance;
  if(!grant || grant.task_id!==run.task?.id || run.task.authorization!=='scoped_independent_verifier' ||
      !positive(grant.lane_ruleset_id) || grant.lane_ruleset_id!==run.same_pull_lane?.ruleset_id ||
      advance?.lane_ruleset_id!==grant.lane_ruleset_id || advance?.status!=='observed' || advance.pr_number!==run.pr_number || advance.candidate!==run.head_sha ||
      !isRevision(advance.base) || !matchesReviewedRepairBase(run,advance) ||
      run.published_branch!=='aads/repair-pr/'+run.id ||
      recorded?.id!==run.task.id || recorded.task_version!==row?.version) return null;
  const original={...run,head_sha:advance.prior};
  const proof=advance.authority?.kind==='verifier_continuation'?
    await resolvePublishedVerifierRepair({query,scope,row,run:original,grant,now,base:advance.base}):
    await exactCIReview(query,scope,row,original,grant,advance.base);
  return proof && proof.review_id===recorded.review_id && proof.id===recorded.repair_id &&
    proof.attempt_id===recorded.attempt_id && proof.candidate_sha===run.head_sha &&
    proof.retained_branch===recorded.branch && proof.tree_sha===recorded.tree_sha && proof.tree_sha===advance.tree &&
    JSON.stringify(proof.authority??null)===JSON.stringify(advance.authority??null) &&
    JSON.stringify(proof.chain??null)===JSON.stringify(advance.chain??null)
    ? {revision:proof.candidate_sha,tree:proof.tree_sha} : null;
}

async function exactCIReview(query,scope,row,run,grant,base) {
  const staged=isStaged(run.policy?.sequence);
  const cause=JSON.parse(row.engine).ci_source_repair;
  if(staged&&!boundNativeContinuation(cause,run,base))return null;
  return resolveReviewedTaskRepair({query,scope,row,run,specVersion:grant.spec_version,...(staged?
    {requiredBinding:{integration_id:run.id,pr_number:run.pr_number,head_sha:run.head_sha,base_sha:base,
      lane_ruleset_id:grant.lane_ruleset_id}}:{})});
}

async function pendingRepairProof({query,scope,run,row,grant,now}) {
  if (!grant || !row || run?.stopped ||
      run.task?.authorization!=='scoped_independent_verifier'||grant.task_id!==run.task.id||
      !positive(grant.lane_ruleset_id)||grant.lane_ruleset_id!==run.same_pull_lane?.ruleset_id||
      run.published_branch!=='aads/repair-pr/'+run.id||!positive(run.pr_number)||run.merge_attempt) return null;
  const engine=JSON.parse(row.engine);
  if(engine.feedback_origin==='verifier'&&isStaged(run.policy.sequence)&&
    ['checking','merge_ready','blocked'].includes(run.state)&&run.evidence?.observed_head===run.head_sha)
    return resolvePublishedVerifierRepair({query,scope,run,row,grant,now});
  if(run.state!=='blocked'||run.evidence?.reason!=='ci_failure')return null;
  const cause=engine.ci_source_repair;
  if(!cause||cause.integration_id!==run.id||cause.pr_number!==run.pr_number||cause.revision!==run.head_sha||
      cause.base_sha!==run.evidence.base_sha||!Array.isArray(cause.paths)||!cause.paths.length||
      cause.paths.length>12||!cause.paths.every(repairablePath))return null;
  const proof=await exactCIReview(query,scope,row,run,grant,run.evidence.base_sha);
  return proof?{...proof,paths:cause.paths}:null;
}

async function tickDelivery(context) {
  const {db,owner,namespace,repository,access,body,now,clock,github,taskValidate}=context;
  const requested=body.task_ids;
  if (!uuid(body.operation_id) || (requested!==undefined &&
      (!Array.isArray(requested)||requested.length>50||!requested.every(taskId)))) return errors(400,'Invalid delivery poll');
  if (!access.automatic_delivery_enabled||namespace!=='live') return errors(403,'Autonomous delivery worker unavailable');
  const scoped=scopedDeliveryTasks(access,requested);
  if (scoped?.length===0 || Date.parse(access.automatic_delivery_since)>now) return success({step:null});
  if (access.landed_collection_enabled===true && body.supports_delivery_generations===true &&
      requested?.length===1 && Array.isArray(access.automatic_delivery_tasks) &&
      access.automatic_delivery_tasks.length===1 && scoped?.length===1) {
    const {inspect,inspectLanded}=github??{};
    const observation=await collectSentGenerationLanding({db,owner,namespace,repository,taskId:scoped[0],
      operation_id:body.operation_id,clock,pooled:Boolean(access.automatic_delivery_pool_guard),read:async()=>({inspect,inspectLanded})});
    if(observation)return success({step:observation.state==='passed'?'merged':observation.reason});
  }
  const policy=await deliveryPolicy({...context,worker:false,body:{op:'delivery_policy'}});
  if (policy.status!==200) return policy;
  const {settings,capabilities}=policy.body;
  const active=async(merge=false)=>{
    if(access.automatic_delivery_pool_guard&&!await access.automatic_delivery_pool_guard())return false;
    const current=await deliveryPolicy({...context,worker:false,body:{op:'delivery_policy'}});
    return current.status===200&&current.body.capabilities.pr&&
      (!merge||(current.body.settings.auto_merge&&current.body.capabilities.merge))&&
      generationDiscoveryScope({namespace,repository,access,body,settings:current.body.settings,
        worker:true,deliveryWorker:true,now:clock()});
  };
  if(await active()) {
    const generation=await discoverGenerationWork({db,owner,namespace,repository,access,now,github,taskValidate,
      operation_id:body.operation_id,active,activeMerge:()=>active(true)});
    if(generation)return success(generation);
  }
  const args=[owner,namespace,repository];
  const query=(sql,...values)=>db.prepare(sql).bind(...values);
  const grant=activeVerifierGrant(access,repository,now);
  const {results}=await query(`SELECT p.version,p.record,p.engine,i.record AS integration
    FROM proposals p LEFT JOIN integration_runs i ON i.owner_id=p.owner_id AND i.namespace=p.namespace AND i.task_id=p.task_id
      AND (i.task_attempt_id=json_extract(p.engine,'$.attempts[#-1].id') OR
        (json_extract(i.record,'$.same_pull_advance.status')='observed'
          AND json_extract(i.record,'$.published_branch')='aads/repair-pr/' || i.id
          AND json_extract(i.record,'$.reviewed_source.attempt_id')=json_extract(p.engine,'$.attempts[#-1].id')) OR
        (json_type(i.record,'$.same_pull_lane.ruleset_id')='integer'
          AND i.id=json_extract(p.engine,'$.ci_source_repair.integration_id'))
        OR (json_extract(i.record,'$.policy.sequence') IN ('pr_first','completion_first') AND i.pr_number>0
          AND json_extract(p.engine,'$.feedback_origin')='verifier'
          AND EXISTS(SELECT 1 FROM json_each(p.engine,'$.attempts') origin
            WHERE json_extract(origin.value,'$.id')=i.task_attempt_id AND json_extract(origin.value,'$.candidate_revision')=i.head_sha)))
    WHERE p.owner_id=? AND p.namespace=? AND json_extract(p.record,'$.repository')=?
      AND ((json_extract(p.record,'$.owner_acceptance')='accepted' AND json_extract(p.engine,'$.state')='completed'
        AND json_extract(p.engine,'$.accepted_at')>=?) OR
        (p.task_id=? AND json_extract(p.engine,'$.state')='verifying' AND json_extract(p.engine,'$.attempts[#-1].finished_at')>=?))
      AND (? IS NULL OR p.task_id IN (SELECT value FROM json_each(?)))
      AND json_extract(p.engine,'$.delivery_generation_id') IS NULL
      AND json_extract(i.record,'$.delivery_generation_advance') IS NULL
      AND (i.id IS NOT NULL OR NOT ${retainedLane})
      AND (i.id IS NULL OR ((i.state NOT IN ('merged','deployed') OR (i.state='merged' AND COALESCE(json_extract(i.record,'$.landed_ci.state'),'pending')='pending')) AND json_extract(i.record,'$.policy.approval')='verified_delivery_defaults'
        AND COALESCE(json_extract(i.record,'$.stopped'),0)=0 AND i.updated_at<=?))
    ORDER BY CASE WHEN i.id IS NULL THEN 1 ELSE 0 END,COALESCE(i.updated_at,p.created_at),p.task_id LIMIT 12`,
    ...args,access.automatic_delivery_since,grant?.task_id??null,access.automatic_delivery_since,
    scoped?JSON.stringify(scoped):null,scoped?JSON.stringify(scoped):null,
    new Date(now-30_000).toISOString()).all();
  for (const row of results) {
    const task=eligibleDeliveryCandidate(row,repository,grant);
    if (!task) continue;
    const run=row.integration?JSON.parse(row.integration):null;
    if(run&&Boolean(run.policy?.automatic_lease_pool)!==Boolean(access.automatic_delivery_pool_guard))continue;
    const existingPull=grant?.task_id===task.id?grant.existing_pr:undefined;
    if((existingPull!==undefined&&(!validExistingPullScope(existingPull)||existingPull.head_sha!==task.head_sha||
        task.authorization!=='scoped_independent_verifier'||(run&&!sameExistingPullScope(run.adopted_existing_pr,existingPull))))||
        (run?.adopted_existing_pr&&(!adoptedBindingCurrent(run)||!sameExistingPullScope(run.adopted_existing_pr,existingPull))))continue;
    if(run?.same_pull_lane && run.task?.attempt_id!==task.attempt_id && run.same_pull_advance?.status!=='observed') {
      const stage=run.same_pull_advance?.status==='reserved' ? 'refresh' :
        run.transfer?.kind==='repair_proof' ? (run.transfer.status==='verified'?'queue_repair_advance':
          run.transfer.status==='unknown'||(run.transfer.status==='sending'&&Date.parse(run.transfer.expires_at)<=now)?
          'reconcile_repair_proof':null) :
        !run.transfer||run.transfer.kind===undefined?'queue_repair_proof':null;
      if(!stage||(!settings.auto_pr&&stage!=='refresh'))continue;
      if(stage!=='refresh'&&!await pendingRepairProof({query,scope:args,run,row,grant,now}))continue;
      const response=await integrationOperation({...context,worker:false,automation:{repairPhase:true},
        body:{op:stage,id:run.id,expected_version:run.version,operation_id:body.operation_id}});
      if(response.status===409) continue;
      return response.status<300?success({step:stage,run:response.body.run}):response;
    }
    // Explicit adoption requires a full independent verdict before recording a PR.
    const stagedPolicy=!existingPull&&(!run||isStaged(run.policy?.sequence))?await taskDeliverySequence(query,args,task):null;
    if(run&&isStaged(run.policy?.sequence)&&(stagedPolicy?.id!==run.policy.verifier_policy_id||
      stagedPolicy?.sequence!==run.policy.sequence)) continue;
    if(stagedPolicy&&!activeSequence(stagedPolicy,access,task,repository,now)) continue;
    const review=(current,activeGrant,purpose='full')=>run?.same_pull_advance?.status==='observed' ?
      observedRepairReview({query,scope:args,run,row:current,grant:activeGrant,now:clock()}) :
      deliveryReview(query,args,current,task,{purpose,policyId:stagedPolicy?.id??null});
    const full=(!stagedPolicy||run?.pr_number)?await review(row,grant):null;
    // A published head can collect and act on its exact native CI without
    // treating its pre-publication receipt as independent merge approval.
    const reviewed=full??(stagedPolicy?await review(row,grant,prePublicationPurpose(stagedPolicy.sequence)):null);
    if (!reviewed) continue;
    let action=run?nextDeliveryAction({run,settings,capabilities,review:reviewed,now,
      ...(stagedPolicy?{publication:{revision:run.head_sha,tree:run.task.tree_sha}}:{})}):
      settings.auto_pr&&capabilities.pr?{op:'start',task_id:task.id,head_sha:task.head_sha}:null;
    if (run && !run.adopted_existing_pr && !action && settings.auto_ci && access.ci_enabled && run.evidence?.reason==='ci_infrastructure' &&
        !run.merge_attempt && repairsUsed(run)<run.policy.repair_limit) {
      const prior=run.repair_attempts?.at(-1);
      if (unresolvedCI.has(prior?.status)) action={op:'refresh',id:run.id,expected_version:run.version};
      else if (!prior || now-Date.parse(prior.at)>=repairBackoff) {
        const job=run.evidence.jobs?.find(item=>item.infrastructure&&item.required_check&&item.head_sha===run.head_sha&&
          !run.repair_attempts?.some(old=>old.run_id===item.run_id&&old.run_attempt===item.attempt&&old.job_id===item.job_id));
        if (job) action={op:'rerun_job',id:run.id,expected_version:run.version,job_id:job.job_id};
      }
    }
    const canQueueCIRepair=!action && settings.auto_ci && context.taskValidate && github.repairSource &&
      task.authorization==='scoped_independent_verifier' && run?.state==='blocked' &&
      run.evidence?.reason==='ci_failure' && !run.same_pull_advance && !run.merge_attempt &&
      run.same_pull_lane?.ruleset_id===grant?.lane_ruleset_id && positive(grant?.lane_ruleset_id) &&
      run.published_branch==='aads/repair-pr/'+run.id && run.head_sha===task.head_sha &&
      run.task?.attempt_id===task.attempt_id && run.task?.delivery_task_version===row.version &&
      isRevision(run.evidence.base_sha) && (!stagedPolicy||Number.isSafeInteger(stagedPolicy.max_repairs)&&stagedPolicy.max_repairs<=3&&
        (JSON.parse(row.engine).verifier_repairs?.length??0)<stagedPolicy.max_repairs);
    if (!action&&!canQueueCIRepair) continue;
    const guard=async()=>{
      if(access.automatic_delivery_pool_guard&&!await access.automatic_delivery_pool_guard())return false;
      const currentGrant=activeVerifierGrant(access,repository,clock());
      if(task.authorization==='scoped_independent_verifier'&&!currentGrant)return false;
      if(existingPull&&!sameExistingPullScope(currentGrant?.existing_pr,existingPull))return false;
      const active=await deliveryPolicy({...context,worker:false,body:{op:'delivery_policy'}});
      if(active.status!==200 || active.body.version!==policy.body.version) return false;
      const latest=await query('SELECT version,record,engine FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?',
        owner,namespace,task.id).first();
      if(stagedPolicy) {
        const currentPolicy=await taskDeliverySequence(query,args,task);
        if(currentPolicy?.id!==stagedPolicy.id||currentPolicy.sequence!==stagedPolicy.sequence||
          !activeSequence(currentPolicy,access,task,repository,clock()))return false;
      }
      const purpose=reviewed.purpose??'full';
      if(['merge','verify_landed'].includes(action?.op)&&purpose!=='full') return false;
      return latest?.version===row.version&&await review(latest,activeVerifierGrant(access,repository,clock()),purpose).then(proof=>proof?.tree===reviewed.tree)&&
        (task.authorization!=='scoped_independent_verifier'||Boolean(activeVerifierGrant(access,repository,clock())));
    };
    if (!await guard()) continue;
    if(canQueueCIRepair) {
      const diagnostics=await github.repairSource(run,{requireExactNativeFailure:true});
      if(!diagnostics || diagnostics.head_sha!==run.head_sha || diagnostics.base_sha!==run.evidence.base_sha ||
          diagnostics.pr_number!==run.pr_number || !diagnostics.paths.length || diagnostics.paths.length>12) continue;
      const response=await taskOperation({db,owner,namespace,repository,projectAware:true,access:'delivery_ci',now,
        validate:context.taskValidate,body:{op:'command',operation_id:body.operation_id,task_id:task.id,expected_version:row.version,
          action:{type:'continue_candidate',attempt_id:task.attempt_id,revision:run.head_sha}},
        deliveryRepair:{integration_id:run.id,integration_version:run.version,pr_number:run.pr_number,
          base_sha:diagnostics.base_sha,paths:diagnostics.paths,
          ...(stagedPolicy?{published_source:{attempt_id:task.attempt_id,task_version:row.version,
            lane_ruleset_id:grant.lane_ruleset_id,policy_id:stagedPolicy.id}}:{}),
          jobs:diagnostics.jobs.map(({run_id,workflow_id,run_attempt,job_id})=>({run_id,workflow_id,run_attempt,job_id})),
          recheck:guard},
      });
      if(response.status===409) continue;
      return response.status<300?success({step:'queue_ci_source_repair',run}):response;
    }
    if(['publish','reconcile_transfer'].includes(action.op)&&run.policy.sequence==='pr_first') {
      const allowed=initialPathsFor(access,repository,task,now);
      if(!allowed || (run.transfer?.reason==='initial_inventory_not_verified' &&
          samePaths(run.transfer.initial_scope??[],allowed))) continue;
    }
    const response=await integrationOperation({...context,worker:false,
      automation:{guard,tree:reviewed.tree,task_version:row.version,authorization:task.authorization,
        purpose:reviewed.purpose??'full', ...(stagedPolicy?{stagedPolicy}:{})},body:{...action,operation_id:body.operation_id}});
    if(response.status===409) continue;
    return response.status<300?success({step:action.op,run:response.body.run}):response;
  }
  return success({step:null});
}

export async function integrationOperation({db,owner,namespace,github,access,rerunJob,worker=false,body,
  repository=REPO,now,clock=now===undefined?Date.now:()=>now,automation,deliveryWorker=false,taskValidate,observeReadiness=false,verifierConfigured=false}) {
  now ??= clock();
  if(body?.supports_automatic_delivery_pool===true&&!access?.automatic_delivery_pool_guard)
    return dispatchAutomaticDeliveryPool({db,owner,namespace,github,access,rerunJob,worker,body,repository,now,
      clock,automation,deliveryWorker,taskValidate,observeReadiness,verifierConfigured},integrationOperation);
  if (['delivery_policy','save_delivery_policy'].includes(body?.op)) return deliveryPolicy({db,owner,namespace,repository,access,worker,body,observeReadiness,verifierConfigured,now});
  if (inventoryOperations.has(body?.op)) return automaticDeliveryInventory({db,owner,namespace,repository,access,body,worker,deliveryWorker,now});
  if (body?.op === leaseQualificationOperation) return qualifyDeliveryLeases({db,owner,namespace,repository,access,body,worker,deliveryWorker,now});
  if (body?.op === 'delivery_tick') return worker && deliveryWorker ?
    tickDelivery({db,owner,namespace,repository,access,body,github,rerunJob,now,clock,taskValidate}) : errors(403,'Delivery executor authorization required');
  if(generationTransferOperations.has(body?.op)) {
    if(access?.generations_enabled!==true)return errors(403,'Scoped generation delivery is disabled');
    return generationTransferOperation({db,owner,namespace,repository,body,worker,deliveryWorker,access,github,now,
      active:async()=>{
        if(!worker||!deliveryWorker||access.automatic_delivery_pool_guard&&!await access.automatic_delivery_pool_guard())return false;
        const policy=await deliveryPolicy({db,owner,namespace,repository,access,worker:false,body:{op:'delivery_policy'}});
        return Boolean(policy.status===200&&policy.body.capabilities.pr&&generationDiscoveryScope({
          namespace,repository,access,body,settings:policy.body.settings,worker,deliveryWorker,now:clock()}));
      }});
  }
  const scope = [owner, namespace];
  const query = (sql, ...args) => db.prepare(sql).bind(...args);
  const get = async id => decode(await query(
    'SELECT record FROM integration_runs WHERE owner_id = ? AND namespace = ? AND id = ?', ...scope, id,
  ).first());
  const receipt = id => query(
    'SELECT integration_id, event FROM integration_events WHERE owner_id = ? AND namespace = ? AND operation_id = ?', ...scope, id,
  ).first();
  const candidateRow = id => query(
    'SELECT version, record, engine FROM proposals WHERE owner_id = ? AND namespace = ? AND task_id = ?', ...scope, id,
  ).first();

  if (integrationWorkerOps.has(body?.op) && !worker) return errors(403, 'Executor authorization required');
  if (worker && !integrationWorkerOps.has(body?.op)) return errors(403, 'Executor scope does not allow this operation');
  if (deliveryWorker && (!worker || namespace!=='live' || !access.automatic_delivery_enabled ||
      !['integration_claim','integration_begin','integration_report'].includes(body?.op))) {
    return errors(403,'Automatic transfer worker unavailable');
  }
  function deliveryTransferInScope(run, requested) {
    if (!deliveryWorker) return true;
    const scoped = scopedDeliveryTasks(access, requested);
    return Boolean(run?.repository === repository && taskId(run.task?.id) &&
      Boolean(run.policy?.automatic_lease_pool)===Boolean(access.automatic_delivery_pool_guard) &&
      Date.parse(access.automatic_delivery_since) <= now &&
      (scoped === null || scoped.includes(run.task.id)) &&
      (run.task.authorization!=='scoped_independent_verifier' || activeVerifierGrant(access,repository,clock())?.task_id===run.task.id));
  }
  async function deliveryTransferAllowed() {
    if (!deliveryWorker) return true;
    if(access.automatic_delivery_pool_guard&&!await access.automatic_delivery_pool_guard())return false;
    const policy=await deliveryPolicy({db,owner,namespace,repository,access,worker:false,body:{op:'delivery_policy'}});
    return policy.status===200&&policy.body.settings.auto_pr===true;
  }
  if (deliveryWorker && body?.op!=='integration_report' && !await deliveryTransferAllowed()) {
    return errors(409,'Automatic candidate publication is off');
  }
  const repairing = repairWorkerOps.has(body?.op);
  const ciTick = body?.op === 'ci_tick';
  if (worker && !(ciTick ? access.ci_enabled && rerunJob : repairing ? access.repair_enabled : access.transfer_enabled)) {
    return errors(403, 'Integration work authorization is unavailable');
  }
  if (body?.op === 'repair_status') {
    if (!uuid(body.id) || !uuid(body.repair_id) || !uuid(body.worker_id) || !uuid(body.claim_id)) return errors(400, 'Invalid repair claim');
    const run = await get(body.id);
    const repair = run?.source_repairs?.find(item=>item.id === body.repair_id && item.worker_id === body.worker_id &&
      item.claim_id === body.claim_id);
    const current = repair?.status === 'running' && Date.parse(repair.expires_at) > now &&
      (!run.task || acceptedCandidate(await candidateRow(run.task.id), repository)?.attempt_id === run.task.attempt_id);
    return success({ active: Boolean(current), ...(repair ? { version:run.version } : {}) });
  }
  const tick = body?.op === 'repair_tick' || ciTick;
  const claimOperation = ['integration_claim','repair_claim'].includes(body?.op) || tick;
  const asJob = (run, job) => ({ ...job, ...(job.kind === 'source_repair' ? { task_id: run.task?.id ?? null } :
    { task: job.repair_task ?? sourceFor(run), ref_id: job.repair_id ?? run.reviewed_source?.repair_id ?? run.id }),
    integration_id: run.id, version: run.version });
  if (claimOperation && body.id !== undefined) return errors(400, 'Integration work selection belongs to the queue');
  if (claimOperation) {
    if (!uuid(body.worker_id) || !uuid(body.operation_id) ||
        (body.task_ids !== undefined && (!Array.isArray(body.task_ids) || body.task_ids.length > 500 || !body.task_ids.every(taskId)))) {
      return errors(400, 'Invalid transfer claim');
    }
    const previous = await receipt(body.operation_id);
    if (previous) {
      const run = await get(previous.integration_id);
      if (tick) return success({ run, replayed:true });
      if (deliveryWorker && (run?.policy?.approval!=='verified_delivery_defaults' || !deliveryTransferInScope(run,body.task_ids))) return success({job:null});
      const job = run && (repairing ? activeRepair(run) : run.transfer);
      return job?.worker_id === body.worker_id && job.claim_id === body.operation_id &&
        job.status === 'claimed' && Date.parse(job.expires_at) > now
        ? success({ job: asJob(run, job) })
        : success({ job: null });
    }
    const tickPolicy = ciTick ? '$.policy.auto_ci_reruns' : '$.policy.auto_source_repair';
    const transferClaim=body.op==='integration_claim';
    const pending = await query(`SELECT record FROM integration_runs WHERE owner_id = ? AND namespace = ?
      AND state NOT IN ('merged','deployed')
      AND (json_extract(record, ?) = ? OR (?=1 AND json_extract(record,'$.transfer.status')='claimed'
        AND json_extract(record,'$.transfer.expires_at')<=?))
      AND (?=0 OR json_extract(record, ?) <= ?)
      AND (?=0 OR (?=1 OR pr_number IS NOT NULL OR COALESCE(json_extract(record,'$.policy.sequence'),'')<>'pr_first'))
      AND (?=0 OR (?=1 OR COALESCE(json_extract(record,'$.transfer.advance.exact_cas'),0)=0))
      ORDER BY updated_at LIMIT 100`, ...scope,
    tick ? tickPolicy+'.status' : repairing ? '$.source_repairs[#-1].status' : '$.transfer.status',
    tick ? 'armed' : 'queued',Number(transferClaim),new Date(now).toISOString(),Number(tick),tickPolicy+'.next_poll_at',now,
    Number(transferClaim),Number(body.supports_initial_scope===true),Number(transferClaim),Number(body.supports_exact_cas===true)).all();
    let run;
    for(const row of pending.results) {
      const item=decode(row);
      if(deliveryWorker!==(item.policy?.approval==='verified_delivery_defaults')||
        !deliveryTransferInScope(item,body.task_ids)||(body.task_ids&&!body.task_ids.includes(item.task?.id))) continue;
      if(deliveryWorker && item.policy?.sequence==='pr_first'&&!item.pr_number&&
        !initialPathsFor(access,repository,item.task,clock())) continue;
      if(deliveryWorker&&['repair_proof','repair_advance'].includes(item.transfer?.kind)){
        const proof=await pendingRepairProof({query,scope:[owner,namespace,repository],run:item,
          row:await candidateRow(item.task?.id),grant:activeVerifierGrant(access,repository,clock()),now:clock()});
        if(!exactTransferProof(proof,item.transfer.proof)) continue;
      }
      run=item;
      break;
    }
    if (!run) return success({ job: null });
    body = { ...body, id: run.id, expected_version: run.version };
  }
  if (body?.op === 'list') {
    if (body.task_id !== undefined && !taskId(body.task_id)) return errors(400, 'Invalid Task identity');
    const rows = await query(`SELECT record FROM integration_runs WHERE owner_id = ? AND namespace = ?
      AND (? IS NULL OR task_id = ?) ORDER BY updated_at DESC, id DESC LIMIT 100`,
    ...scope, body.task_id ?? null, body.task_id ?? null).all();
    return success({ access, runs: rows.results.map(decode) });
  }
  if (body?.op === 'get' && uuid(body.id)) {
    const run = await get(body.id);
    if (!run) return errors(404, 'Integration run not found');
    const history = await query(`SELECT event FROM integration_events WHERE owner_id = ? AND namespace = ?
      AND integration_id = ? ORDER BY version DESC LIMIT ?`, ...scope, run.id, maxEvents).all();
    return success({ access, run, events: history.results.map(row => JSON.parse(row.event)).map(({ digest, ...event }) => event) });
  }

  const action = actionFor(body);
  if (!action) return errors(400, 'Invalid integration operation');
  if (action.op === 'merge' && !access.merge_enabled) return errors(403, 'Merge write authorization is unavailable');
  if (action.op === 'publish' && !access.publish_enabled) return errors(403, 'Pull request publication authorization is unavailable');
  if (['repair_source','arm_repair'].includes(action.op) && !access.repair_enabled) return errors(403, 'Codex source repair authorization is unavailable');
  if (action.op === 'rerun_job' && (!access.ci_enabled || !rerunJob)) return errors(403, 'CI rerun authorization is unavailable');
  if (action.op === 'arm_ci_reruns' && (!access.ci_enabled || !rerunJob)) return errors(403, 'CI rerun authorization is unavailable');
  const digest = await sha256(JSON.stringify(action));
  const replay = async () => {
    const previous = await receipt(action.operation_id);
    if (!previous) return null;
    if (JSON.parse(previous.event).digest !== digest) return errors(409, 'Operation identity already used');
    const priorRun = await get(previous.integration_id);
    if (!deliveryTransferInScope(priorRun)) return errors(403,'Task is outside the automatic delivery scope');
    return success({ access, run: priorRun, replayed: true });
  };
  const previous = await replay();
  if (previous) return previous;
  const at = new Date(now).toISOString();
  const makeEvent = (run, operation, kind, inputDigest) => ({
    operation_id: operation, digest: inputDigest, actor: kind.endsWith('_response') ? 'github' : worker || automation ? 'executor' : 'owner',
    at, kind, state: run.state, reason: run.evidence?.reason ?? null, head_sha: run.head_sha,
    base_sha: run.evidence?.base_sha ?? null, pr_number: run.pr_number, version: run.version,
    ...(run.merge_attempt ? { merge_attempt: run.merge_attempt } : {}),
    ...(kind.startsWith('publication_') ? { publication: run.publication } : {}),
    ...(kind.startsWith('transfer_') ? { transfer_status: run.transfer?.status } : {}),
    ...(kind.startsWith('source_repair_') ? { source_repair: run.source_repairs?.at(-1) } : {}),
    ...(kind.startsWith('source_repair_') && run.policy.auto_source_repair ? { automatic_policy:run.policy.auto_source_repair } : {}),
    ...(kind.startsWith('ci_auto_') ? { automatic_policy:run.policy.auto_ci_reruns } : {}),
    ...(kind === 'ci_logs_observed' ? { log_diagnostics:run.log_diagnostics } : {}),
    ...(['repair_reserved','repair_response'].includes(kind) ? { ci_repair:run.repair_attempts?.at(-1) } : {}),
    ...(['retry', 'rerun_job'].includes(action.op) ? { feedback: action.feedback } : {}),
    ...(kind.startsWith('repair_') ? { repair_attempt: run.repair_attempts?.at(-1) } : {}),
  });
  const update = async (run, version, operation = action.operation_id, kind = action.op, inputDigest = digest) => {
    // Grant observation only at a new automatic, independently reviewed merge observation.
    // An already-merged row never gets a retrospective permit.
    if(access.landed_collection_enabled===true&&automation?.purpose==='full'&&namespace==='live'&&
        ['merge_response','refresh'].includes(kind)&&run.state==='merged'&&current.state!=='merged'&&
        run.merge_attempt?.checks?.length&&automation.tree===run.evidence?.tree_sha&&
        await Promise.resolve().then(automation.guard).catch(()=>false)) {
      const observation=mintLandedObservation({run,repository,taskVersion:automation.task_version,now:clock()});
      if(observation)run.landed_observation=observation;
    }
    return query(
    `UPDATE integration_runs SET pr_number = ?, head_sha = ?, state = ?, version = ?, updated_at = ?, record = ?, event = ?
      WHERE owner_id = ? AND namespace = ? AND id = ? AND version = ? RETURNING record`,
    run.pr_number, run.head_sha, run.state, run.version, at, JSON.stringify(run), JSON.stringify(makeEvent(run, operation, kind, inputDigest)),
    ...scope, run.id, version,
  ).first();
  };
  const conflict = async () => await replay() ?? errors(409, 'Integration changed or the exact source already has an integration run');

  if (action.op === 'start') {
    const source = action.task_id ? await candidateRow(action.task_id) : null;
    const task = automation?.authorization==='scoped_independent_verifier' ?
      eligibleDeliveryCandidate(source,repository,activeVerifierGrant(access,repository,now)) : acceptedCandidate(source,repository);
    if (action.task_id && (!task || (action.head_sha && action.head_sha !== task.head_sha))) {
      return errors(409, 'A current owner-accepted Task candidate is required');
    }
    if (automation && (!await automation.guard() || source?.version!==automation.task_version))
      return errors(409,'The delivery candidate changed during enrollment');
    const laneGrant=automation?.authorization==='scoped_independent_verifier' && activeVerifierGrant(access,repository,clock());
    if(automation?.stagedPolicy?.sequence==='pr_first'&&!initialPublicationPaths(laneGrant?.initial_publication_paths))
      return errors(409,'PR-first publication needs an explicit initial file allowlist. No candidate was uploaded.');
    const run = {
      ...(laneGrant?.task_id===task?.id && positive(laneGrant?.lane_ruleset_id) ?
        {same_pull_lane:{ruleset_id:laneGrant.lane_ruleset_id}} : {}),
      id: action.operation_id, version: 1, repository, target: 'main', created_at: at,
      task:automation ? {...task,tree_sha:automation.tree,delivery_task_version:automation.task_version} : task, head_sha: task?.head_sha ?? action.head_sha, pr_number: action.pr_number ?? null,
      state: 'awaiting_pr', policy: { approval: automation ? 'verified_delivery_defaults' : 'explicit_owner_confirmation', repair_limit: action.repair_limit,
        ...(access.automatic_delivery_pool_guard?{automatic_lease_pool:true}:{}),
        ...(automation?.stagedPolicy?{sequence:automation.stagedPolicy.sequence,verifier_policy_id:automation.stagedPolicy.id}:{}) },
    };
    const existingPull=laneGrant?.task_id===task?.id?laneGrant?.existing_pr:undefined;
    if(existingPull!==undefined) {
      if(!validExistingPullScope(existingPull)||automation.purpose!=='full'||automation.stagedPolicy||
          run.head_sha!==existingPull.head_sha||!github.existingPullSource)
        return errors(409,'Existing pull request scope does not match the independently reviewed candidate.');
      const proof=await github.existingPullSource(run.task,existingPull);
      if(proof?.pr_number!==existingPull.number||proof.tree_sha!==run.task.tree_sha)
        return errors(409,'GitHub did not verify the single authorized protected pull request.');
      run.pr_number=proof.pr_number;
      run.published_branch=task.branch;
      run.adopted_existing_pr=existingPull;
      run.adopted_source={branch:task.branch,tree_sha:proof.tree_sha};
      const evidence=await github.inspect({...run,expected_base:existingPull.base_sha});
      if(!adoptedEvidenceCurrent(run,evidence)||evidence.state==='merged'||
          ['identity','head_drift','base_drift','permission','repository_or_credential','transport','rate_limited'].includes(evidence.reason)||
          !await automation.guard())
        return errors(409,'The existing pull request identity changed during adoption.');
      applyEvidence(run,evidence);
    } else if (run.pr_number) {
      applyEvidence(run, await github.inspect(run));
    }
    try {
      const inserted = await query(`INSERT INTO integration_runs
        (owner_id, namespace, id, task_id, task_attempt_id, head_sha, pr_number, state, version, updated_at, record, event)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ? IS NULL OR EXISTS (SELECT 1 FROM proposals p WHERE p.owner_id = ? AND p.namespace = ? AND p.task_id = ? AND p.version = ?
          AND NOT ${retainedLane})
        RETURNING record`, ...scope, run.id, task?.id ?? null, task?.attempt_id ?? null, run.head_sha, run.pr_number,
      run.state, run.version, at, JSON.stringify(run), JSON.stringify(makeEvent(run, action.operation_id, 'start', digest)),
      task?.id ?? null, ...scope, task?.id ?? null, source?.version ?? null).first();
      return inserted ? { status: 201, body: { access, run } } : conflict();
    } catch (error) {
      if (!/unique constraint/i.test(String(error))) throw error;
      return conflict();
    }
  }

  const current = await get(action.id);
  if (!current) return errors(404, 'Integration run not found');
  if (!deliveryTransferInScope(current)) return errors(403,'Task is outside the automatic delivery scope');
  if (worker && (deliveryWorker !== (current.policy?.approval==='verified_delivery_defaults'))) return errors(403,'Transfer authority does not match the run');
  if (current.version !== action.expected_version) return conflict();
  // A recorded adoption can be observed or stopped, never retargeted,
  // republished or moved by generic repair/transfer operations.
  if(current.adopted_existing_pr&&(action.op!=='stop'&&
      (!adoptedOperations.has(action.op)||!adoptedBindingCurrent(current))))
    return errors(409,'Adopted pull request identity is immutable; this operation is not allowed.');
  if(action.op!=='stop'&&isStaged(current.policy?.sequence)&&current.same_pull_advance?.status==='observed'&&
    (current.delivery_generation_advance||
      JSON.parse((await candidateRow(current.task?.id))?.engine??'null')?.delivery_generation_id))
    return errors(409,'This protected PR is owned by its exact delivery-generation ledger');
  if (action.op==='verify_landed') {
    if (!automation || current.state!=='merged' || !current.merge_attempt?.checks?.length ||
        !isRevision(current.evidence?.merged_sha) || !await automation.guard()) return errors(409,'Exact automatic merge receipt required');
    const landed_ci=await github.inspectLanded(current.evidence.merged_sha,automation.tree,current.merge_attempt.checks);
    const next={...current,landed_ci,version:current.version+1};
    return await update(next,current.version,action.operation_id,'landed_ci_observed')
      ? success({access,run:next}):conflict();
  }
  if (merged(current)) return errors(409, 'The integration already has verified merge evidence');
  const scopedInitial=current.policy?.sequence==='pr_first'&&!current.pr_number;
  const initialAllowed=()=>initialPathsFor(access,repository,current.task,clock());
  const initialReceiptFor=async(paths,tree=current.task?.tree_sha)=>{
    const allowed=initialAllowed();
    return allowed&&tree===current.task?.tree_sha&&
      samePaths(allowed,current.transfer?.initial_scope??[])?
      initialPublicationReceipt({repository,task:current.task,tree,paths,allowed}):null;
  };
  const validatedInitial=async()=>{
    const saved=current.transfer?.initial_receipt;
    const exact=saved&&await initialReceiptFor(saved.paths);
    return Boolean(exact&&exact.digest===saved.digest);
  };
  if(scopedInitial&&action.op==='attach')return errors(409,'Use authorized PR-first publication; a manual PR cannot replace its initial scope proof.');
  const repairWork=current.transfer?.kind==='repair_proof'||current.transfer?.kind==='repair_advance';
  const currentProof=async()=>pendingRepairProof({query,scope:[owner,namespace,repository],run:current,
    row:await candidateRow(current.task?.id),grant:activeVerifierGrant(access,repository,clock()),now:clock()});
  const sourceView=proof=>({id:proof.task_id,head_sha:proof.candidate_sha,parent_sha:proof.chain?.at(-2)??proof.head_sha,
    branch:proof.retained_branch,tree_sha:proof.tree_sha});
  // A claim is only a lease. Once a write is armed it must be reconciled.
  const claimable=transfer=>transfer.status==='queued' || (transfer.status==='claimed' && Date.parse(transfer.expires_at)<=now);
  const writeRepair=(next,kind)=>update({...next,version:current.version+1},current.version,action.operation_id,kind)
    .then(record=>record?success({access,run:decode(record)}):conflict());
  async function repairDeliveryAllowed() {
    const {body:policy}=await deliveryPolicy({db,owner,namespace,repository,access,worker:false,body:{op:'delivery_policy'}});
    return Boolean(policy?.settings.auto_pr&&policy.settings.auto_ci);
  }
  if(['queue_repair_proof','queue_repair_advance','reconcile_repair_proof'].includes(action.op)) {
    if(!automation?.repairPhase || !access.transfer_enabled || !access.publish_enabled)
      return errors(403,'Internal repair delivery authorization required');
    const proof=await currentProof();
    if(!proof || current.same_pull_advance || (action.op==='queue_repair_proof'&&repairWork))
      return errors(409,'Exact reviewed Task repair is not available');
    if(!await repairDeliveryAllowed())return errors(409,'Repair publication is off');
    const transfer={status:'queued',kind:'repair_proof',at,branch:proof.proof_branch,repair_id:proof.id,repair_task:sourceView(proof),
      repair_paths:proof.paths,proof};
    if(action.op==='reconcile_repair_proof') {
      const transfer=current.transfer;
      if(transfer?.kind!=='repair_proof'||!exactTransferProof(proof,transfer.proof)||
          !(transfer.status==='unknown'||(transfer.status==='sending'&&Date.parse(transfer.expires_at)<=now)))return conflict();
      const frozen=await github.publicationSource(transfer.repair_task,transfer.branch);
      if(!frozen.available||!frozen.branch_exists||frozen.pr_number||frozen.tree_sha!==proof.tree_sha)return errors(409,'Exact repair proof not visible yet');
      return writeRepair({...current,transfer:{...transfer,status:'verified'}},'transfer_repair_proof_reconciled');
    }
    if(action.op==='queue_repair_proof')return writeRepair({...current,transfer},'transfer_repair_proof_queued');
    if(current.transfer?.kind!=='repair_proof'||current.transfer.status!=='verified'||!exactTransferProof(proof,current.transfer.proof))
      return errors(409,'Exact frozen repair proof is not available');
    return writeRepair({...current,transfer:{...transfer,kind:'repair_advance',
      advance:{branch:current.published_branch,previous_head:current.head_sha,tree_sha:proof.tree_sha,pr_number:current.pr_number,
        ...(isStaged(current.policy?.sequence)?{exact_cas:true}:{}),
        ...(proof.chain?{chain:[...proof.chain]}:{})}}},
      'transfer_repair_advance_queued');
  }
  if(worker&&repairWork) {
    if(!deliveryWorker)return errors(403,'Repair delivery requires the dedicated worker');
    const transfer=current.transfer;
    if(action.op==='integration_claim') {
      if(!claimable(transfer)||(transfer.advance?.exact_cas&&!action.supports_exact_cas)|| !exactTransferProof(await currentProof(),transfer.proof))return success({job:null});
      const claimed={...transfer,status:'claimed',worker_id:action.worker_id,claim_id:action.operation_id,
        expires_at:new Date(now+transferLeaseMs).toISOString()};
      const result=await writeRepair({...current,transfer:claimed},'transfer_repair_claimed');
      return result.status===200?success({job:asJob(result.body.run,claimed)}):result;
    }
    if(transfer.worker_id!==action.worker_id||transfer.claim_id!==action.claim_id||Date.parse(transfer.expires_at)<=now)
      return errors(409,'Repair transfer claim is invalid or expired');
    const proof=transfer.proof, source=transfer.repair_task;
    if(action.op==='integration_begin') {
      if(transfer.status!=='claimed'||proof.tree_sha!==action.tree_sha||!exactTransferProof(await currentProof(),proof))
        return errors(409,'Reviewed repair evidence changed');
      if(transfer.kind==='repair_advance') {
        const grant=activeVerifierGrant(access,repository,clock());
        const input={integration_id:current.id,pr_number:current.pr_number,branch:current.published_branch,
          prior:current.head_sha,candidate:proof.candidate_sha,tree:proof.tree_sha,base:current.evidence.base_sha,
          proof_branch:proof.proof_branch,repair_id:proof.id,lane_ruleset_id:grant?.lane_ruleset_id,...(proof.chain?{chain:proof.chain}:{})};
        const observation=await github.samePullSource?.(input);
        const scoped=await github.repairDiffAllowed?.(input.prior,input.candidate,proof.paths,proof.chain);
        if(!scoped||!exactTransferProof(await currentProof(),proof))return errors(409,'Repair does not match recorded allowed changes');
        const reserved=reserveSamePullAdvance({run:current,source:proof,
          grant:{...grant,repository,integration_id:current.id,pr_number:current.pr_number,head_sha:input.prior,base_sha:input.base},
          observation,now:clock(),operation_id:action.operation_id});
        if(!reserved||!await repairDeliveryAllowed())return errors(409,'The original PR could not be pinned for repair');
        return writeRepair({...reserved,transfer:{...transfer,status:'sending'}},'transfer_repair_advance_begun');
      }
      const frozen=await github.publicationSource(source,transfer.branch);
      const verified=frozen.available&&frozen.branch_exists&&frozen.tree_sha===proof.tree_sha&&!frozen.pr_number;
      if(!verified&&!(frozen.transfer_required||(frozen.available&&!frozen.branch_exists&&frozen.tree_sha===proof.tree_sha))||
          (!verified&&action.shallow_base&&!await github.transferAnchor(action.shallow_base))||
          !exactTransferProof(await currentProof(),proof)||!await repairDeliveryAllowed())return errors(409,'Protected repair proof ref not confirmed');
      return writeRepair({...current,transfer:{...transfer,status:verified?'verified':'sending'}},'transfer_repair_proof_begun');
    }
    if(action.op!=='integration_report'||!['claimed','sending'].includes(transfer.status))return conflict();
    if(transfer.kind==='repair_advance') {
      if(current.same_pull_advance?.status==='reserved')return success({access,run:current});
      return writeRepair({...current,transfer:{...transfer,status:'failed'}},'transfer_repair_advance_not_sent');
    }
    const frozen=transfer.status==='sending'?await github.publicationSource(source,transfer.branch):null;
    const verified=frozen?.available&&frozen.branch_exists&&frozen.tree_sha===proof.tree_sha&&!frozen.pr_number;
    return writeRepair({...current,transfer:{...transfer,status:verified?'verified':transfer.status==='sending'?'unknown':'failed'}},
      'transfer_repair_proof_readback');
  }
  const sameCandidate = async () => {
    if (automation && (!automation.guard || !await automation.guard())) return false;
    if (!current.task) return true;
    const latest=await candidateRow(current.task.id);
    if(current.same_pull_advance?.status==='observed') return !!(automation &&
      await observedRepairReview({query,scope:[owner,namespace,repository],row:latest,run:current,
        grant:activeVerifierGrant(access,repository,clock()),now:clock()}));
    if (current.task.authorization!=='scoped_independent_verifier')
      return acceptedCandidate(latest,repository)?.attempt_id===current.task.attempt_id;
    if (!automation && !deliveryWorker) return false;
    const candidate=eligibleDeliveryCandidate(latest,repository,activeVerifierGrant(access,repository,clock()));
    const activeGrant=activeVerifierGrant(access,repository,clock());
    if(current.same_pull_lane && activeGrant?.lane_ruleset_id!==current.same_pull_lane.ruleset_id)return false;
    const staged=isStaged(current.policy.sequence)?current.policy.verifier_policy_id:null;
    if(isStaged(current.policy.sequence)) {
      const policy=await taskDeliverySequence(query,[owner,namespace,repository],candidate);
      if(!staged||policy?.id!==staged||policy.sequence!==current.policy.sequence||
        !activeSequence(policy,access,candidate,repository,clock())) return false;
    }
    const prePublication=prePublicationPurpose(current.policy.sequence);
    const purpose=staged && (!current.pr_number ||
      (action.op==='rerun_job'&&automation?.purpose===prePublication))?prePublication:'full';
    return candidate?.attempt_id===current.task.attempt_id && candidate.authorization===current.task.authorization &&
      latest.version===current.task.delivery_task_version &&
      await deliveryReview(query,[owner,namespace,repository],latest,candidate,{purpose,policyId:staged}).then(proof=>proof?.tree===current.task.tree_sha) &&
      activeVerifierGrant(access,repository,clock())?.task_id===current.task.id;
  };
  if (!await sameCandidate() && !['stop', 'refresh','repair_tick','ci_tick','disarm_ci_reruns','repair_claim','integration_claim'].includes(action.op)) {
    return errors(409, 'Task acceptance changed. A new review and integration run are required');
  }
  // Once an exact repair advance is on record, no merge, retry, or
  // stop can obscure a possibly successful remote write. Refresh only reads
  // the pinned repository; the existing CAS persists the observed state.
  const advancing=current.same_pull_advance;
  if(advancing?.status==='reserved') {
    if(action.op!=='refresh'||!github.samePullSource)return errors(409,'Reconcile the reserved same-PR update first');
    const observation=await github.samePullSource({integration_id:current.id,pr_number:advancing.pr_number,
      branch:advancing.branch,prior:advancing.prior,candidate:advancing.candidate,tree:advancing.tree,base:advancing.base,
      proof_branch:advancing.proof_branch,repair_id:advancing.repair_id,lane_ruleset_id:advancing.lane_ruleset_id,
      ...(advancing.chain?{chain:advancing.chain}:{})});
    const reconciled=settleSamePullAdvance({run:current,operation_id:advancing.operation_id,observation});
    if(!reconciled) {
      const blocker=observation?.head_sha===advancing.prior?'prior_head_still_observed':'exact_readback_unavailable';
      if(!(Date.parse(current.transfer?.expires_at)<=now)||advancing.blocker===blocker)
        return errors(409,'GitHub has not confirmed the exact repaired head on this PR');
      return writeRepair({...current,same_pull_advance:{...advancing,blocker}},'same_pull_advance_blocked');
    }
    delete reconciled.same_pull_advance.blocker;
    const advanced={...reconciled,version:current.version+1};
    return await update(advanced,current.version,action.operation_id,'same_pull_advance_observed','github-readback')
      ? success({access,run:advanced}) : conflict();
  }
  const next = { ...current, version: current.version + 1 };
  const repair = activeRepair(current);
  const ciPolicy = current.policy.auto_ci_reruns;
  const ciRepair = current.repair_attempts?.at(-1);
  const setCIPolicy = (status, reason, nextPoll = now+60_000) => {
    if (ciPolicy) next.policy = { ...current.policy, auto_ci_reruns:{ ...ciPolicy, status, reason,
      next_poll_at:nextPoll } };
  };
  const reconcileCI = () => {
    if (ciRepair && unresolvedCI.has(ciRepair.status) && next.evidence?.workflows?.some(run =>
      run.run_id === ciRepair.run_id && run.workflow_id === ciRepair.workflow_id && run.head_sha === ciRepair.head_sha &&
      run.attempt > ciRepair.run_attempt)) {
      next.repair_attempts = [...current.repair_attempts.slice(0,-1), {...ciRepair,status:'observed'}];
    }
    return unresolvedCI.has(next.repair_attempts?.at(-1)?.status);
  };
  const stoppedRepair = action.op === 'repair_report' && current.source_repairs?.find(item =>
    item.status === 'stopped' && item.id === action.repair_id && item.worker_id === action.worker_id &&
    item.claim_id === action.claim_id && item.started_at && !item.usage);
  const replaceRepair = changes => {
    next.source_repairs = current.source_repairs.map(item => item.id === repair.id ? { ...item, ...changes } : item);
    return next.source_repairs.find(item => item.id === repair.id);
  };
  async function planRepair(paths, feedback, auto, inspected = current) {
    if (repair || current.stopped || inspected.state !== 'blocked' || !current.pr_number || !canSubmit(current) ||
        unresolvedCI.has(ciRepair?.status) ||
        inspected.evidence?.reason !== 'ci_failure') return errors(409, 'A confirmed source failure and an idle integration are required');
    const attempts = current.source_repairs ?? [];
    if (repairsUsed(current) >= current.policy.repair_limit) return errors(409, 'Integration repair limit reached');
    if (attempts.some(item => ['failed','stopped'].includes(item.status) && item.started_at && !item.usage?.complete)) {
      return errors(409, 'Earlier source repair usage is incomplete and its budget cannot be reconciled');
    }
    const tokens = attempts.reduce((sum,item)=>sum+(item.usage?.total_tokens ?? 0),0);
    const tokenBudget = Math.min(sourceBudget.tokens, current.policy.repair_limit * sourceBudget.tokens - tokens);
    if (tokenBudget < 10_000) return errors(409, 'The integration source repair token budget is exhausted');
    const diagnostics = await github.repairSource(inspected,{includeLogs:true,allowedPaths:paths});
    if (!diagnostics || !paths.every(path => diagnostics.paths.includes(path)) || !await sameCandidate()) {
      return errors(409, 'Source diagnostics or the approved paths no longer match the exact GitHub head');
    }
    const fingerprint = await repairFingerprint(diagnostics);
    if (attempts.some(item => item.fingerprint === fingerprint && item.feedback === feedback)) {
      return errors(409, 'This source failure already has a repair with the same owner feedback');
    }
    next.source_repairs = [...attempts, { id:action.operation_id, kind:'source_repair', status:'queued', at,
      head_sha:current.head_sha, base_sha:diagnostics.base_sha, pr_number:current.pr_number, paths, feedback,
      jobs:diagnostics.jobs, fingerprint, max_tokens:tokenBudget, max_minutes:sourceBudget.minutes,
      ...(auto ? { authorization_id:auto.id } : {}) }];
    next.state = 'repairing';
    return null;
  }
  function eligibleCIJobs(evidence) {
    return (evidence.jobs ?? []).filter(job => job.infrastructure && job.head_sha === current.head_sha &&
      !(current.repair_attempts ?? []).some(item => item.job_id === job.job_id && item.run_id === job.run_id &&
        item.run_attempt === job.attempt && item.head_sha === job.head_sha));
  }
  function withinBackoff() {
    const attempts = current.repair_attempts ?? [];
    return attempts.length && now - Date.parse(attempts.at(-1).at) < repairBackoff * 2 ** (attempts.length - 1);
  }
  async function submitIntegrationRerun(job, evidence, authorization) {
    const receipt = { id:action.operation_id, kind:'ci_job_rerun', status:'reserved', at,
      head_sha:job.head_sha, base_sha:evidence.base_sha, run_id:job.run_id, workflow_id:job.workflow_id,
      job_id:job.job_id, run_attempt:job.attempt, ...(authorization ? {authorization_id:authorization.id} : {}) };
    const prior = next.repair_attempts ?? [];
    applyEvidence(next, evidence);
    next.state = 'repairing';
    next.repair_attempts = [...prior, receipt];
    if (!await update(next,current.version,action.operation_id,'repair_reserved')) return conflict();
    let status = 'unknown';
    try {
      if (!await sameCandidate() || (github.rerunTarget && !await github.rerunTarget(next))) status = 'rejected';
      else {
        const result = await rerunJob(job,receipt.id);
        if (['accepted','observed'].includes(result.body?.operation?.state)) status = 'submitted';
        if (result.body?.operation?.state === 'rejected' || [400,401,403,404,422].includes(result.status)) status = 'rejected';
      }
    } catch { /* An uncertain write remains fenced until a new exact workflow attempt is observed. */ }
    next.repair_attempts = [...prior, {...receipt,status}];
    if (status === 'rejected') {
      next.state = 'blocked';
      if (ciPolicy?.status === 'armed') setCIPolicy('disarmed','rerun_rejected');
    }
    next.version += 1;
    return await update(next,next.version-1,crypto.randomUUID(),'repair_response','ci-operation-receipt')
      ? success({access,run:next}) : success({access,run:await get(current.id)});
  }

  try {
    if (stoppedRepair && action.status === 'failed' && action.usage && action.session_id && action.turn_id) {
      next.source_repairs = current.source_repairs.map(item => item.id === stoppedRepair.id ? { ...item,
        session_id:action.session_id, turn_id:action.turn_id, usage:action.usage, execution_identity:action.execution_identity } : item);
      return await update(next, current.version, action.operation_id, 'source_repair_usage_reconciled')
        ? success({ access, run: next }) : conflict();
    }
    if (action.op === 'arm_ci_reruns') {
      if (repair || current.stopped || !current.pr_number || !['checking','blocked'].includes(current.state) ||
          !canSubmit(current) || unresolvedCI.has(ciRepair?.status) || repairsUsed(current) >= current.policy.repair_limit ||
          current.head_sha !== action.head_sha || current.evidence?.base_sha !== action.base_sha ||
          stopAutomation.has(current.evidence?.reason) || current.evidence?.reason === 'ci_failure') {
        return errors(409,'Confirm an eligible head and base before authorizing automatic infrastructure reruns');
      }
      next.policy = {...current.policy, auto_ci_reruns:{id:action.operation_id,status:'armed',armed_at:at,
        expires_at:now+30*60_000,next_poll_at:now,head_sha:action.head_sha,base_sha:action.base_sha}};
      return await update(next,current.version,action.operation_id,'ci_auto_armed') ? success({access,run:next}) : conflict();
    }
    if (action.op === 'disarm_ci_reruns') {
      if (ciPolicy?.status !== 'armed') return conflict();
      if (ciRepair?.status === 'reserved' && now - Date.parse(ciRepair.at) < 45_000) {
        return errors(409,'The reserved rerun is being submitted. Disarm after submission returns.');
      }
      setCIPolicy('disarmed','owner_disarmed');
      return await update(next,current.version,action.operation_id,'ci_auto_disarmed') ? success({access,run:next}) : conflict();
    }
    if (action.op === 'ci_tick') {
      if (ciPolicy?.status !== 'armed') return conflict();
      if (ciPolicy.expires_at <= now || ciPolicy.head_sha !== current.head_sha || current.stopped || repair ||
          !canSubmit(current) || !await sameCandidate()) setCIPolicy('disarmed','scope_ended');
      else if (ciRepair?.status === 'reserved' && now - Date.parse(ciRepair.at) < 45_000) {
        return success({run:current});
      } else {
        const evidence = await github.inspect({...current,expected_base:ciPolicy.base_sha});
        applyEvidence(next,evidence);
        const unresolved = reconcileCI();
        if (unresolved && evidence.state==='merge_ready') next.state = 'repairing';
        if (stopAutomation.has(evidence.reason) || evidence.reason === 'ci_failure' ||
            ['merge_ready','merged'].includes(evidence.state)) setCIPolicy('disarmed',evidence.reason ?? evidence.state);
        else if (evidence.reason==='rate_limited') {
          if (unresolved) next.state='repairing';
          const retryAt = Number.isSafeInteger(evidence.retry_at) && evidence.retry_at>now ? evidence.retry_at : now+5*60_000;
          setCIPolicy('armed','rate_limited',Math.min(ciPolicy.expires_at,Math.max(now+60_000,retryAt)));
        }
        else if (unresolved) {
          next.state = 'repairing';
          setCIPolicy('armed','awaiting_rerun_readback');
        } else if (repairsUsed(current) >= current.policy.repair_limit) setCIPolicy('exhausted','repair_limit');
        else if (evidence.reason === 'ci_infrastructure' && evidence.base_sha !== ciPolicy.base_sha) {
          setCIPolicy('disarmed','base_drift');
        } else if (evidence.reason === 'ci_infrastructure') {
          const job = eligibleCIJobs(evidence).find(item=>item.required_check === true);
          if (!job) setCIPolicy('disarmed','no_new_required_transient_job');
          else if (!withinBackoff()) {
            setCIPolicy('armed','rerun_reserved');
            return submitIntegrationRerun(job,evidence,ciPolicy);
          } else setCIPolicy('armed','backoff');
        } else setCIPolicy('armed',evidence.reason ?? 'checking');
      }
      return await update(next,current.version,action.operation_id,'ci_auto_checked') ? success({access,run:next}) : conflict();
    }
    if (action.op === 'inspect_logs') {
      if (repair || current.stopped || current.evidence?.reason !== 'ci_failure' || !current.pr_number) {
        return errors(409,'Confirm the failed source checks before reading failed-step diagnostics');
      }
      const evidence = await github.repairSource(current,{includeLogs:true});
      if (!evidence || !await sameCandidate()) return errors(409,'The exact PR head, base or workflow attempt could not be reconfirmed');
      next.log_diagnostics = { ...evidence, observed_at:at };
      return await update(next,current.version,action.operation_id,'ci_logs_observed') ? success({access,run:next}) : conflict();
    }
    if (action.op === 'arm_repair') {
      if (repair || current.stopped || !current.pr_number || !['checking','blocked'].includes(current.state) ||
          !canSubmit(current) || current.head_sha !== action.head_sha || current.evidence?.base_sha !== action.base_sha ||
          repairsUsed(current) >= current.policy.repair_limit ||
          ['policy','identity','permission','repository_or_credential','head_drift','base_drift','merge_conflict']
            .includes(current.evidence?.reason)) return errors(409, 'Confirm an eligible pending source head and base');
      next.policy = { ...current.policy, auto_source_repair: { id:action.operation_id, status:'armed', armed_at:at,
        expires_at:now+30*60_000, next_poll_at:now, head_sha:action.head_sha, base_sha:action.base_sha,
        paths:action.paths, feedback:action.feedback } };
      return await update(next, current.version, action.operation_id, 'source_repair_armed') ? success({ access, run: next }) : conflict();
    }
    if (action.op === 'repair_tick') {
      const policy = current.policy.auto_source_repair;
      if (policy?.status !== 'armed') return conflict();
      let result = 'armed';
      let reason;
      if (policy.expires_at <= now || repair || policy.head_sha !== next.head_sha || !canSubmit(current) ||
          current.stopped || !await sameCandidate()) {
        result = 'disarmed';
      } else {
        applyEvidence(next, await github.inspect({ ...current, expected_base:policy.base_sha }));
        if (next.evidence.reason === 'ci_failure') {
          const denied = await planRepair(policy.paths, policy.feedback, policy, next);
          result = denied ? 'disarmed' : 'used';
          reason = denied?.body.error;
        } else if (next.state === 'merged' || next.state === 'merge_ready' ||
            ['policy','identity','permission','repository_or_credential','head_drift','base_drift','merge_conflict']
              .includes(next.evidence.reason)) result = 'disarmed';
      }
      next.policy = { ...current.policy, auto_source_repair:{ ...policy, status:result, ...(reason ? { reason } : {}),
        next_poll_at:now+60_000 } };
      const event = result === 'used' ? 'source_repair_auto_queued' : 'source_repair_policy_checked';
      return await update(next, current.version, action.operation_id, event) ? success({ run: next }) : conflict();
    }
    if (action.op === 'repair_source') {
      const denied = await planRepair(action.paths, action.feedback, null);
      if (denied) return denied;
      if (current.policy.auto_source_repair?.status === 'armed') {
        next.policy = {...current.policy, auto_source_repair:{...current.policy.auto_source_repair,status:'disarmed'}};
      }
      return await update(next, current.version, action.operation_id, 'source_repair_queued') ? success({ access, run: next }) : conflict();
    }
    if (action.op === 'review_repair') {
      if (repair?.status !== 'awaiting_review' || repair.id !== action.repair_id || repair.candidate_sha !== action.candidate_sha ||
          repair.tree_sha !== action.tree_sha || repair.head_sha !== current.head_sha || !canSubmit(current)) {
        return errors(409, 'Confirm the exact repair candidate and tree');
      }
      if (action.decision === 'approve') {
        const diagnostics = await github.repairSource(current);
        const fingerprint = diagnostics && await repairFingerprint(diagnostics);
        if (fingerprint !== repair.fingerprint || !await sameCandidate()) return errors(409, 'The original source evidence changed before review');
      }
      replaceRepair({ status: action.decision === 'approve' ? 'approved' : 'rejected', reviewed_at: at });
      if (action.decision === 'reject') next.state = 'blocked';
      else {
        next.reviewed_source = { id: 'task_' + repair.id, repair_id: repair.id, head_sha: repair.candidate_sha,
          parent_sha: repair.head_sha, branch: 'codex/aads-task-' + repair.id, tree_sha: repair.tree_sha };
        next.original_head_sha = current.original_head_sha ?? current.head_sha;
        next.head_sha = repair.candidate_sha;
        next.pr_number = null;
        next.state = 'awaiting_pr';
        for (const field of ['published_branch','publication','transfer','merge_attempt','evidence','log_diagnostics']) delete next[field];
        if (ciPolicy?.status === 'armed') setCIPolicy('disarmed','source_changed');
      }
      return await update(next, current.version, action.operation_id, 'source_repair_reviewed') ? success({ access, run: next }) : conflict();
    }
    if (repairing) {
      if (!repair || current.stopped) return errors(409, 'No source repair is available');
      if (action.op === 'repair_claim') {
        if (repair.status !== 'queued') return conflict();
        if (!await sameCandidate()) {
          replaceRepair({status:'failed',finished_at:at,reason:'acceptance_changed'});
          next.state = 'blocked';
          return await update(next, current.version, action.operation_id, 'source_repair_scope_expired')
            ? success({job:null}) : conflict();
        }
        const claimed = replaceRepair({ status: 'claimed', worker_id: action.worker_id, claim_id: action.operation_id,
          expires_at: new Date(now + repair.max_minutes * 60_000).toISOString(),
          previous: (current.source_repairs ?? []).slice(0,-1).map(item=>({ head_sha:item.head_sha,
            status:item.status, feedback:item.feedback, candidate_sha:item.candidate_sha ?? null })) });
        return await update(next, current.version, action.operation_id, 'source_repair_claimed')
          ? success({ job: asJob(next, claimed) }) : conflict();
      }
      if (repair.id !== action.repair_id || repair.worker_id !== action.worker_id || repair.claim_id !== action.claim_id ||
          Date.parse(repair.expires_at) <= now) return errors(409, 'Source repair claim is invalid or expired');
      if (action.op === 'repair_begin') {
        if (repair.status !== 'claimed') return conflict();
        const diagnostics = await github.repairSource(current);
        const fingerprint = diagnostics && await repairFingerprint(diagnostics);
        if (fingerprint !== repair.fingerprint || !repair.paths.every(path => diagnostics.paths.includes(path)) ||
            !await sameCandidate()) return errors(409, 'The repair head or failing CI attempt has changed');
        replaceRepair({ status: 'running', started_at: at });
        return await update(next, current.version, action.operation_id, 'source_repair_begun') ? success({ run: next }) : conflict();
      }
      if (repair.status !== 'running' && !(repair.status === 'claimed' && action.status === 'failed')) return conflict();
      const valid = action.status === 'candidate' && action.candidate_sha !== repair.head_sha &&
        new Set(action.changed_paths).size === action.changed_paths.length &&
        action.changed_paths.every(path => repair.paths.includes(path)) && action.usage.total_tokens <= repair.max_tokens;
      replaceRepair({ status: valid ? 'awaiting_review' : 'failed', finished_at: at, usage: action.usage,
        session_id: action.session_id, turn_id: action.turn_id, execution_identity:action.execution_identity,
        ...(valid ? { candidate_sha: action.candidate_sha, tree_sha: action.tree_sha, changed_paths: action.changed_paths } : {}) });
      next.state = valid ? 'repairing' : 'blocked';
      return await update(next, current.version, action.operation_id, 'source_repair_finished') ? success({ run: next }) : conflict();
    }
    if (worker) {
      if (deliveryWorker && action.op!=='integration_report' &&
        (await candidateRow(current.task?.id ?? ''))?.version!==current.task?.delivery_task_version) return errors(409,'Task changed before local transfer');
      if (!sourceFor(current) || current.pr_number || current.stopped || !current.transfer) return errors(409, 'Transfer is no longer available');
      const transfer = current.transfer;
      if (action.op === 'integration_claim') {
        if (!claimable(transfer)) return conflict();
        if(scopedInitial&&(!deliveryWorker||!action.supports_initial_scope||!initialAllowed()))return success({job:null});
        if (!await sameCandidate()) {
          next.transfer = {...transfer,status:'failed',reason:'acceptance_changed'};
          return await update(next, current.version, action.operation_id, 'transfer_scope_expired')
            ? success({job:null}) : conflict();
        }
        next.transfer = { ...transfer, status: 'claimed', worker_id: action.worker_id, claim_id: action.operation_id,
          expires_at: new Date(now + transferLeaseMs).toISOString() };
        return await update(next, current.version, action.operation_id, 'transfer_claimed')
          ? success({ job: asJob(next, next.transfer) }) : conflict();
      }
      if (transfer.worker_id !== action.worker_id || transfer.claim_id !== action.claim_id ||
          Date.parse(transfer.expires_at) <= now) return errors(409, 'Transfer claim is invalid or expired');
      if (action.op === 'integration_begin') {
        if (transfer.status !== 'claimed') return conflict();
        const initial_receipt=scopedInitial?await initialReceiptFor(action.initial_paths,action.tree_sha):null;
        if(scopedInitial&&(!deliveryWorker||!initial_receipt))return errors(409,'Exact initial Git inventory is outside the authorized file scope.');
        const source = await github.publicationSource(sourceFor(current), transfer.branch);
        if (sourceFor(current).tree_sha && sourceFor(current).tree_sha !== action.tree_sha) return errors(409, 'Reviewed tree changed');
        if (!source.transfer_required && !(source.available && (source.branch_exists||current.same_pull_lane) && source.tree_sha === action.tree_sha)) {
          return errors(409, 'Protected candidate destination could not be reconfirmed');
        }
        if (source.branch_exists) {
          next.transfer = { ...transfer, status: 'verified', tree_sha: action.tree_sha, verified_at: at };
        } else {
          if (action.shallow_base && !await github.transferAnchor(action.shallow_base)) {
            return errors(409, 'GitHub did not confirm the shallow history boundary');
          }
          next.transfer = { ...transfer, status: 'sending', tree_sha: action.tree_sha };
        }
        if (!await sameCandidate() || !await deliveryTransferAllowed() || (scopedInitial&&
            (await initialReceiptFor(action.initial_paths,action.tree_sha))?.digest!==initial_receipt.digest))
          return errors(409, 'Task or delivery authorization changed before transfer');
        if(initial_receipt)next.transfer.initial_receipt=initial_receipt;
        return await update(next, current.version, action.operation_id, 'transfer_begin')
          ? success({ run: next }) : conflict();
      }
      if (transfer.status !== 'sending' && !(transfer.status === 'claimed' && action.status === 'failed')) return conflict();
      const source = transfer.status === 'sending' ? await github.publicationSource(sourceFor(current), transfer.branch) : null;
      const verified = source?.available && source.branch_exists && source.tree_sha === transfer.tree_sha;
      next.transfer = { ...transfer, status: verified ? 'verified' : transfer.status === 'claimed' ? 'failed' : 'unknown',
        ...(scopedInitial&&transfer.status==='claimed'?{reason:'initial_inventory_not_verified'}:{}),
        ...(verified ? { verified_at: at } : {}) };
      return await update(next, current.version, action.operation_id, 'transfer_report')
        ? success({ run: next }) : conflict();
    }
    if (action.op==='reconcile_transfer') {
      const transfer=current.transfer;
      if (!automation || current.pr_number || current.stopped ||
        !(transfer?.status==='unknown'||(transfer?.status==='sending'&&Date.parse(transfer.expires_at)<=now)))
        return errors(409,'No uncertain candidate transfer is ready for readback');
      if (scopedInitial&&!await validatedInitial()) return errors(409,'The authorized initial file inventory changed');
      const source=await github.publicationSource(sourceFor(current),transfer.branch);
      const verified=source?.available&&source.branch_exists&&source.tree_sha===transfer.tree_sha&&
        (!sourceFor(current).tree_sha||sourceFor(current).tree_sha===source.tree_sha);
      if (!await sameCandidate() || (scopedInitial&&!await validatedInitial()) ||
        (!verified&&transfer.reason==='exact_readback_unavailable'))
        return errors(409,'The exact candidate destination still requires confirmation');
      const {reason,...original}=transfer;
      next.transfer=verified ? {...original,status:'verified',verified_at:at} :
        {...original,status:'unknown',reason:'exact_readback_unavailable'};
      return await update(next,current.version,action.operation_id,
        verified?'transfer_reconciled':'transfer_readback_unavailable','github-readback')
        ? success({access,run:next}) : conflict();
    }
    if (action.op === 'publish') {
      if (!sourceFor(current) || current.pr_number || current.stopped || current.head_sha !== action.head_sha) {
        return errors(409, 'Confirm the current reviewed Task candidate without an attached pull request');
      }
      if (current.publication?.status === 'reserved' && now - Date.parse(current.publication.at) < 45_000) {
        return errors(409, 'Pull request publication is still in progress');
      }
      const lane=current.same_pull_lane ? {integration_id:current.id,lane_ruleset_id:current.same_pull_lane.ruleset_id} : null;
      const frozenBranch=branchFor(current);
      const branch=lane?'aads/repair-pr/'+current.id:frozenBranch;
      const frozen=await github.publicationSource(sourceFor(current),frozenBranch);
      if(scopedInitial&&!initialAllowed())return errors(409,'PR-first publication needs an explicit initial file allowlist. No candidate was uploaded.');
      const initialApproved=!scopedInitial||await validatedInitial();
      if ((!initialApproved||frozen.transfer_required||(lane&&frozen.available&&!frozen.branch_exists)) && access.transfer_enabled) {
        const transfer = current.transfer;
        if(scopedInitial&&transfer?.reason==='initial_inventory_not_verified'&&
            samePaths(transfer.initial_scope??[],initialAllowed()))
          return errors(409,'Initial Git inventory could not be verified. Check the authorized paths and checkout.');
        const recheckVerifiedScope=scopedInitial&&transfer?.status==='verified'&&frozen.available&&frozen.branch_exists&&
          frozen.tree_sha===current.task.tree_sha;
        if (transfer && !recheckVerifiedScope&&!['failed', 'queued', 'claimed'].includes(transfer.status)) {
          return errors(409, 'Prior transfer is unresolved. Confirm the exact remote ref before retrying.');
        }
        if (transfer?.status === 'queued' || (transfer?.status === 'claimed' && Date.parse(transfer.expires_at) > now)) {
          return errors(409, 'The exact candidate transfer is already awaiting the worker');
        }
        if (!await sameCandidate() || !await deliveryTransferAllowed()) return errors(409, 'Task or delivery authorization changed before transfer');
        next.transfer = { id: action.operation_id, branch:frozenBranch, status: 'queued', at,
          ...(scopedInitial?{initial_scope:[...initialAllowed()]}:{}) };
        return await update(next, current.version, action.operation_id, 'transfer_queued')
          ? success({ access, run: next }) : conflict();
      }
      if(!initialApproved)return errors(409,'Trusted Git inventory is required before PR-first publication.');
      // Keep immutable initial evidence after later transfers/advances replace their temporary receipts.
      if(scopedInitial)next.initial_scope_receipt=current.transfer.initial_receipt;
      const source=lane ? await github.initialRepairPullSource?.(sourceFor(current),lane) : frozen;
      if (!source?.available) return errors(409, source?.reason ?? 'The configured repair lane is unavailable');
      if (sourceFor(current).tree_sha && source.tree_sha !== sourceFor(current).tree_sha) return errors(409, 'The published tree differs from the reviewed repair');
      if (!await sameCandidate()) return errors(409, 'Task acceptance changed during publication confirmation');
      if (current.transfer && current.transfer.status !== 'failed') {
        if (!(lane?frozen.branch_exists:source.branch_exists) || (current.transfer.tree_sha && current.transfer.tree_sha !== source.tree_sha)) {
          return errors(409, 'The protected branch does not match the verified transfer');
        }
        next.transfer = { ...current.transfer, status: 'verified', tree_sha: source.tree_sha, verified_at: at };
      }
      if (source.pr_number) {
        next.pr_number = source.pr_number;
        next.published_branch = branch;
        applyEvidence(next, await github.inspect(current.same_pull_advance?.status==='observed' ?
        {...next,expected_base:current.same_pull_advance.base} : next));
        if (next.evidence.tree_sha !== source.tree_sha) return errors(409, 'The opened pull request does not match the reviewed candidate');
        return await update(next, current.version, action.operation_id, 'publication_observed') ? success({ access, run: next }) : conflict();
      }
      if (current.publication && current.publication.status !== 'rejected') {
        return errors(409, 'An earlier publication result is unresolved. Reconcile the exact GitHub branch before sending another request.');
      }
      next.publication = { id: action.operation_id, at, status: 'reserved', tree_sha: source.tree_sha, branch };
      if (!await update(next, current.version, action.operation_id, 'publication_reserved')) return conflict();
      const authorizeInitial=async()=>await sameCandidate()&&(!scopedInitial||await validatedInitial());
      const response=await authorizeInitial() ? (lane ?
        await github.openInitialRepairPull(sourceFor(next),lane,authorizeInitial) :
        await github.openCandidatePull(sourceFor(next),branch,source,
          current.task?.authorization==='scoped_independent_verifier'?sameCandidate:undefined)) : {status:'rejected'};
      next.publication = { ...next.publication, status: response.status };
      if (response.pr_number) {
        const inspected = { ...next, pr_number: response.pr_number, published_branch: branch };
        const evidence = await github.inspect(inspected);
        if (evidence.tree_sha === source.tree_sha) {
          next.pr_number = response.pr_number;
          next.published_branch = branch;
          applyEvidence(next, evidence);
        }
      }
      next.version += 1;
      return await update(next, next.version - 1, crypto.randomUUID(), 'publication_response', 'github-readback')
        ? success({ access, run: next }) : success({ access, run: await get(current.id) });
    }
    if (action.op === 'rerun_job') {
      if (current.state !== 'blocked' || current.stopped || current.evidence?.reason !== 'ci_infrastructure' || !canSubmit(current)) {
        return errors(409, 'A classified infrastructure failure is required for an integration rerun');
      }
      if (repairsUsed(current) >= current.policy.repair_limit) return errors(409, 'Integration repair limit reached');
      if (unresolvedCI.has(ciRepair?.status)) return errors(409,'Reconcile the prior CI rerun first');
      if (withinBackoff()) {
        return errors(409, 'Wait for the current retry backoff window');
      }
      const evidence = await github.inspect({ ...current, expected_base: current.evidence.base_sha });
      const job = evidence.reason === 'ci_infrastructure' && evidence.base_sha===current.evidence.base_sha &&
        eligibleCIJobs(evidence).find(item=>item.job_id === action.job_id && (!automation || item.required_check));
      if (!job || !await sameCandidate()) return errors(409, 'The exact failed job or reviewed source changed');
      return submitIntegrationRerun(job,evidence,null);
    }
    if (action.op === 'merge') {
      if(current.adopted_existing_pr&&!automation)return errors(403,'A scoped independent delivery worker must merge the adopted pull request.');
      if (current.state !== 'merge_ready' || !canSubmit(current) || unresolvedCI.has(ciRepair?.status) || action.head_sha !== current.head_sha ||
          action.base_sha !== current.evidence?.base_sha) return errors(409, 'Confirm the current eligible head and base');
      applyEvidence(next, await github.inspect({ ...current, expected_base: action.base_sha }));
      if(current.adopted_existing_pr&&(!adoptedEvidenceCurrent(next,next.evidence)||
          automation?.tree!==next.adopted_source.tree_sha))return errors(409,'Adopted pull request identity could not be reconfirmed.');
      if (!await sameCandidate()) return errors(409, 'Task acceptance changed during merge confirmation');
      if (next.state !== 'merge_ready' || (!next.evidence.queue_required && !next.evidence.strict_base)) {
        if (next.state === 'merge_ready') {
          next.state = 'blocked';
          next.evidence = { ...next.evidence, state: 'blocked', reason: 'policy', detail: 'Direct merge requires strict base protection.' };
        }
        return await update(next, current.version, action.operation_id, 'merge_preflight') ? success({ access, run: next }) : conflict();
      }
      next.merge_attempt = { id: action.operation_id, head_sha: action.head_sha, base_sha: action.base_sha,
        method: next.evidence.queue_required ? 'repository_queue' : action.method, requested_at: at, status: 'reserved',
        ...(automation ? {checks:(next.evidence.checks??[]).map(({context,app})=>({context,app}))} : {}) };
      next.state = 'checking';
      if (!await update(next, current.version, action.operation_id, 'merge_reserved')) return conflict();
      let response = { status: 'unavailable' };
      const authorizeMerge=current.adopted_existing_pr?async()=>{
        const scope=current.adopted_existing_pr;
        if(!automation||!adoptedEvidenceCurrent(next,next.evidence)||!adoptedBindingCurrent(current)||
            automation.tree!==next.adopted_source.tree_sha||!sameExistingPullScope(activeVerifierGrant(access,repository,clock())?.existing_pr,scope)||
            action.base_sha!==scope.base_sha||!await sameCandidate())return false;
        const fresh=await github.existingPullSource?.(current.task,scope);
        return fresh?.pr_number===next.pr_number&&fresh.tree_sha===next.adopted_source.tree_sha&&await sameCandidate();
      }:sameCandidate;
      if(await authorizeMerge()) {
        response = await github.requestMerge(next.pr_number, next.head_sha, action.method, next.evidence.queue_required, action.base_sha,
          current.task?.authorization==='scoped_independent_verifier'?authorizeMerge:undefined);
      }
      next.merge_attempt = { ...next.merge_attempt, ...response };
      next.version += 1;
      if (['rejected', 'unavailable'].includes(response.status)) {
        next.state = 'blocked';
        next.evidence = { ...next.evidence, state: 'blocked', reason: response.reason ?? 'merge_request_failed',
          detail: response.reason ? 'The exact GitHub target could not be reconfirmed before submission.' : 'GitHub did not accept the merge request.' };
      } else {
        const observed = await github.inspect(next);
        if (observed.state === 'merged') {
          applyEvidence(next, observed);
        }
      }
      return await update(next, next.version - 1, crypto.randomUUID(), 'merge_response', 'github-readback')
        ? success({ access, run: next }) : success({ access, run: await get(current.id) });
    }
    if (action.op === 'stop') {
      if (['sending', 'unknown'].includes(current.transfer?.status)) return errors(409, 'Reconcile the remote transfer before stopping');
      if (['queued', 'claimed'].includes(current.transfer?.status)) next.transfer = { ...current.transfer, status: 'failed' };
      if (repair) replaceRepair({ status: 'stopped', finished_at: at });
      if (current.policy.auto_source_repair?.status === 'armed') {
        next.policy = {...current.policy, auto_source_repair:{...current.policy.auto_source_repair,status:'disarmed'}};
      }
      if (ciPolicy?.status === 'armed') {
        next.policy = {...next.policy,auto_ci_reruns:{...ciPolicy,status:'disarmed',reason:'owner_stopped'}};
      }
      if (!canSubmit(current)) return errors(409, 'A submitted operation requires GitHub reconciliation');
      if (current.state === 'repairing' && !repair) return errors(409, 'The submitted repair requires GitHub reconciliation');
      if (current.publication && current.publication.status !== 'rejected' && !current.pr_number) {
        return errors(409, 'The submitted publication requires GitHub reconciliation');
      }
      next.state = 'blocked';
      next.stopped = true;
      next.evidence = { ...current.evidence, state: 'blocked', reason: 'stopped', detail: 'Stopped by the owner.' };
    } else {
      if (repair) return errors(409, 'Source repair must finish or be stopped before checking the original PR again');
      if (action.op === 'attach') {
        if (current.pr_number || !sourceFor(current)) return errors(409, 'A reviewed candidate without a pull request is required');
        if (current.publication && current.publication.status !== 'rejected') {
          return errors(409, 'Reconcile the managed publication before attaching a different pull request');
        }
        next.pr_number = action.pr_number;
      }
      if (!next.pr_number) return errors(409, 'Attach the reviewed candidate pull request first');
      if (current.stopped && action.op !== 'retry') return errors(409, 'Use Retry to resume the stopped integration');
      if (current.merge_attempt?.status === 'reserved' && now - Date.parse(current.merge_attempt.requested_at) < 45_000) {
        return errors(409, 'Merge submission is still in progress');
      }
      if (ciRepair?.status === 'reserved' && now - Date.parse(ciRepair.at) < 45_000) {
        return errors(409, 'CI rerun submission is still in progress');
      }
      if (action.op === 'retry') next.stopped = false;
      const evidence=await github.inspect(current.same_pull_advance?.status==='observed' ?
        {...next,expected_base:current.same_pull_advance.base} : current.adopted_existing_pr ?
          {...next,expected_base:current.adopted_existing_pr.base_sha} : next);
      if(current.adopted_existing_pr&&evidence.state==='merge_ready'&&!adoptedEvidenceCurrent(next,evidence))
        return errors(409,'Adopted pull request identity could not be reconfirmed.');
      applyEvidence(next,evidence);
      if (ciPolicy?.status === 'armed' && (['merged','merge_ready'].includes(next.state) ||
          stopAutomation.has(next.evidence.reason))) setCIPolicy('disarmed',next.evidence.reason ?? next.state);
      if (reconcileCI() && next.state !== 'merged' && !stopAutomation.has(next.evidence.reason)) next.state = 'repairing';
      if (next.merge_attempt && !canSubmit(next) && next.state !== 'merged') {
        const status = await github.mergeStatus(next.pr_number, next.merge_attempt.github_request_id);
        if (status) next.merge_attempt = { ...next.merge_attempt, status };
        if (!canSubmit(next) && next.state === 'merge_ready') next.state = 'checking';
      }
      if (action.op === 'attach' && ['head_drift', 'identity', 'repository_or_credential', 'permission', 'transport', 'rate_limited']
        .includes(next.evidence.reason)) next.pr_number = null;
    }
    return await update(next, current.version) ? success({ access, run: next }) : conflict();
  } catch (error) {
    if (!/unique constraint/i.test(String(error))) throw error;
    return conflict();
  }
}

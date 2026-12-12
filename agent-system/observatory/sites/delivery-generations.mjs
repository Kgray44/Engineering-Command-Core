import { requiredRepairJobs } from './same-pull-ci.mjs';
import { repairablePath } from './source-repair.mjs';

// Projection only. These functions perform no writes, and may be used only
// with authenticated server-side records. The caller must atomically append
// and fence events at the expected generation/head and integration version
// before executing an external write.
const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/u.test(value)&&!/^0{40}$/u.test(value);
const id=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const attempt=value=>typeof value==='string'&&value.startsWith('attempt_')&&id(value.slice(8));
const positive=value=>Number.isSafeInteger(value)&&value>0;
const same=(a,b,keys)=>keys.every(k=>a?.[k]===b?.[k]);
const identityKeys=['repository','integration_id','task_id','pr_number','branch','lane_ruleset_id','policy_id'];
const terminalMerge=new Set(['failed','rejected','unavailable']);

function integrationIdentity(run) {
  return {repository:run.repository,integration_id:run.id,task_id:run.task?.id,pr_number:run.pr_number,
    branch:run.published_branch,lane_ruleset_id:run.same_pull_lane?.ruleset_id,policy_id:run.policy?.verifier_policy_id};
}
function activated(run,policy,grant,now) {
  const identity=integrationIdentity(run);
  return id(identity.integration_id)&&typeof identity.task_id==='string'&&identity.task_id.startsWith('task_')&&id(identity.task_id.slice(5))&&
    positive(identity.pr_number)&&positive(identity.lane_ruleset_id)&&id(identity.policy_id)&&
    run.target==='main'&&identity.branch==='aads/repair-pr/'+run.id&&['pr_first','completion_first'].includes(run.policy?.sequence)&&
    !run.stopped&&(!run.merge_attempt||terminalMerge.has(run.merge_attempt.status))&&
    grant?.task_id===identity.task_id&&grant.repository===identity.repository&&grant.lane_ruleset_id===identity.lane_ruleset_id&&
    Number.isFinite(now)&&grant.expires_at>now&&policy?.id===identity.policy_id&&policy.expires_at>now&&
    Number.isSafeInteger(policy.max_repairs)&&policy.max_repairs>=1&&policy.max_repairs<=3;
}
const unused=(history,event_id)=>id(event_id)&&!history.some(event=>event.event_id===event_id);

export function openGeneration({run,history,policy,grant,now,source,evidence,paths,spent,event_id,generation_id}) {
  if(!run||!Array.isArray(history)||!activated(run,policy,grant,now)||run.state!=='blocked'||!unused(history,event_id)||
    !id(generation_id)||history.some(event=>event.generation_id===generation_id)||!positive(run.version)||
    !positive(spent)||spent>=policy.max_repairs||!Array.isArray(paths)||paths.length<1||paths.length>12||
    new Set(paths.map(p=>String(p).toLowerCase())).size!==paths.length||!paths.every(repairablePath))return null;
  const prior=history.at(-1), identity=integrationIdentity(run);
  if(prior?.kind!=='advance_observed'||!same(prior,identity,identityKeys)||!id(prior.event_id)||!id(prior.generation_id)||
    !positive(prior.number)||prior.number>=3||!sha(prior.head)||!sha(prior.tree)||!sha(prior.base_stop)||
    !attempt(prior.attempt_id)||!positive(prior.task_version)||!positive(prior.spent)||prior.spent!==spent||
    prior.head!==run.head_sha||!same(prior,source,['head','tree','attempt_id','task_version']))return null;
  const jobs=requiredRepairJobs({pr_number:identity.pr_number,head_sha:prior.head,base_sha:prior.base_stop},evidence)
    .map(({run_id,workflow_id,attempt,job_id})=>({run_id,workflow_id,run_attempt:attempt,job_id}));
  if(jobs.length<1||jobs.length>5||new Set(jobs.map(job=>Object.values(job).join('/'))).size!==jobs.length)return null;
  return {...identity,kind:'generation_opened',event_id,generation_id,number:prior.number+1,
    previous_head:prior.head,previous_tree:prior.tree,previous_attempt:prior.attempt_id,
    previous_task_version:prior.task_version,base_stop:prior.base_stop,prior_event_id:prior.event_id,
    native_jobs:jobs,paths:[...paths].sort(),spent:spent+1,opened_at:now,integration_version:run.version};
}

export function reserveGenerationAdvance({run,history,policy,grant,now,review,expected_generation,event_id}) {
  if(!run||!Array.isArray(history)||!activated(run,policy,grant,now)||!unused(history,event_id))return null;
  const active=history.at(-1), identity=integrationIdentity(run);
  if(!['generation_opened','verifier_continued'].includes(active?.kind)||!same(active,identity,identityKeys)||active.generation_id!==expected_generation||
     active.previous_head!==run.head_sha||!positive(active.spent)||active.spent>policy.max_repairs||
     !review||review.purpose!=='full'||review.outcome!=='passed'||review.review_generation_id!==expected_generation||
     !same(review,identity,['repository','integration_id','task_id','pr_number','policy_id'])||
     review.prior!==active.previous_head||review.base!==active.base_stop||!sha(review.head)||!sha(review.tree)||
     review.head===review.prior||history.some(event=>event.head===review.head)||!attempt(review.attempt_id)||
     review.attempt_id===active.previous_attempt||!positive(review.task_version)||review.task_version<=active.previous_task_version||
     !id(review.review_id)||!/^[a-f0-9]{64}$/u.test(review.report_digest??'')||
     typeof review.implementation_session!=='string'||typeof review.verifier_session!=='string'||
     !review.implementation_session||!review.verifier_session||review.implementation_session===review.verifier_session)return null;
  const rejected=active.rejected_chain??[];
  if(!Array.isArray(rejected)||rejected.length>2||rejected.some(item=>!sha(item))||
    new Set([active.previous_head,...rejected,review.head]).size!==rejected.length+2)return null;
  return {...active,kind:'advance_reserved',event_id,opening_event_id:active.event_id,
    ...(rejected.length?{chain:[...rejected,review.head]}:{}),
    head:review.head,tree:review.tree,attempt_id:review.attempt_id,task_version:review.task_version,
    review_id:review.review_id,report_digest:review.report_digest,proof_branch:'aads/integration/'+review.attempt_id.slice(8)};
}

export function observeGenerationAdvance({history,reservation_event,observation,event_id}) {
  if(!Array.isArray(history)||!unused(history,event_id))return null;
  const reserved=history.at(-1);
  if(reserved?.kind!=='advance_reserved'||reserved.event_id!==reservation_event||!observation||
    !same(reserved,observation,['repository','integration_id','pr_number','branch','generation_id','head','tree','proof_branch'])||
    observation.prior!==reserved.previous_head||observation.base!==reserved.base_stop||
    observation.proof_head!==reserved.head||observation.proof_tree!==reserved.tree)return null;
  return {...reserved,kind:'advance_observed',event_id,reservation_event};
}

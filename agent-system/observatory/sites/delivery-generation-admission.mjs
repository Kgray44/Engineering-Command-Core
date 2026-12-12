import {openGeneration} from './delivery-generations.mjs';

const session=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value);
const matches=(one,two,keys)=>!!one&&!!two&&keys.every(key=>one[key]===two[key]);

// Server-only. The caller cannot manufacture an origin review or unpublished
// Task version. SQLite repeats the essential immutable-record predicates in
// the Task UPDATE trigger, so either the admission and Task queue both commit
// or neither does. Active native repair dispatch does not call this yet.
export async function generationAdmission({query,owner,namespace,repository,task,row,lifecycle,body,repair,now}) {
  const incoming=repair.generation;
  if(!incoming||namespace!=='live'||!incoming.grant||incoming.grant.repository!==repository)return null;
  const current=lifecycle.attempts.at(-1);
  if(!current||current.id!==body.action.attempt_id||current.candidate_revision!==body.action.revision||
    (current.spec_version??lifecycle.spec_version??1)!==incoming.grant.spec_version)return null;
  const i=await query(`SELECT record FROM integration_runs WHERE owner_id=? AND namespace=? AND id=? AND task_id=?
    AND version=? AND head_sha=? AND pr_number=? AND state='blocked'`,owner,namespace,repair.integration_id,task.id,
    repair.integration_version,body.action.revision,repair.pr_number).first();
  if(!i)return null;
  const run=JSON.parse(i.record), old=run.same_pull_advance, reviewed=run.reviewed_source;
  if(run.repository!==repository||old?.status!=='observed'||old.base!==repair.base_sha||old.candidate!==current.candidate_revision||
    old.attempt_id!==current.id||old.task_version!==row.version||old.pr_number!==repair.pr_number||
    old.review_id!==reviewed?.review_id||old.tree!==reviewed.tree_sha||old.task_id!==task.id||
    old.candidate!==reviewed.head_sha||old.attempt_id!==reviewed.attempt_id||old.task_version!==reviewed.task_version||
    old.branch!==run.published_branch||old.lane_ruleset_id!==run.same_pull_lane?.ruleset_id)return null;
  const prior=await query(`SELECT record FROM delivery_generation_events WHERE owner_id=? AND namespace=? AND repository=?
    AND integration_id=? ORDER BY ordinal DESC LIMIT 1`,owner,namespace,repository,run.id).first();
  if(!prior)return null;
  const head=JSON.parse(prior.record);
  if(head.event_id!==incoming.prior_event_id)return null;
  const pinned=await query(`SELECT v.report,v.snapshot,v.report_digest,k.configuration,k.expires_at FROM verifier_reviews v
    JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id
    WHERE v.owner_id=? AND v.namespace=? AND v.repository=? AND v.task_id=? AND v.id=? AND v.attempt_id=? AND v.task_version=?
    AND v.revision=? AND v.state='passed' AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL AND k.id=? AND k.expires_at>?`,
    owner,namespace,repository,task.id,old.review_id,current.id,row.version,old.candidate,run.policy?.verifier_policy_id,now).first();
  if(!pinned||!/^[a-f0-9]{64}$/u.test(pinned.report_digest??''))return null;
  const snapshot=JSON.parse(pinned.snapshot), report=JSON.parse(pinned.report), cfg=JSON.parse(pinned.configuration);
  const binding={integration_id:run.id,pr_number:run.pr_number,head_sha:old.prior,base_sha:old.base,lane_ruleset_id:old.lane_ruleset_id};
  if(cfg.delivery_sequence!==run.policy.sequence||snapshot.purpose!=='full'||snapshot.spec_version!==incoming.grant.spec_version||
    snapshot.revision!==old.candidate||snapshot.base_revision!==current.revision||snapshot.implementation_session!==current.session_id||
    !matches(snapshot.published_binding,binding,Object.keys(binding))||report.outcome!=='passed'||report.tree!==old.tree||
    !session(report.session_id)||report.session_id===current.session_id)return null;
  const event=openGeneration({run,history:[head],policy:{id:run.policy.verifier_policy_id,max_repairs:cfg.max_repairs,expires_at:pinned.expires_at},
    grant:incoming.grant,now,source:{head:old.candidate,tree:old.tree,attempt_id:current.id,task_version:row.version},
    evidence:incoming.evidence,paths:repair.paths,spent:head.spent,
    event_id:body.operation_id,generation_id:incoming.generation_id});
  if(!event||JSON.stringify(event.native_jobs)!==JSON.stringify(repair.jobs))return null;
  return {...event,previous_review_id:old.review_id,previous_report_digest:pinned.report_digest};
}

// Builds review context only from the currently open native CI generation.
// Older receipts stay in the Task history and may never masquerade as the
// trigger for this generation's candidate.
export async function generationReviewContext({query,owner,namespace,repository,task,engine,attempt,policyId,grant,now}) {
  const generation=engine.delivery_generation_id;
  if(!generation||!policyId||grant?.task_id!==task.id||grant.repository!==repository||grant.expires_at<=now)return null;
  const selected=await query(`SELECT h.record AS generation,i.record AS integration FROM delivery_generation_events h
    JOIN integration_runs i ON i.owner_id=h.owner_id AND i.namespace=h.namespace AND i.id=h.integration_id
    WHERE h.owner_id=? AND h.namespace=? AND h.repository=? AND h.task_id=? AND h.generation_id=? AND h.kind='generation_opened'
      AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
        AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal)
      AND i.task_id=h.task_id AND i.state='blocked' AND COALESCE(json_extract(i.record,'$.stopped'),0)=0`,
    owner,namespace,repository,task.id,generation).first();
  if(!selected)return null;
  const opened=JSON.parse(selected.generation), run=JSON.parse(selected.integration), prior=engine.attempts.at(-2);
  if(opened.policy_id!==policyId||opened.lane_ruleset_id!==grant.lane_ruleset_id||attempt.spec_version!==grant.spec_version||
    !prior||prior.state!=='checkpointed'||prior.id!==opened.previous_attempt||prior.candidate_revision!==opened.previous_head||
    attempt.revision!==prior.candidate_revision||prior.session_id!==attempt.session_id||prior.branch!==attempt.branch||
    run.id!==opened.integration_id||run.pr_number!==opened.pr_number||run.repository!==repository||
    run.head_sha!==opened.previous_head||run.same_pull_lane?.ruleset_id!==opened.lane_ruleset_id||
    run.same_pull_advance?.status!=='observed'||run.same_pull_advance.base!==opened.base_stop||run.same_pull_advance.tree!==opened.previous_tree||
    run.reviewed_source?.attempt_id!==opened.previous_attempt||run.reviewed_source?.task_version!==opened.previous_task_version||
    !Array.isArray(opened.paths)||!Array.isArray(opened.native_jobs))return null;
  return {delivery_generation_id:generation,repair_count:opened.spent,continuation_scope:'not_configured',
    published_binding:{integration_id:run.id,pr_number:run.pr_number,head_sha:run.head_sha,base_sha:opened.base_stop,lane_ruleset_id:opened.lane_ruleset_id},
    ci_source_repair:{integration_id:run.id,pr_number:run.pr_number,base_sha:opened.base_stop,revision:opened.previous_head,
      paths:opened.paths,source_attempt_id:prior.id,jobs:opened.native_jobs}};
}

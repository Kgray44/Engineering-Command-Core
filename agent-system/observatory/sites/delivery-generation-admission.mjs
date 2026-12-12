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

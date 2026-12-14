import {nativeInitialRoots} from './initial-publication-scope.mjs';
import {poolTaskAllowed} from './automatic-delivery-task-scope.mjs';
import {operationId} from './proposal-controls.mjs';
import {maxAutomaticDeliveryLeases} from './automatic-delivery-leases.mjs';
import {workerFreshMs} from './verifier-projection.mjs';

const coreKeys = Object.freeze(['auto_ci','auto_pr','auto_merge']);
export const deliveryKeys = Object.freeze([...coreKeys,'pre_pr_completion_check','automatic_delivery_limit']);
export const deliveryDefaults = Object.freeze({auto_ci:true,auto_pr:true,auto_merge:true,pre_pr_completion_check:false,automatic_delivery_limit:maxAutomaticDeliveryLeases});

const result=(status,body)=>({status,body});
const fail=(status,error)=>result(status,{error});

// Owner-only read projection, never evaluated by the delivery scheduler.
async function deliveryReadiness({q,owner,namespace,repository,access,settings,taskId,now,verifierConfigured}) {
  const scope=taskId===undefined?'repository':'task';
  const status=(state,reason,extra={})=>({scope,state,reason,...extra});
  let task,engine,taskVersion;
  if(taskId!==undefined) {
    if(typeof taskId!=='string'||!taskId.startsWith('task_')||!operationId.test(taskId.slice(5)))return {error:400};
    const row=await q(`SELECT record,engine,version FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?
      AND json_extract(record,'$.repository')=?`,owner,namespace,taskId,repository);
    if(!row)return {error:404};
    task=JSON.parse(row.record); engine=row.engine?JSON.parse(row.engine):null; taskVersion=row.version;
  }
  if(!coreKeys.some(key=>settings[key]))return status('held','preferences_off');
  const start=Date.parse(access.automatic_delivery_since);
  if(access.automatic_delivery_enabled!==true||!Number.isFinite(start))return status('held','automatic_delivery_unconfigured');
  if(start>now)return status('held','start_time_hold',{until:new Date(start).toISOString()});
  const pooled=repository==='Kgray44/treasurehuntSoT'&&access.automatic_delivery_pool_publication_enabled===true&&
    access.automatic_delivery_lease_qualification===true&&access.automatic_verifier_bootstrap_enabled===true&&
    access.publish_enabled===true&&access.transfer_enabled===true&&settings.auto_pr&&
    Number.isSafeInteger(access.automatic_pool_lane_ruleset_id)&&access.automatic_pool_lane_ruleset_id>0&&
    nativeInitialRoots(access.automatic_delivery_lease_source_roots);
  if(pooled){
    const allowed=access.automatic_delivery_tasks;
    if(allowed!==null&&(!Array.isArray(allowed)||!allowed.length))return status('held','no_task_scope');
    if(task&&!poolTaskAllowed(access,taskId))return status('held','task_outside_scope');
    if(!task)return status('conditional','automatic_pool_candidate_gates');
    const held=await q(`SELECT 1 AS active FROM automatic_verifier_holds WHERE owner_id=? AND namespace=? AND repository=? AND task_id=?`,
      owner,namespace,repository,taskId);
    if(held)return status('held','automatic_pool_manual_hold');
    const attempt=engine?.attempts?.at(-1);
    if(engine?.state!=='verifying'||engine.pending_spec||attempt?.state!=='verifying'||
      attempt.branch!=='codex/aads-task-'+taskId.slice(5)||!(/^[a-f0-9]{40}$/.test(attempt.candidate_revision??'')))
      return status('waiting','candidate_not_ready');
    if(Date.parse(attempt.finished_at)<start)return status('held','candidate_before_window',{until:new Date(start).toISOString()});
    const lease=await q(`SELECT 1 AS active FROM automatic_delivery_leases WHERE owner_id=? AND namespace=? AND repository=?
      AND task_id=? AND task_version=? AND attempt_id=? AND revision=? AND expires_at>?`,
      owner,namespace,repository,taskId,taskVersion,attempt.id,attempt.candidate_revision,now);
    if(!lease)return status('waiting','automatic_pool_waiting');
    return status('conditional','candidate_gates_still_apply');
  }
  const allowed=access.automatic_delivery_tasks;
  if(allowed!==null&&(!Array.isArray(allowed)||!allowed.length))return status('held','no_task_scope');
  if(task&&Array.isArray(allowed)&&!allowed.includes(taskId))return status('held','task_outside_scope');
  if(!task)return status('conditional','candidate_gates_still_apply');
  const attempt=engine?.attempts?.at(-1);
  const eligibleAt=Date.parse(task.owner_acceptance==='accepted'?engine?.accepted_at:attempt?.finished_at);
  if(Number.isFinite(eligibleAt)&&eligibleAt<start)return status('held','candidate_before_window',{until:new Date(start).toISOString()});
  if(task.owner_acceptance!=='accepted') {
    const grant=access.automatic_delivery_verifier_grant;
    const spec=attempt?.spec_version??engine?.spec_version??1;
    if(!Array.isArray(allowed)||grant?.repository!==repository||grant.task_id!==taskId||
      grant.spec_version!==spec||!(grant.expires_at>now&&grant.expires_at<=now+86400_000))
      return status('held','independent_grant_required');
    if(engine?.state!=='verifying'||attempt?.state!=='verifying'||engine.pending_spec||
      !/^[a-f0-9]{40}$/.test(attempt.candidate_revision??''))
      return status('waiting','candidate_not_ready');
    // A missing heartbeat is not a blocker once an exact full pass is saved.
    const full=await q(`SELECT 1 AS passed FROM verifier_reviews WHERE owner_id=? AND namespace=? AND repository=?
      AND task_id=? AND task_version=? AND attempt_id=? AND revision=? AND state='passed' AND cancelled_at IS NULL
      AND diagnostic_request_id IS NULL AND COALESCE(json_extract(snapshot,'$.purpose'),'full')='full'
      AND json_extract(snapshot,'$.base_revision')=? AND json_extract(snapshot,'$.spec_version')=?
      AND json_extract(snapshot,'$.implementation_session')=? AND json_extract(report,'$.session_id')<>?
      AND json_extract(report,'$.outcome')='passed' AND length(json_extract(report,'$.tree'))=40 LIMIT 1`,
      owner,namespace,repository,taskId,taskVersion,attempt.id??null,attempt.candidate_revision,
      attempt.revision??null,spec,attempt.session_id??null,attempt.session_id??null);
    if(full)return status('conditional','candidate_gates_still_apply');
    const policy=await q(`SELECT 1 AS active FROM verifier_policies WHERE owner_id=? AND namespace=? AND repository=?
      AND task_id=? AND expires_at>?`,owner,namespace,repository,taskId,now);
    if(!policy)return status('waiting','independent_policy_missing');
    if(!verifierConfigured)return status('waiting','verifier_unconfigured');
    const heartbeat=await q(`SELECT 1 AS fresh FROM verifier_workers WHERE owner_id=? AND namespace=? AND repository=?
      AND last_seen_at BETWEEN ? AND ? LIMIT 1`,owner,namespace,repository,now-workerFreshMs,now);
    if(!heartbeat)return status('waiting','verifier_unavailable');
  }
  return status('conditional','candidate_gates_still_apply');
}

export async function deliveryPolicy({db,owner,namespace,repository,access,worker,body,observeReadiness=false,
  verifierConfigured=false,now=Date.now()}) {
  if (worker || namespace!=='live' || !owner || !repository) return fail(403,'Live delivery policy requires owner access');
  const capabilities={
    ci:access.ci_enabled===true,
    pr:access.publish_enabled===true,
    merge:access.merge_enabled===true,
  };
  const preferences=row=>row?{...deliveryDefaults,...JSON.parse(row.settings)}:deliveryDefaults;
  const respond=row=>result(200,{version:row?.version??0,settings:preferences(row),capabilities});
  const q=(sql,...args)=>db.prepare(sql).bind(...args).first();
  if (body.op==='delivery_policy') {
    const row=await q('SELECT version,settings FROM integration_delivery_settings WHERE owner_id=? AND repository=?',owner,repository);
    const response=respond(row);
    if(observeReadiness) {
      const readiness=await deliveryReadiness({q,owner,namespace,repository,access,settings:response.body.settings,
        taskId:body.task_id,verifierConfigured,now});
      if(readiness.error)return fail(readiness.error,readiness.error===404?'Task unavailable':'Invalid Task ID');
      response.body.readiness=readiness;
    }
    return response;
  }
  const {settings,expected_version:version}=body;
  if (!Number.isSafeInteger(version)||version<0||!settings||typeof settings!=='object'||Array.isArray(settings)||
      !Object.keys(settings).every(key=>deliveryKeys.includes(key)&&(key==='automatic_delivery_limit'?
        Number.isSafeInteger(settings[key])&&settings[key]>=1&&settings[key]<=maxAutomaticDeliveryLeases:typeof settings[key]==='boolean'))||
      !coreKeys.every(key=>Object.hasOwn(settings,key))) {
    return fail(400,'Specify valid delivery preferences and the current version');
  }
  const previous=version===0?null:await q(
    'SELECT version,settings FROM integration_delivery_settings WHERE owner_id=? AND repository=?',owner,repository);
  if (version!==0&&previous?.version!==version) return fail(409,'Delivery settings changed. Reload before saving.');
  const combined={...preferences(previous),...settings};
  const value=JSON.stringify(Object.fromEntries(deliveryKeys.map(key=>[key,combined[key]])));
  const changed=version===0
    ? await q(`INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES(?,?,1,?)
      ON CONFLICT DO NOTHING RETURNING version,settings`,owner,repository,value)
    : await q(`UPDATE integration_delivery_settings SET version=version+1,settings=?
      WHERE owner_id=? AND repository=? AND version=? RETURNING version,settings`,value,owner,repository,version);
  return changed?respond(changed):fail(409,'Delivery settings changed. Reload before saving.');
}


export function nextDeliveryAction({run,settings,capabilities,review,publication,now=Date.now()}) {
  if (!run||run.stopped||run.policy?.approval!=='verified_delivery_defaults'||run.state==='deployed') return null;
  const fullReview=review?.tree&&review.revision===run.head_sha&&
    (review.purpose===undefined||review.purpose==='full');
  const completion=review?.tree&&review.revision===run.head_sha&&review.purpose==='completion';
  const custody=publication?.tree&&publication.revision===run.head_sha;
  const sequence=run.policy.sequence;
  const staged=sequence==='pr_first'||sequence==='completion_first';
  // Existing runs were enrolled under the strict predecessor contract.
  if (!staged&&!fullReview) return null;
  const step=(op,rest={})=>({op,id:run.id,expected_version:run.version,...rest});
  if (run.state==='merged') return fullReview&&settings.auto_ci&&run.evidence?.merged_sha&&run.merge_attempt?.checks?.length&&
    !['passed','failed','blocked'].includes(run.landed_ci?.state) ? step('verify_landed') : null;
  if (!run.pr_number) {
    if (run.transfer?.status==='queued' || (['claimed','sending'].includes(run.transfer?.status) &&
        !(Date.parse(run.transfer.expires_at)<=now))) return null;
    const qualified=sequence==='pr_first'?custody:sequence==='completion_first'?
      custody&&completion&&publication.tree===review.tree:fullReview;
    if (!qualified||!settings.auto_pr||!capabilities.pr) return null;
    if (['sending','unknown'].includes(run.transfer?.status)) return step('reconcile_transfer');
    return step('publish',{head_sha:run.head_sha});
  }
  if (run.merge_attempt && !['failed','rejected','unavailable'].includes(run.merge_attempt.status))
    return step('refresh'); // reconcile any sent request even after switches change
  if (run.state==='merge_ready') {
    if (!fullReview||!settings.auto_merge||!capabilities.merge||run.evidence?.tree_sha!==review.tree||!run.evidence?.base_sha||
        run.merge_attempt) return null;
    return step('merge',{head_sha:run.head_sha,base_sha:run.evidence.base_sha,method:'squash'});
  }
  if (settings.auto_ci && (run.state==='checking'||run.state==='awaiting_pr'||
      ['ci_pending','missing_checks','transport','rate_limited'].includes(run.evidence?.reason)||
      (run.adopted_existing_pr&&run.evidence?.reason==='pr_state')))
    return step('refresh');
  return null;
}

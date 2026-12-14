import {requiredRepairJobs} from './same-pull-ci.mjs';
import {reserveLatestGenerationMerge,sendLatestGenerationMerge,reconcileGenerationLanding} from './delivery-generation-merge.mjs';
import {observedGenerationSource} from './delivery-generation-admission.mjs';
import {taskOperation} from './task-engine.mjs';
import {bootstrapObservedGeneration} from './delivery-generation-store.mjs';

// Server-only discovery for the explicitly scoped generation lane.
export async function discoverGenerationWork({db,owner,namespace,repository,access,now,active,github,operation_id,taskValidate,activeMerge}) {
  const grant=access?.automatic_delivery_verifier_grant;
  if(namespace!=='live'||!access?.automatic_delivery_enabled||!access.publish_enabled||!access.transfer_enabled||
    !Array.isArray(access.automatic_delivery_tasks)||!grant||!access.automatic_delivery_tasks.includes(grant.task_id)||
    grant.repository!==repository||!(grant.expires_at>now)||Date.parse(access.automatic_delivery_since)>now||
    typeof active!=='function'||!await active())return null;
  const query=(sql,...values)=>db.prepare(sql).bind(...values);
  const {results}=await query(`SELECT i.record,p.version AS task_version
    FROM integration_runs i JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
    WHERE i.owner_id=? AND i.namespace=? AND i.task_id=? AND i.state IN ('blocked','checking','merge_ready')
    AND json_extract(i.record,'$.repository')=?
    AND json_extract(i.record,'$.same_pull_lane.ruleset_id')=?
    AND json_extract(i.record,'$.policy.approval')='verified_delivery_defaults'
    AND coalesce(json_extract(i.record,'$.policy.automatic_lease_pool'),0)=?
    AND json_extract(i.record,'$.policy.sequence') IN ('pr_first','completion_first')
    AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
    AND json_extract(i.record,'$.published_branch')='aads/repair-pr/' || i.id
    LIMIT 2`,owner,namespace,grant.task_id,repository,grant.lane_ruleset_id,Number(Boolean(access.automatic_delivery_pool_guard))).all();
  if(results.length!==1)return null;
  const run=JSON.parse(results[0].record), task_version=results[0].task_version;
  if(run.merge_attempt)return null;
  if(run.delivery_generation_disposition?.state==='repair_budget_exhausted')return {step:'repair_budget_exhausted'};
  const scope=[owner,namespace,repository,run.id];
  const row=await query(`SELECT record FROM delivery_generation_events WHERE owner_id=? AND namespace=? AND repository=?
    AND integration_id=? ORDER BY ordinal DESC LIMIT 1`,...scope).first();
  const receipt=row?JSON.parse(row.record):null;
  if(!receipt) {
    if(!run.same_pull_advance||run.state!=='blocked'||run.evidence?.reason!=='ci_failure')return null;
    const bootstrapped=await bootstrapObservedGeneration({db,owner,namespace,run,grant,now,github,active});
    return bootstrapped?{step:'bootstrap_generation_history',generation_id:bootstrapped.generation_id}:null;
  }
  if(['generation_opened','verifier_continued'].includes(receipt.kind)) {
    const ready=await query(`SELECT 1 AS ready FROM proposals p JOIN verifier_reviews v ON v.owner_id=p.owner_id
      AND v.namespace=p.namespace AND v.task_id=p.task_id AND v.task_version=p.version
      JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository
        AND k.task_id=v.task_id AND k.id=v.policy_id
      WHERE p.owner_id=? AND p.namespace=? AND p.task_id=? AND v.repository=? AND k.id=? AND k.expires_at>?
        AND json_extract(p.engine,'$.delivery_generation_id')=? AND json_extract(p.engine,'$.state')='verifying'
        AND json_extract(p.engine,'$.attempts[#-1].id')=v.attempt_id AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=v.revision
        AND v.state='passed' AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL
        AND json_extract(v.snapshot,'$.purpose')='full' AND json_extract(v.snapshot,'$.delivery_generation_id')=?`,
      owner,namespace,grant.task_id,repository,run.policy.verifier_policy_id,now,receipt.generation_id,receipt.generation_id).first();
    if(!ready||!await active())return null;
    const proof=await query(`SELECT send_event,verified_at FROM delivery_generation_proofs WHERE owner_id=? AND namespace=?
      AND repository=? AND integration_id=? AND generation_id=? AND opening_event=?`,...scope,receipt.generation_id,receipt.event_id).first();
    if(proof&&!proof.verified_at)return null;
    return {generation_transfer:{id:run.id,generation_id:receipt.generation_id,phase:proof?'advance':'proof'}};
  }
  const source=observedGenerationSource(run);
  if(receipt.kind!=='advance_observed'||!source||
    (run.delivery_generation_advance?receipt.event_id!==run.delivery_generation_advance.event_id:receipt.number!==1)||
    !operation_id||!github?.preview||receipt.task_version!==task_version||receipt.head!==run.head_sha)return null;
  const view={...run,reviewed_source:{...run.reviewed_source,head_sha:receipt.head,
    tree_sha:receipt.tree,parent_sha:source.chain?.at(-2)??source.prior},expected_base:receipt.base_stop};
  let evidence;
  if(run.delivery_generation_advance) {
    const mergeArgs={db,owner,namespace,run,grant,github,now,operation_id,active:activeMerge,
      observeLanded:access.landed_collection_enabled===true};
    const pending=await query(`SELECT reservation_id,send_event FROM delivery_generation_merges WHERE owner_id=? AND namespace=?
      AND repository=? AND integration_id=? AND generation_id=?`,...scope,receipt.generation_id).first();
    if(pending?.send_event) {
      const landed=await reconcileGenerationLanding(mergeArgs);
      return {step:landed?.state??null};
    }
    evidence=await github.preview(view);
    const jobs=requiredRepairJobs({pr_number:run.pr_number,head_sha:receipt.head,base_sha:receipt.base_stop},evidence);
    if(!jobs.length) {
      if(!activeMerge||!await activeMerge())return {step:null};
      const reservation=pending??await reserveLatestGenerationMerge(mergeArgs);
      const sent=reservation&&await sendLatestGenerationMerge({...mergeArgs,reservation_id:reservation.reservation_id});
      return {step:sent?.state??null};
    }
    if(pending)return {step:null};
    const limit=await query(`SELECT json_extract(configuration,'$.max_repairs') AS maximum FROM verifier_policies
      WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND id=? AND expires_at>?`,
      owner,namespace,repository,grant.task_id,receipt.policy_id,now).first();
    if(Number.isSafeInteger(limit?.maximum)&&limit.maximum>=1&&limit.maximum<=3&&receipt.spent>=limit.maximum) {
      if(!await active())return {step:null};
      const at=new Date(now).toISOString(), terminal={state:'repair_budget_exhausted',disposition:'no_further_automatic_write',
        generation_id:receipt.generation_id,source_event:receipt.event_id,head:receipt.head,spent:receipt.spent,maximum:limit.maximum,at};
      const next={...run,state:'blocked',version:run.version+1,evidence,delivery_generation_disposition:terminal};
      const changed=await query(`UPDATE integration_runs SET state='blocked',version=version+1,record=?,updated_at=?,event=?
        WHERE owner_id=? AND namespace=? AND id=? AND version=? AND state IN ('blocked','checking','merge_ready')
          AND head_sha=? AND json_extract(record,'$.delivery_generation_advance.event_id')=?
          AND EXISTS(SELECT 1 FROM verifier_policies k WHERE k.owner_id=integration_runs.owner_id AND k.namespace=integration_runs.namespace
            AND k.repository=? AND k.task_id=integration_runs.task_id AND k.id=? AND k.expires_at>?
            AND json_extract(k.configuration,'$.max_repairs')=?)
          AND NOT EXISTS(SELECT 1 FROM delivery_generation_merges m WHERE m.owner_id=integration_runs.owner_id
            AND m.namespace=integration_runs.namespace AND m.repository=? AND m.integration_id=integration_runs.id
            AND m.generation_id=?) RETURNING id`,JSON.stringify(next),at,JSON.stringify({operation_id,kind:terminal.state,
        source:'github-readback',at,head_sha:receipt.head,pr_number:run.pr_number}),owner,namespace,run.id,run.version,run.head_sha,
        receipt.event_id,repository,receipt.policy_id,now,limit.maximum,repository,receipt.generation_id).first();
      return {step:changed?terminal.state:null};
    }
    if(run.state!=='blocked') {
      if(!await active())return {step:null};
      const next={...run,state:'blocked',version:run.version+1,evidence};
      const changed=await query(`UPDATE integration_runs SET state='blocked',version=version+1,record=?,updated_at=?,event=?
        WHERE owner_id=? AND namespace=? AND id=? AND version=? AND state IN ('checking','merge_ready')
          AND head_sha=? AND json_extract(record,'$.delivery_generation_advance.event_id')=?
          AND NOT EXISTS(SELECT 1 FROM delivery_generation_merges m WHERE m.owner_id=integration_runs.owner_id
            AND m.namespace=integration_runs.namespace AND m.repository=? AND m.integration_id=integration_runs.id
            AND m.generation_id=?) RETURNING id`,JSON.stringify(next),new Date(now).toISOString(),
        JSON.stringify({operation_id,kind:'refresh',source:'github-readback',at:new Date(now).toISOString(),head_sha:receipt.head,pr_number:run.pr_number}),
        owner,namespace,run.id,run.version,run.head_sha,receipt.event_id,repository,receipt.generation_id).first();
      return {step:changed?'generation_native_failure_observed':null};
    }
  }
  if(run.state!=='blocked'||run.evidence?.reason!=='ci_failure'||!taskValidate||!github.repairSource)return null;
  evidence??=await github.preview(view);
  const diagnostics=await github.repairSource({...view,evidence:{...run.evidence,base_sha:receipt.base_stop}},
    {requireExactNativeFailure:true});
  if(!diagnostics||diagnostics.head_sha!==receipt.head||diagnostics.base_sha!==receipt.base_stop||
    diagnostics.pr_number!==run.pr_number||!await active())return null;
  const response=await taskOperation({db,owner,namespace,repository,projectAware:true,access:'delivery_ci',now,
    validate:taskValidate,body:{op:'command',operation_id,task_id:grant.task_id,expected_version:task_version,
      action:{type:'continue_candidate',attempt_id:receipt.attempt_id,revision:receipt.head}},
    deliveryRepair:{integration_id:run.id,integration_version:run.version,pr_number:run.pr_number,base_sha:receipt.base_stop,
      paths:diagnostics.paths,jobs:diagnostics.jobs.map(({run_id,workflow_id,run_attempt,job_id})=>({run_id,workflow_id,run_attempt,job_id})),
      generation:{generation_id:crypto.randomUUID(),prior_event_id:receipt.event_id,evidence,grant},recheck:active}});
  return response.status===200?{step:'generation_task_queued'}:null;
}

// No discovery unless the owner and upgraded worker select the same exact Task.
export function generationDiscoveryScope({namespace,repository,access,body,settings,worker,deliveryWorker,now}) {
  const grant=access?.automatic_delivery_verifier_grant;
  return Boolean(namespace==='live'&&worker&&deliveryWorker&&access?.generations_enabled===true&&
    access.automatic_delivery_enabled===true&&access.publish_enabled===true&&access.transfer_enabled===true&&
    body?.supports_delivery_generations===true&&settings?.auto_pr===true&&settings.auto_ci===true&&
    grant?.repository===repository&&Array.isArray(access.automatic_delivery_tasks)&&
    access.automatic_delivery_tasks.length===1&&access.automatic_delivery_tasks[0]===grant.task_id&&
    Array.isArray(body.task_ids)&&body.task_ids.length===1&&body.task_ids[0]===grant.task_id&&
    Number.isSafeInteger(grant.lane_ruleset_id)&&grant.lane_ruleset_id>0&&Number.isFinite(now)&&
    grant.expires_at>now&&grant.expires_at<=now+86400_000&&Date.parse(access.automatic_delivery_since)<=now);
}

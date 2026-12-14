import {readDeliveryLease} from './automatic-delivery-leases.mjs';
import {poolTaskAllowed} from './automatic-delivery-task-scope.mjs';
import {deliveryPolicy} from './delivery-policy.mjs';
import {validateExecutionSettings} from '../execution-options.mjs';

const voyage='Kgray44/treasurehuntSoT';
const session=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const policyLifetimeMs=7*24*60*60*1000;

// Internal exact review admission only. No connector accepts an arbitrary
// grant or calls this as an owner; the dedicated scheduler supplies role and
// operator-configured lane. This never adopts an existing GitHub PR.
export async function prepareAutomaticVerifierPolicy({db,owner,namespace,repository,taskId,now,deliveryWorker,access}) {
  const lane=access?.automatic_pool_lane_ruleset_id;
  const since=Date.parse(access?.automatic_delivery_since);
  if(deliveryWorker!==true||namespace!=='live'||repository!==voyage||
    access?.automatic_verifier_bootstrap_enabled!==true||access?.automatic_delivery_enabled!==true||
    access?.publish_enabled!==true||!poolTaskAllowed(access,taskId)||!Number.isSafeInteger(lane)||lane<=0||!Number.isFinite(since)||since>now)return null;
  const model=access.automatic_verifier_model??'gpt-6.2-sol', thinking=access.automatic_verifier_thinking??'medium';
  const max_repairs=access.automatic_verifier_repair_limit??2;
  if(!Number.isSafeInteger(max_repairs)||max_repairs<0||max_repairs>3)return null;
  try{validateExecutionSettings('codex',model,thinking);}catch{return null;}
  const prefs=await deliveryPolicy({db,owner,namespace,repository,access,worker:false,body:{op:'delivery_policy'},now});
  if(prefs.status!==200||!prefs.body.settings.auto_pr)return null;
  const lease=await readDeliveryLease({db,owner,namespace,repository,taskId,now,enabled:true,capacity:prefs.body.settings.automatic_delivery_limit});
  if(!lease)return null;
  const branch='codex/aads-task-'+taskId.slice(5);
  const q=(sql,...values)=>db.prepare(sql).bind(...values);
  const scope=[owner,namespace,repository,taskId];
  const keys=[...scope,lease.task_version,lease.attempt_id,lease.spec_version,lease.revision,lease.base_revision,
    now,branch,new Date(since).toISOString(),prefs.body.version];
  const fresh=`FROM automatic_delivery_leases l JOIN proposals p ON p.owner_id=l.owner_id AND p.namespace=l.namespace AND p.task_id=l.task_id
    WHERE l.owner_id=? AND l.namespace=? AND l.repository=? AND l.task_id=? AND l.task_version=?
      AND l.attempt_id=? AND l.spec_version=? AND l.revision=? AND l.base_revision=? AND l.expires_at>?
      AND p.version=l.task_version AND json_extract(p.record,'$.repository')=l.repository
      AND json_extract(p.engine,'$.attempts[#-1].branch')=? AND json_extract(p.engine,'$.attempts[#-1].finished_at')>=?
      AND COALESCE((SELECT settings.version FROM integration_delivery_settings settings
        WHERE settings.owner_id=l.owner_id AND settings.repository=l.repository),0)=?
      AND json_extract(p.record,'$.owner_acceptance')='not_reviewed'
      AND json_extract(p.engine,'$.state')='verifying' AND json_extract(p.engine,'$.pending_spec') IS NULL
      AND json_extract(p.engine,'$.attempts[#-1].state')='verifying'
      AND json_extract(p.engine,'$.attempts[#-1].executor')='codex'
      AND json_extract(p.engine,'$.attempts[#-1].id')=l.attempt_id
      AND json_extract(p.engine,'$.attempts[#-1].spec_version')=l.spec_version
      AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=l.revision
      AND json_extract(p.engine,'$.attempts[#-1].revision')=l.base_revision
      AND NOT EXISTS(SELECT 1 FROM automatic_verifier_holds h WHERE h.owner_id=l.owner_id AND h.namespace=l.namespace
        AND h.repository=l.repository AND h.task_id=l.task_id)
      AND NOT EXISTS(SELECT 1 FROM integration_runs i WHERE i.owner_id=p.owner_id AND i.namespace=p.namespace
        AND i.task_id=p.task_id AND json_extract(i.record,'$.stopped')=1)`;
  const proof=await q(`SELECT json_extract(p.engine,'$.attempts[#-1].session_id') AS session ${fresh}`,...keys).first();
  if(!session.test(proof?.session??''))return null;
  const sequence=prefs.body.settings.pre_pr_completion_check?'completion_first':'pr_first';
  const expiry=now+policyLifetimeMs;
  const config={mode:'independent',model,thinking,expires_at:expiry,max_repairs,delivery_sequence:sequence,
    policy_origin:'automatic_delivery_pool'};
  await q(`INSERT INTO verifier_policies(owner_id,namespace,repository,task_id,id,configuration,expires_at)
    SELECT l.owner_id,l.namespace,l.repository,l.task_id,?,?,? ${fresh}
    AND json_extract(p.engine,'$.attempts[#-1].session_id')=?
    ON CONFLICT DO NOTHING`,crypto.randomUUID(),JSON.stringify(config),expiry,...keys,proof.session).run();
  const policy=await q(`SELECT id,configuration,expires_at FROM verifier_policies
    WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND expires_at>?
      AND EXISTS (SELECT 1 ${fresh})`,...scope,now,...keys).first();
  if(!policy)return null;
  const pinned=JSON.parse(policy.configuration).delivery_sequence;
  if(!['pr_first','completion_first'].includes(pinned))return null;
  return {policy_id:policy.id,sequence:pinned,reviewAccess:{
    automatic_delivery_enabled:true,publish_enabled:true,automatic_delivery_tasks:[taskId],
    automatic_delivery_verifier_grant:{repository,task_id:taskId,spec_version:lease.spec_version,
      expires_at:lease.expires_at,lane_ruleset_id:lane}
  }};
}

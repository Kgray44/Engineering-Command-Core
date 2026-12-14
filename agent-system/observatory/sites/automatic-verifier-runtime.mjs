import {claimDeliveryLease} from './automatic-delivery-leases.mjs';
import {poolTaskAllowed,poolTaskScope} from './automatic-delivery-task-scope.mjs';
import {deliveryPolicy} from './delivery-policy.mjs';
import {pooledContinuationPaths} from './automatic-verifier-continuation.mjs';
import {prepareAutomaticVerifierPolicy} from './automatic-verifier-bootstrap.mjs';
import {verifierOperation} from './verifier.mjs';
import {operationId} from './proposal-controls.mjs';

const pool='claim_pool';
const voyage='Kgray44/treasurehuntSoT';
const issue=(status,error)=>({status,body:{error}});
const idle={status:200,body:{claim:null}};
const isId=s=>typeof s==='string'&&operationId.test(s);
export const automaticVerifierClaimOperation=pool;

export async function automaticVerifierOperation({db,owner,namespace,repository,body,worker,configuration,
  reviewDeliveryAccess,taskValidate,now=Date.now()}) {
  if(worker!==true)return body?.op===pool?issue(403,'Dedicated Verifier worker required'):null;
  const scope={db,owner,namespace,repository};
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  const active=namespace==='live'&&repository===voyage&&configuration?.enabled===true;
  const cfg={...reviewDeliveryAccess,automatic_verifier_bootstrap_enabled:active,
    automatic_pool_lane_ruleset_id:configuration?.laneRuleset};
  const queryKeys=[owner,namespace,repository];
  const rowForId=id=>q(`SELECT v.id,v.task_id,v.task_version,v.attempt_id,v.revision,v.policy_id,v.worker_id,v.receipt,v.storage_wait_operation,v.storage_wait_profile,v.storage_wait_bytes
    FROM verifier_reviews v WHERE v.owner_id=? AND v.namespace=? AND v.repository=? AND v.id=?
    AND json_extract(v.snapshot,'$.policy.policy_origin')='automatic_delivery_pool'`,...queryKeys,id).first();
  async function scoped(taskId,prior=null) {
    const prepared=await prepareAutomaticVerifierPolicy({...scope,taskId,now,deliveryWorker:true,access:cfg});
    if(!prepared||prior&&prepared.policy_id!==prior.policy_id)return null;
    if(prior){
      const exact=await q(`SELECT 1 AS matched FROM automatic_delivery_leases l
        WHERE l.owner_id=? AND l.namespace=? AND l.repository=? AND l.task_id=? AND l.task_version=?
          AND l.attempt_id=? AND l.revision=? AND l.expires_at>?`,...queryKeys,taskId,prior.task_version,prior.attempt_id,prior.revision,now).first();
      if(!exact)return null;
    }
    const readScope=prepared.reviewAccess, grant=readScope.automatic_delivery_verifier_grant;
    const readContinuation=()=>pooledContinuationPaths({...scope,taskId,grant,policyId:prepared.policy_id,sequence:prepared.sequence,
      roots:configuration?.roots,enabled:configuration?.publicationEnabled,now});
    const paths=await readContinuation();
    return paths?{...readScope,automatic_delivery_verifier_grant:{...grant,verifier_continuation_paths:paths},
      continuationRecheck:async()=>JSON.stringify(await readContinuation())===JSON.stringify(paths)}:readScope;
  }
  const verify=(request,scopedAccess)=>verifierOperation({...scope,body:request,access:'worker',now,
    automaticPoolTask:scopedAccess.automatic_delivery_verifier_grant.task_id,
    reviewDeliveryAccess:scopedAccess,
    ...(scopedAccess.automatic_delivery_verifier_grant.verifier_continuation_paths?{taskValidate,automaticPoolContinuationRecheck:scopedAccess.continuationRecheck}:{})});

  if(body?.op!==pool){
    if(!isId(body?.id)||!['storage_wait','storage_resume','interrupt','heartbeat','events','report'].includes(body.op))return null;
    const prior=await rowForId(body.id);
    if(!prior)return null;
    if(!active||!isId(body.worker_id)||prior.worker_id!==body.worker_id)return issue(403,'Exact automatic Verifier worker required');
    let reviewScope=await scoped(prior.task_id,prior);
    if(!reviewScope&&body.op==='storage_resume'&&prior.storage_wait_bytes!=null&&prior.receipt===body.receipt&&
      prior.storage_wait_operation===body.operation_id&&prior.storage_wait_profile===body.storage_profile){
      const eligible=await q(`SELECT 1 AS eligible FROM proposals p JOIN verifier_policies k
        ON k.owner_id=p.owner_id AND k.namespace=p.namespace AND k.task_id=p.task_id
        JOIN verifier_reviews v ON v.owner_id=k.owner_id AND v.namespace=k.namespace AND v.repository=k.repository AND v.policy_id=k.id
        WHERE p.owner_id=? AND p.namespace=? AND k.repository=? AND p.task_id=? AND p.version=? AND v.id=?
          AND k.expires_at>? AND v.state='active' AND v.cancelled_at IS NULL AND v.storage_wait_bytes IS NOT NULL
          AND json_extract(p.record,'$.repository')=k.repository AND json_extract(p.engine,'$.state')='verifying'
          AND json_extract(p.engine,'$.attempts[#-1].id')=v.attempt_id
          AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=v.revision
          AND NOT EXISTS (SELECT 1 FROM automatic_verifier_holds h WHERE h.owner_id=k.owner_id AND h.namespace=k.namespace
            AND h.repository=k.repository AND h.task_id=k.task_id)`,...queryKeys,prior.task_id,prior.task_version,prior.id,now).first();
      if(eligible&&poolTaskAllowed(cfg,prior.task_id)&&cfg.automatic_delivery_enabled===true&&cfg.publish_enabled===true&&
        Date.parse(cfg.automatic_delivery_since)<=now&&Number.isSafeInteger(cfg.automatic_pool_lane_ruleset_id)&&cfg.automatic_pool_lane_ruleset_id>0){
        const preferences=await deliveryPolicy({...scope,access:cfg,worker:false,body:{op:'delivery_policy'},now});
        if(preferences.status===200&&preferences.body.settings.auto_pr){
          const recovered=await claimDeliveryLease({...scope,taskId:prior.task_id,now,enabled:true,
            capacity:preferences.body.settings.automatic_delivery_limit});
          if(!recovered)return {status:200,body:{waiting:true,claim:null}};
          reviewScope=await scoped(prior.task_id,prior);
        }
      }
    }
    return reviewScope?verify(body,reviewScope):issue(409,'Exact automatic Verifier delivery lease changed');
  }
  if(!active)return issue(403,'Automatic independent Verifier pool is not enabled');
  if(!isId(body.receipt)||!isId(body.worker_id)||body.supports_custody!==true||
    body.supports_completion_review!==true||body.supports_staged_reviews!==true||
    Object.keys(body).some(key=>!['op','receipt','worker_id','supports_custody','supports_completion_review',
      'supports_staged_reviews','supports_delivery_generations'].includes(key)))
    return issue(400,'An upgraded independent Verifier worker is required for pool claims');
  const replay=await q(`SELECT v.id,v.task_id,v.task_version,v.attempt_id,v.revision,v.policy_id,v.worker_id,v.snapshot
    FROM verifier_reviews v WHERE v.owner_id=? AND v.namespace=? AND v.repository=? AND v.receipt=?`,...queryKeys,body.receipt).first();
  if(replay&&(replay.worker_id!==body.worker_id||JSON.parse(replay.snapshot).policy?.policy_origin!=='automatic_delivery_pool'))return idle;
  const taskScope=poolTaskScope(cfg);
  const candidates=replay?[replay]:(await q(`SELECT l.task_id FROM automatic_delivery_leases l JOIN proposals p
      ON p.owner_id=l.owner_id AND p.namespace=l.namespace AND p.task_id=l.task_id AND p.version=l.task_version
    WHERE l.owner_id=? AND l.namespace=? AND l.repository=? AND l.expires_at>?
      AND (? IS NULL OR l.task_id IN (SELECT value FROM json_each(?)))
    ORDER BY p.created_at,l.task_id LIMIT 10`,...queryKeys,now,taskScope,taskScope).all()).results;
  for(const candidate of candidates){
    const reviewScope=await scoped(candidate.task_id,replay);
    if(!reviewScope)continue;
    const checked=await verify({...body,op:'claim_task',task_id:candidate.task_id},reviewScope);
    if(checked.status!==200||checked.body.claim)return checked;
  }
  return idle;
}

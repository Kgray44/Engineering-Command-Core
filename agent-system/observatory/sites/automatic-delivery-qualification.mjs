import {claimDeliveryLease,readDeliveryLease} from './automatic-delivery-leases.mjs';
import {deliveryPolicy} from './delivery-policy.mjs';
import {poolTaskScope} from './automatic-delivery-task-scope.mjs';
import {operationId} from './proposal-controls.mjs';

export const leaseQualificationOperation='delivery_lease_tick';
const voyage='Kgray44/treasurehuntSoT';
const idle=(capacity=0)=>({status:200,body:{mode:'qualification_only',capacity,active:0}});

// No verifier policy, Task, GitHub, or delivery-run mutation is performed.
// Separate native ingress and an explicit qualification binding are required.
export async function qualifyDeliveryLeases({db,owner,namespace,repository,access,body,worker,deliveryWorker,now}) {
  if(!worker||!deliveryWorker||namespace!=='live'||repository!==voyage||
    access?.automatic_delivery_enabled!==true||access?.automatic_delivery_lease_qualification!==true)
    return {status:403,body:{error:'VoyageWright delivery lease qualification is not authorized'}};
  if(typeof body?.operation_id!=='string'||!operationId.test(body.operation_id)||
    Object.keys(body).some(key=>!['op','operation_id'].includes(key)))
    return {status:400,body:{error:'The repository scheduler selects canonical Tasks'}};
  const since=Date.parse(access.automatic_delivery_since);
  if(!Number.isFinite(since)||since>now)return idle();
  const policy=await deliveryPolicy({db,owner,namespace,repository,access,worker:false,body:{op:'delivery_policy'},now});
  if(policy.status!==200)return policy;
  const {settings}=policy.body;
  const capacity=settings.automatic_delivery_limit;
  if(!settings.auto_pr||!policy.body.capabilities.pr)return idle(capacity);
  const taskScope=poolTaskScope(access);
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  // Preserve live leases but do not renew idle Tasks forever. On expiry,
  // never-served and newer-generation candidates beat previously leased ones.
  const {results}=await query(`SELECT p.task_id, EXISTS(SELECT 1 FROM verifier_reviews v
    WHERE v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.repository=?
      AND v.task_id=p.task_id AND v.task_version=p.version
      AND v.attempt_id=json_extract(p.engine,'$.attempts[#-1].id')
      AND v.revision=json_extract(p.engine,'$.attempts[#-1].candidate_revision')
      AND v.state='active' AND v.cancelled_at IS NULL AND v.lease_until>?) AS reviewing
    FROM proposals p
    LEFT JOIN automatic_delivery_leases l ON l.owner_id=p.owner_id AND l.namespace=p.namespace
      AND l.repository=? AND l.task_id=p.task_id
    WHERE p.owner_id=? AND p.namespace=? AND json_extract(p.record,'$.repository')=?
      AND (? IS NULL OR p.task_id IN (SELECT value FROM json_each(?)))
      AND json_extract(p.record,'$.owner_acceptance')='not_reviewed'
      AND json_extract(p.engine,'$.state')='verifying'
      AND json_extract(p.engine,'$.pending_spec') IS NULL
      AND json_extract(p.engine,'$.attempts[#-1].state')='verifying'
      AND json_extract(p.engine,'$.attempts[#-1].executor')='codex'
      AND json_extract(p.engine,'$.attempts[#-1].finished_at')>=?
      AND NOT EXISTS(SELECT 1 FROM automatic_verifier_holds h WHERE h.owner_id=p.owner_id AND h.namespace=p.namespace
        AND h.repository=json_extract(p.record,'$.repository') AND h.task_id=p.task_id)
      AND NOT EXISTS(SELECT 1 FROM integration_runs i WHERE i.owner_id=p.owner_id AND i.namespace=p.namespace
        AND i.task_id=p.task_id AND json_extract(i.record,'$.stopped')=1)
      AND NOT EXISTS(SELECT 1 FROM verifier_reviews v WHERE v.owner_id=p.owner_id AND v.namespace=p.namespace
        AND v.repository=? AND v.task_id=p.task_id AND v.task_version=p.version
        AND v.attempt_id=json_extract(p.engine,'$.attempts[#-1].id')
        AND v.revision=json_extract(p.engine,'$.attempts[#-1].candidate_revision')
        AND v.updated_at=(SELECT max(recent.updated_at) FROM verifier_reviews recent
          WHERE recent.owner_id=v.owner_id AND recent.namespace=v.namespace AND recent.repository=v.repository
            AND recent.task_id=v.task_id AND recent.task_version=v.task_version
            AND recent.attempt_id=v.attempt_id AND recent.revision=v.revision)
        AND (v.state='externally-blocked' OR v.cancelled_at IS NOT NULL OR v.storage_wait_bytes IS NOT NULL))
    ORDER BY CASE WHEN l.task_version=p.version AND l.expires_at>? THEN 0
      WHEN l.task_version=p.version THEN 2 ELSE 1 END,
      COALESCE(l.expires_at,0),p.created_at,p.task_id LIMIT 100`,
    repository,now,repository,owner,namespace,repository,taskScope,taskScope,new Date(since).toISOString(),repository,now).all();
  let active=0;
  for(const {task_id,reviewing} of results) {
    const options={db,owner,namespace,repository,taskId:task_id,now,enabled:true,capacity};
    const current=await readDeliveryLease(options);
    const lease=current&&!reviewing?current:await claimDeliveryLease(options);
    if(lease&&++active>=capacity)break;
  }
  return {status:200,body:{mode:'qualification_only',capacity,active}};
}

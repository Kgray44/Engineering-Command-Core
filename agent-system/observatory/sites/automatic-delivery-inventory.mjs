import {poolTaskAllowed,poolTaskScope} from './automatic-delivery-task-scope.mjs';
import {readDeliveryLease} from './automatic-delivery-leases.mjs';
import {nativeInitialRoots,qualifyNativeInitialInventory} from './initial-publication-scope.mjs';
import {deliveryPolicy} from './delivery-policy.mjs';
import {operationId} from './proposal-controls.mjs';
import {sha256} from './task-telemetry.mjs';

export const inventoryOperations=new Set(['delivery_lease_inventory','delivery_lease_inventory_get','delivery_lease_inventory_preflight']);
const exactKeys=['task_version','attempt_id','spec_version','revision','base_revision'];
const repo='Kgray44/treasurehuntSoT', sha=/^[a-f0-9]{40}$/u;
const failure=(status,error)=>({status,body:{error}});
const success=(receipt,status=200)=>({status,body:{mode:'qualification_only',receipt}});

const proofCurrent=`
      AND v.state='passed' AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL
      AND length(v.report_digest)=64 AND v.report_digest NOT GLOB '*[^0-9a-f]*'
      AND json_extract(v.snapshot,'$.revision')=l.revision
      AND json_extract(v.snapshot,'$.branch')=json_extract(p.engine,'$.attempts[#-1].branch')
      AND json_extract(v.snapshot,'$.spec_version')=l.spec_version
      AND json_extract(v.snapshot,'$.base_revision')=l.base_revision
      AND json_extract(v.snapshot,'$.implementation_session')=json_extract(p.engine,'$.attempts[#-1].session_id')
      AND length(json_extract(v.report,'$.tree'))=40
      AND json_extract(v.report,'$.tree') NOT GLOB '*[^0-9a-f]*'
      AND ((json_extract(v.snapshot,'$.purpose')='custody' AND json_extract(v.report,'$.outcome')='custody-sealed')
        OR (COALESCE(json_extract(v.snapshot,'$.purpose'),'full') IN ('completion','full') AND json_extract(v.report,'$.outcome')='passed'
        AND json_extract(v.report,'$.session_id')<>json_extract(v.snapshot,'$.implementation_session')))
      AND NOT EXISTS(SELECT 1 FROM verifier_reviews later WHERE later.owner_id=v.owner_id AND later.namespace=v.namespace
        AND later.repository=v.repository AND later.task_id=v.task_id AND later.task_version=v.task_version
        AND later.attempt_id=v.attempt_id AND later.revision=v.revision AND later.updated_at>=v.updated_at
        AND (later.state IN ('externally-blocked','rejected','repair-required') OR later.cancelled_at IS NOT NULL
          OR later.storage_wait_bytes IS NOT NULL))`;
const currentProofTree=`(SELECT CASE WHEN count(DISTINCT json_extract(v.report,'$.tree'))=1
    THEN min(json_extract(v.report,'$.tree')) END FROM verifier_reviews v
    WHERE v.owner_id=l.owner_id AND v.namespace=l.namespace AND v.repository=l.repository
      AND v.task_id=l.task_id AND v.task_version=l.task_version AND v.attempt_id=l.attempt_id AND v.revision=l.revision
      ${proofCurrent})`;

// Ingress authenticates the dedicated Delivery worker before calling here.
// Admission holds no task/verifier/PR authority and persists no raw inventory.
export async function automaticDeliveryInventory({db,owner,namespace,repository,access,body,worker,deliveryWorker,now}) {
  if(!worker||!deliveryWorker||namespace!=='live'||repository!==repo||
    access?.automatic_delivery_enabled!==true||access?.automatic_delivery_lease_qualification!==true)
    return failure(403,'VoyageWright delivery inventory qualification is not authorized');
  const requested=body?.task_id, op=body?.op, id=body?.operation_id;
  const saving=op==='delivery_lease_inventory', preflight=op==='delivery_lease_inventory_preflight';
  if(!inventoryOperations.has(op)||(!preflight&&(typeof requested!=='string'||!requested.startsWith('task_')||!operationId.test(requested.slice(5))))||typeof id!=='string'||!operationId.test(id)||
    Object.keys(body).some(key=>!(saving?['op','task_id','operation_id','tree','raw_inventory',...exactKeys]:preflight?['op','operation_id']:['op','task_id','operation_id']).includes(key))||
    (saving&&(typeof body.tree!=='string'||!sha.test(body.tree)||!/[1-9a-f]/.test(body.tree)||typeof body.raw_inventory!=='string')))
    return failure(400,'An exact Task and native inventory request are required');
  if(!preflight&&!poolTaskAllowed(access,requested))return failure(403,'Task is outside automatic delivery scope');
  const taskScope=poolTaskScope(access);
  const since=Date.parse(access.automatic_delivery_since);
  if(!Number.isFinite(since)||since>now)return failure(409,'Automatic delivery is on hold');
  const policy=await deliveryPolicy({db,owner,namespace,repository,access,worker:false,body:{op:'delivery_policy'},now});
  if(policy.status!==200)return policy;
  if(!policy.body.settings.auto_pr||!policy.body.capabilities.pr)return failure(409,'Automatic publication policy is off');
  const capacity=policy.body.settings.automatic_delivery_limit;
  const roots=nativeInitialRoots(access.automatic_delivery_lease_source_roots);
  if(!roots)return failure(409,'No ordinary source-root policy is configured');
  const source_policy_digest=await sha256(JSON.stringify(roots));
  if(preflight)return selectNativeInventory({db,owner,namespace,repository,now,capacity,since,taskScope});
  const lease=await readDeliveryLease({db,owner,namespace,repository,taskId:requested,now,enabled:true,capacity});
  if(!lease||saving&&exactKeys.some(key=>body[key]!==lease[key]))
    return failure(409,'No current lease for this exact candidate');
  const q=(sql,...values)=>db.prepare(sql).bind(...values);
  const scope=[owner,namespace,repository,lease.task_id,lease.task_version,lease.attempt_id,lease.spec_version,
    lease.revision,lease.base_revision];
  // Matched inside the insert and the readback so an intervening owner change
  // or corrected candidate cannot authorize stale bytes.
  const join=`FROM automatic_delivery_leases l JOIN proposals p
    ON p.owner_id=l.owner_id AND p.namespace=l.namespace AND p.task_id=l.task_id`;
  const fresh=`WHERE l.owner_id=? AND l.namespace=? AND l.repository=? AND l.task_id=? AND l.task_version=?
      AND l.attempt_id=? AND l.spec_version=? AND l.revision=? AND l.base_revision=? AND l.expires_at>?
      AND p.version=l.task_version AND json_extract(p.record,'$.repository')=l.repository
      AND json_extract(p.record,'$.owner_acceptance')='not_reviewed'
      AND json_extract(p.engine,'$.state')='verifying' AND json_extract(p.engine,'$.pending_spec') IS NULL
      AND json_extract(p.engine,'$.attempts[#-1].state')='verifying'
      AND json_extract(p.engine,'$.attempts[#-1].executor')='codex'
      AND json_extract(p.engine,'$.attempts[#-1].branch')='codex/aads-task-' || substr(l.task_id,6)
      AND json_extract(p.engine,'$.attempts[#-1].id')=l.attempt_id
      AND json_extract(p.engine,'$.attempts[#-1].spec_version')=l.spec_version
      AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=l.revision
      AND json_extract(p.engine,'$.attempts[#-1].revision')=l.base_revision
      AND json_extract(p.engine,'$.attempts[#-1].finished_at')>=?
      AND COALESCE((SELECT s.version FROM integration_delivery_settings s
        WHERE s.owner_id=l.owner_id AND s.repository=l.repository),0)=?
      AND NOT EXISTS(SELECT 1 FROM automatic_verifier_holds h WHERE h.owner_id=l.owner_id AND h.namespace=l.namespace
        AND h.repository=l.repository AND h.task_id=l.task_id)
      AND NOT EXISTS(SELECT 1 FROM integration_runs i WHERE i.owner_id=p.owner_id AND i.namespace=p.namespace
        AND i.task_id=p.task_id AND json_extract(i.record,'$.stopped')=1)
      AND NOT EXISTS(SELECT 1 FROM verifier_reviews v WHERE v.owner_id=p.owner_id AND v.namespace=p.namespace
        AND v.repository=l.repository AND v.task_id=p.task_id AND v.task_version=p.version
        AND v.attempt_id=l.attempt_id AND v.revision=l.revision
        AND v.updated_at=(SELECT max(recent.updated_at) FROM verifier_reviews recent
          WHERE recent.owner_id=v.owner_id AND recent.namespace=v.namespace AND recent.repository=v.repository
            AND recent.task_id=v.task_id AND recent.task_version=v.task_version
            AND recent.attempt_id=v.attempt_id AND recent.revision=v.revision)
        AND (v.state='externally-blocked' OR v.cancelled_at IS NOT NULL OR v.storage_wait_bytes IS NOT NULL))`;
  const keys=[...scope,now,new Date(since).toISOString(),policy.body.version];
  const read=async()=>q(`SELECT a.receipt ${join}
    JOIN automatic_delivery_inventory a ON a.owner_id=l.owner_id AND a.namespace=l.namespace AND a.repository=l.repository
      AND a.task_id=l.task_id AND a.task_version=l.task_version AND a.attempt_id=l.attempt_id AND a.revision=l.revision
    ${fresh} AND a.tree=${currentProofTree} AND json_extract(a.receipt,'$.source_policy_digest')=?`,...keys,source_policy_digest).first();
  if(!saving){
    const observed=await read();
    return observed?success(JSON.parse(observed.receipt)):failure(404,'No current native inventory receipt');
  }
  const paths=qualifyNativeInitialInventory(body.raw_inventory,roots);
  if(!paths)return failure(409,'Native inventory lies outside the configured ordinary source policy');
  const projection={repository,task_id:lease.task_id,task_version:lease.task_version,attempt_id:lease.attempt_id,
    spec_version:lease.spec_version,revision:lease.revision,base_revision:lease.base_revision,tree:body.tree,paths,source_policy_digest};
  const digest=await sha256(JSON.stringify(projection));
  const receipt={...projection,digest,observed_at:now};
  const saved=await q(`INSERT INTO automatic_delivery_inventory(owner_id,namespace,repository,task_id,task_version,attempt_id,
    spec_version,revision,base_revision,tree,operation_id,digest,observed_at,receipt)
    SELECT l.owner_id,l.namespace,l.repository,l.task_id,l.task_version,l.attempt_id,l.spec_version,l.revision,l.base_revision,?,?,?,?,?
    ${join} ${fresh} AND ?=${currentProofTree} ON CONFLICT DO NOTHING RETURNING receipt`,body.tree,id,digest,now,JSON.stringify(receipt),...keys,body.tree).first();
  if(saved)return success(JSON.parse(saved.receipt),201);
  const prior=await read();
  if(!prior||JSON.parse(prior.receipt).digest!==digest)return failure(409,'Native inventory is stale or differs from the immutable receipt');
  const idOwner=await q('SELECT digest FROM automatic_delivery_inventory WHERE owner_id=? AND namespace=? AND repository=? AND operation_id=?',
    owner,namespace,repository,id).first();
  return !idOwner||idOwner.digest===digest?success(JSON.parse(prior.receipt)):failure(409,'Inventory operation already belongs to another candidate');
}


// Read-only discovery. It confers no attempt or send reservation; duplicates
// race safely against the immutable inventory row. Only exact sealed/full
// independent evidence may supply the tree, never implementation telemetry.
async function selectNativeInventory({db,owner,namespace,repository,now,capacity,since,taskScope}) {
  const {results}=await db.prepare(`SELECT l.task_id,l.task_version,l.attempt_id,l.spec_version,l.revision,l.base_revision,
    json_extract(v.report,'$.tree') AS tree
    FROM automatic_delivery_leases l JOIN proposals p ON p.owner_id=l.owner_id AND p.namespace=l.namespace AND p.task_id=l.task_id
    JOIN verifier_reviews v ON v.owner_id=l.owner_id AND v.namespace=l.namespace AND v.repository=l.repository
      AND v.task_id=l.task_id AND v.task_version=l.task_version AND v.attempt_id=l.attempt_id AND v.revision=l.revision
    WHERE l.owner_id=? AND l.namespace=? AND l.repository=? AND l.expires_at>?
      AND (? IS NULL OR l.task_id IN (SELECT value FROM json_each(?)))
      AND p.version=l.task_version AND json_extract(p.record,'$.repository')=l.repository
      AND json_extract(p.record,'$.owner_acceptance')='not_reviewed'
      AND json_extract(p.engine,'$.state')='verifying' AND json_extract(p.engine,'$.pending_spec') IS NULL
      AND json_extract(p.engine,'$.attempts[#-1].state')='verifying'
      AND json_extract(p.engine,'$.attempts[#-1].executor')='codex'
      AND json_extract(p.engine,'$.attempts[#-1].branch')='codex/aads-task-' || substr(l.task_id,6)
      AND json_extract(p.engine,'$.attempts[#-1].id')=l.attempt_id
      AND json_extract(p.engine,'$.attempts[#-1].spec_version')=l.spec_version
      AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=l.revision
      AND json_extract(p.engine,'$.attempts[#-1].revision')=l.base_revision
      AND json_extract(p.engine,'$.attempts[#-1].finished_at')>=?
      ${proofCurrent}
      AND NOT EXISTS(SELECT 1 FROM automatic_verifier_holds h WHERE h.owner_id=l.owner_id AND h.namespace=l.namespace
        AND h.repository=l.repository AND h.task_id=l.task_id)
      AND NOT EXISTS(SELECT 1 FROM automatic_delivery_inventory a WHERE a.owner_id=l.owner_id AND a.namespace=l.namespace
        AND a.repository=l.repository AND a.task_id=l.task_id AND a.task_version=l.task_version
        AND a.attempt_id=l.attempt_id AND a.revision=l.revision)
      AND NOT EXISTS(SELECT 1 FROM integration_runs i WHERE i.owner_id=l.owner_id AND i.namespace=l.namespace
        AND i.task_id=l.task_id AND json_extract(i.record,'$.stopped')=1)
    GROUP BY l.task_id HAVING count(DISTINCT json_extract(v.report,'$.tree'))=1
    ORDER BY p.created_at,l.task_id LIMIT ?`).bind(owner,namespace,repository,now,taskScope,taskScope,new Date(since).toISOString(),capacity).all();
  return {status:200,body:{mode:'qualification_only',candidates:results.map(candidate=>({...candidate,repository}))}};
}
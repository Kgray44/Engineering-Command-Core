import {automaticDeliveryInventory} from './automatic-delivery-inventory.mjs';
import {readDeliveryLease} from './automatic-delivery-leases.mjs';
import {deliveryPolicy} from './delivery-policy.mjs';
import {initialPublicationPaths} from './initial-publication-scope.mjs';
import {allowedVerifierContinuationPaths} from './same-pull-verifier.mjs';

const voyage='Kgray44/treasurehuntSoT';

// Resolve, do not mint, a per-operation scope. Existing protected GitHub
// checks must still validate the configured lane, inventory, exact candidate,
// independent verdict, and PR/CI state before any provider mutation.
export async function resolveAutomaticDeliveryScope({db,owner,namespace,repository,taskId,deliveryWorker,access,
  clock=Date.now,now=clock()}) {
  const lane=access?.automatic_pool_lane_ruleset_id;
  if(deliveryWorker!==true||namespace!=='live'||repository!==voyage||
    access?.automatic_delivery_pool_publication_enabled!==true||access?.automatic_delivery_enabled!==true||
    access?.publish_enabled!==true||access?.transfer_enabled!==true||!Number.isSafeInteger(lane)||lane<=0)return null;
  const scope={db,owner,namespace,repository,taskId,access};
  async function current(at) {
    const prefs=await deliveryPolicy({...scope,worker:false,body:{op:'delivery_policy'},now:at});
    if(prefs.status!==200||!prefs.body.settings.auto_pr)return null;
    const capacity=prefs.body.settings.automatic_delivery_limit;
    const lease=await readDeliveryLease({...scope,now:at,enabled:true,capacity});
    if(!lease)return null;
    const {body:{receipt}={}}=await automaticDeliveryInventory({...scope,worker:true,deliveryWorker:true,now:at,
      body:{op:'delivery_lease_inventory_get',task_id:taskId,operation_id:crypto.randomUUID()}});
    if(!receipt||receipt.task_id!==taskId||receipt.repository!==repository||receipt.task_version!==lease.task_version||
      receipt.attempt_id!==lease.attempt_id||receipt.spec_version!==lease.spec_version||
      receipt.revision!==lease.revision||receipt.base_revision!==lease.base_revision||!initialPublicationPaths(receipt.paths))return null;
    const policy=await db.prepare(`SELECT k.id,json_extract(k.configuration,'$.delivery_sequence') AS sequence
      FROM verifier_policies k JOIN verifier_reviews v ON v.owner_id=k.owner_id AND v.namespace=k.namespace AND v.repository=k.repository
        AND v.task_id=k.task_id AND v.policy_id=k.id
      WHERE k.owner_id=? AND k.namespace=? AND k.repository=? AND k.task_id=? AND k.expires_at>?
      AND json_extract(k.configuration,'$.delivery_sequence') IN ('pr_first','completion_first')
      AND v.task_version=? AND v.attempt_id=? AND v.revision=? AND v.state='passed'
      AND v.diagnostic_request_id IS NULL AND v.cancelled_at IS NULL
      AND json_extract(v.snapshot,'$.base_revision')=? AND json_extract(v.snapshot,'$.spec_version')=?
      AND json_extract(v.report,'$.tree')=?
      AND ((json_extract(v.snapshot,'$.purpose')='custody' AND json_extract(k.configuration,'$.delivery_sequence')='pr_first'
         AND json_extract(v.report,'$.outcome')='custody-sealed')
        OR (json_extract(v.snapshot,'$.purpose') IN ('completion','full') AND json_extract(v.report,'$.outcome')='passed'
         AND json_extract(v.report,'$.session_id')<>json_extract(v.snapshot,'$.implementation_session')))
      LIMIT 1`).bind(owner,namespace,repository,taskId,at,lease.task_version,lease.attempt_id,lease.revision,
      lease.base_revision,lease.spec_version,receipt.tree).first();
    return policy?{lease,receipt,policy,prefsVersion:prefs.body.version}:null;
  }
  const selected=await current(now);
  if(!selected)return null;
  const {lease,receipt,policy}=selected;
  const recheck=async()=>{
    const at=clock();
    if(at>=lease.expires_at)return false;
    const live=await current(at);
    return Boolean(live&&live.prefsVersion===selected.prefsVersion&&live.policy.id===policy.id&&
      live.lease.task_version===lease.task_version&&live.receipt.digest===receipt.digest);
  };
  return {recheck,access:{...access,automatic_delivery_tasks:[taskId],automatic_delivery_verifier_grant:{
    repository,task_id:taskId,spec_version:lease.spec_version,expires_at:lease.expires_at,lane_ruleset_id:lane,
    initial_publication_paths:[...receipt.paths],
    ...(allowedVerifierContinuationPaths(receipt.paths)?{verifier_continuation_paths:[...receipt.paths]}:{})
  }}};
}

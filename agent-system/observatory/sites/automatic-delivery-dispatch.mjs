import {resolveAutomaticDeliveryScope} from './automatic-delivery-scope.mjs';
import {poolTaskScope} from './automatic-delivery-task-scope.mjs';
import {operationId} from './proposal-controls.mjs';

const taskId=id=>typeof id==='string'&&id.startsWith('task_')&&operationId.test(id.slice(5));
const discovery=new Set(['delivery_tick','integration_claim','generation_pending_readback']);
const allowed=new Set([...discovery,'integration_begin','integration_report',
  'generation_advance_claim','generation_advance_begin','generation_advance_readback',
  'generation_proof_claim','generation_proof_begin','generation_proof_readback']);
const error=(status,text)=>({status,body:{error:text}});

// Multiplex eligible Tasks while legacy execution retains exactly one
// candidate authority per operation. Does not adopt arbitrary existing runs.
export async function dispatchAutomaticDeliveryPool(context,dispatch) {
  const {db,owner,namespace,repository,access,worker,deliveryWorker,body,now,clock}=context;
  if(!worker||!deliveryWorker||namespace!=='live'||access?.automatic_delivery_pool_publication_enabled!==true||
    body?.supports_automatic_delivery_pool!==true||!allowed.has(body.op)||typeof dispatch!=='function')
    return error(403,'Dedicated pooled Delivery worker required');
  if(typeof body.operation_id!=='string'||!operationId.test(body.operation_id)||
    (body.task_ids!==undefined&&(!Array.isArray(body.task_ids)||body.task_ids.length>50||!body.task_ids.every(taskId))))
    return error(400,'Invalid pooled Delivery poll');
  const q=(sql,...values)=>db.prepare(sql).bind(...values);
  const taskScope=poolTaskScope(access);
  let ids;
  if(discovery.has(body.op)) {
    if(body.id!==undefined)return error(400,'Pooled work selection belongs to the queue');
    const {results}=await q(`SELECT l.task_id FROM automatic_delivery_leases l JOIN proposals p
      ON p.owner_id=l.owner_id AND p.namespace=l.namespace AND p.task_id=l.task_id AND p.version=l.task_version
      WHERE l.owner_id=? AND l.namespace=? AND l.repository=? AND l.expires_at>?
      AND (? IS NULL OR l.task_id IN (SELECT value FROM json_each(?)))
      AND (? IS NULL OR l.task_id IN (SELECT value FROM json_each(?)))
      ORDER BY coalesce((SELECT min(i.updated_at) FROM integration_runs i WHERE i.owner_id=l.owner_id AND i.namespace=l.namespace
        AND i.task_id=l.task_id AND json_extract(i.record,'$.policy.automatic_lease_pool')=1),p.created_at),l.task_id LIMIT 10`,
      owner,namespace,repository,now,taskScope,taskScope,body.task_ids?JSON.stringify(body.task_ids):null,body.task_ids?JSON.stringify(body.task_ids):null).all();
    ids=results.map(row=>row.task_id);
  } else {
    if(typeof body.id!=='string'||!operationId.test(body.id))return error(400,'Exact pooled integration required');
    const row=await q(`SELECT task_id FROM integration_runs WHERE owner_id=? AND namespace=? AND id=?
      AND json_extract(record,'$.repository')=? AND json_extract(record,'$.policy.automatic_lease_pool')=1`,
      owner,namespace,body.id,repository).first();
    if(!taskId(row?.task_id)||(body.task_ids&&!body.task_ids.includes(row.task_id)))return error(404,'Exact pooled integration unavailable');
    ids=[row.task_id];
  }
  for(const id of ids){
    const resolved=await resolveAutomaticDeliveryScope({...context,taskId:id});
    if(!resolved)continue;
    const response=await dispatch({...context,access:{...resolved.access,automatic_delivery_pool_guard:resolved.recheck},
      body:{...body,task_ids:[id]}});
    if(!discovery.has(body.op)||response.status>=400&&response.status!==409||response.body.step||
      response.body.job||response.body.generation_transfer||response.body.observed)return response;
  }
  if(!discovery.has(body.op))return error(409,'Exact pooled publication authority no longer current');
  return {status:200,body:body.op==='integration_claim'?{job:null}:body.op==='generation_pending_readback'?{observed:false,state:'idle'}:{step:null}};
}

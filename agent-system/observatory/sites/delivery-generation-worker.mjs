import {reserveCurrentGeneration,reconcileCurrentGeneration} from './delivery-generation-store.mjs';

export const generationTransferOperations=new Set(['generation_advance_claim','generation_advance_begin','generation_advance_readback']);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const session=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value);
const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/u.test(value);
const allowed=(status,body)=>({status,body});
const deny=(status,error)=>allowed(status,{error});
const workLease=180_000;

export async function generationTransferOperation({db,owner,namespace,repository,body,worker,deliveryWorker,
  access,github,now,active}) {
  if(namespace!=='live'||!worker||!deliveryWorker||!access?.transfer_enabled||!access.publish_enabled||
    !access.automatic_delivery_enabled||typeof active!=='function')return deny(403,'Dedicated live delivery worker required');
  const {op,id,generation_id,worker_id,operation_id}=body??{};
  if(!generationTransferOperations.has(op)||!uuid(id)||!uuid(generation_id)||!uuid(worker_id)||!uuid(operation_id)||
    body.supports_delivery_generations!==true)return deny(400,'Exact generation and upgraded worker required');
  if(!github?.samePullSource||!github?.repairDiffAllowed)return deny(409,'Authenticated protected GitHub reader required');
  const query=(sql,...values)=>db.prepare(sql).bind(...values);
  const row=await query(`SELECT record FROM integration_runs WHERE owner_id=? AND namespace=? AND id=?`,owner,namespace,id).first();
  if(!row)return deny(404,'Delivery generation unavailable');
  const run=JSON.parse(row.record), grant=access.automatic_delivery_verifier_grant, task=run.task?.id;
  const validGrant=()=>run.repository===repository&&task&&Array.isArray(access.automatic_delivery_tasks)&&
    access.automatic_delivery_tasks.includes(task)&&Date.parse(access.automatic_delivery_since)<=now&&grant?.task_id===task&&grant.repository===repository&&
    grant.lane_ruleset_id===run.same_pull_lane?.ruleset_id&&grant.expires_at>now&&grant.expires_at<=now+86400_000&&
    run.policy?.approval==='verified_delivery_defaults'&&['pr_first','completion_first'].includes(run.policy.sequence)&&
    run.published_branch==='aads/repair-pr/'+id&&run.target==='main';
  if(!validGrant())return deny(403,'Active exact delivery scope required');
  const head=await query(`SELECT record FROM delivery_generation_events WHERE owner_id=? AND namespace=? AND repository=?
    AND integration_id=? AND task_id=? ORDER BY ordinal DESC LIMIT 1`,owner,namespace,repository,id,task).first();
  const event=head?JSON.parse(head.record):null;
  if(!event||event.generation_id!==generation_id||event.previous_head!==run.head_sha)return deny(409,'Active generation changed');
  const scope=[owner,namespace,repository];
  function sourceRequest(candidate){
    return {integration_id:id,pr_number:run.pr_number,branch:run.published_branch,prior:event.previous_head,
      candidate:candidate.head,tree:candidate.tree,base:event.base_stop,proof_branch:candidate.proof_branch,
      repair_id:candidate.attempt_id.slice(8),lane_ruleset_id:grant.lane_ruleset_id};
  }
  async function reviewCurrent() {
    const current=await query(`SELECT p.version,p.engine,p.record,v.id,v.attempt_id,v.revision,v.report,v.report_digest,v.snapshot,
      k.id AS policy_id,k.configuration,k.expires_at
      FROM proposals p JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace
        AND v.task_id=p.task_id AND v.task_version=p.version
      JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository
        AND k.task_id=v.task_id AND k.id=v.policy_id
      WHERE p.owner_id=? AND p.namespace=? AND v.repository=? AND p.task_id=? AND k.id=? AND k.expires_at>?
        AND v.state='passed' AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL
        AND json_extract(v.snapshot,'$.purpose')='full' AND json_extract(v.snapshot,'$.delivery_generation_id')=?
      ORDER BY v.updated_at DESC LIMIT 1`,...scope,task,run.policy.verifier_policy_id,now,generation_id).first();
    if(!current)return null;
    const engine=JSON.parse(current.engine), record=JSON.parse(current.record), report=JSON.parse(current.report),
      snapshot=JSON.parse(current.snapshot), cfg=JSON.parse(current.configuration), attempt=engine.attempts.at(-1);
    const binding=snapshot.published_binding;
    if(record.repository!==repository||record.owner_acceptance!=='not_reviewed'||engine.state!=='verifying'||engine.pending_spec||
      engine.delivery_generation_id!==generation_id||attempt?.id!==current.attempt_id||attempt.candidate_revision!==current.revision||
      attempt.revision!==event.previous_head||attempt.spec_version!==grant.spec_version||
      snapshot.base_revision!==event.previous_head||snapshot.spec_version!==grant.spec_version||snapshot.revision!==current.revision||
      snapshot.implementation_session!==attempt.session_id||!binding||binding.integration_id!==id||binding.pr_number!==run.pr_number||
      binding.head_sha!==event.previous_head||binding.base_sha!==event.base_stop||binding.lane_ruleset_id!==grant.lane_ruleset_id||
      report.outcome!=='passed'||!sha(report.tree)||report.session_id===attempt.session_id||!session(report.session_id)||
      cfg.delivery_sequence!==run.policy.sequence||!Number.isSafeInteger(cfg.max_repairs)||cfg.max_repairs<event.spent||
      !sha(current.revision)||!/^[a-f0-9]{64}$/u.test(current.report_digest??''))return null;
    return {review:{purpose:'full',outcome:'passed',policy_id:current.policy_id,repository,integration_id:id,task_id:task,
      pr_number:run.pr_number,base:event.base_stop,review_generation_id:generation_id,prior:event.previous_head,head:current.revision,
      tree:report.tree,attempt_id:attempt.id,task_version:current.version,review_id:current.id,report_digest:current.report_digest,
      implementation_session:attempt.session_id,verifier_session:report.session_id},
      policy:{id:current.policy_id,max_repairs:cfg.max_repairs,expires_at:current.expires_at}};
  }
  if(op==='generation_advance_claim') {
    if(event.kind!=='generation_opened'||run.stopped)return deny(409,'Generation already claimed or stopped');
    const proof=await reviewCurrent(); if(!proof)return deny(409,'Exact full review required');
    const permit=await reserveCurrentGeneration({db,owner,namespace,run,history:[event],...proof,grant,now,
      expected_generation:generation_id,event_id:operation_id,github,active,worker_lease:{worker_id,expires_at:now+workLease}});
    if(!permit)return deny(409,'Generation proof or reservation changed');
    return allowed(200,{job:{id,generation_id,reservation_id:permit.event_id,expected_version:run.version,
      branch:run.published_branch,prior:run.head_sha,candidate:proof.review.head,tree:proof.review.tree}});
  }
  if(event.kind!=='advance_reserved'||event.event_id!==body.reservation_id||event.worker_lease?.worker_id!==worker_id||
    body.expected_version!==run.version||body.tree!==event.tree)return deny(409,'Exact generation lease changed');
  if(op==='generation_advance_begin') {
    if(run.stopped||event.worker_lease.expires_at<=now)return deny(409,'Generation lease expired or stopped');
    const proof=await reviewCurrent();
    if(proof?.review.review_id!==event.review_id||proof.review.report_digest!==event.report_digest)return deny(409,'Review changed');
    const remote=await github.samePullSource(sourceRequest(event));
    if(remote?.repository!==repository||remote.pr_number!==run.pr_number||remote.branch!==run.published_branch||
      remote.head_sha!==event.previous_head||remote.base_sha!==event.base_stop||remote.proof_branch!==event.proof_branch||
      remote.proof_head!==event.head||remote.proof_tree!==event.tree||
      !await github.repairDiffAllowed(event.previous_head,event.head,event.paths)||!await active())return deny(409,'Protected generation source changed');
    const written=await query(`INSERT INTO delivery_generation_transfer_leases(owner_id,namespace,repository,integration_id,generation_id,
      reservation_event,worker_id,send_event,started_at)
      SELECT h.owner_id,h.namespace,h.repository,h.integration_id,h.generation_id,h.event_id,?,?,?
      FROM delivery_generation_events h JOIN integration_runs i ON i.owner_id=h.owner_id AND i.namespace=h.namespace AND i.id=h.integration_id
      JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
      JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.task_id=p.task_id AND v.task_version=p.version
      JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id
      WHERE h.owner_id=? AND h.namespace=? AND h.repository=? AND h.integration_id=? AND h.generation_id=? AND h.event_id=?
        AND h.kind='advance_reserved' AND i.version=? AND i.head_sha=? AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
        AND v.repository=h.repository AND v.id=? AND v.report_digest=? AND v.cancelled_at IS NULL AND v.state='passed'
        AND k.expires_at>? AND k.id=json_extract(h.record,'$.policy_id')
        AND json_extract(h.record,'$.worker_lease.worker_id')=? AND json_extract(h.record,'$.worker_lease.expires_at')>?
        AND json_extract(p.engine,'$.state')='verifying' AND p.version=json_extract(h.record,'$.task_version')
        AND json_extract(p.engine,'$.attempts[#-1].id')=v.attempt_id AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=v.revision
        AND v.attempt_id=json_extract(h.record,'$.attempt_id') AND v.revision=json_extract(h.record,'$.head')
        AND v.diagnostic_request_id IS NULL AND json_extract(v.report,'$.tree')=json_extract(h.record,'$.tree')
        AND json_extract(v.snapshot,'$.purpose')='full' AND json_extract(v.snapshot,'$.delivery_generation_id')=h.generation_id
        AND json_extract(p.engine,'$.delivery_generation_id')=h.generation_id
        AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
          AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal)
      ON CONFLICT DO NOTHING RETURNING send_event`,worker_id,operation_id,now,...scope,id,generation_id,event.event_id,
      run.version,run.head_sha,event.review_id,event.report_digest,now,worker_id,now).first();
    return written?allowed(200,{send:true}):deny(409,'Send was already reserved or became stale');
  }
  const sent=await query(`SELECT send_event FROM delivery_generation_transfer_leases
    WHERE owner_id=? AND namespace=? AND repository=? AND integration_id=? AND generation_id=? AND reservation_event=? AND worker_id=?`,
    ...scope,id,generation_id,event.event_id,worker_id).first();
  if(!sent)return deny(409,'No exact worker send authorization');
  const observed=await reconcileCurrentGeneration({db,owner,namespace,run,expected_generation:generation_id,
    reservation_id:event.event_id,event_id:operation_id,github,now});
  return allowed(200,{observed:Boolean(observed),state:observed?'checking':'awaiting_readback'});
}

import {observedGenerationSource} from './delivery-generation-admission.mjs';
import {reserveCurrentGeneration,reconcileCurrentGeneration} from './delivery-generation-store.mjs';

export const generationTransferOperations=new Set(['generation_advance_claim','generation_advance_begin','generation_advance_readback',
  'generation_proof_claim','generation_proof_begin','generation_proof_readback','generation_pending_readback']);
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
  if(!generationTransferOperations.has(op)||(op!=='generation_pending_readback'&&(!uuid(id)||!uuid(generation_id)))||!uuid(worker_id)||!uuid(operation_id)||
    body.supports_delivery_generations!==true)return deny(400,'Exact generation and upgraded worker required');
  if(!await active())return deny(403,'Active exact generation delivery scope required');
  if(!github?.samePullSource||!github?.repairDiffAllowed)return deny(409,'Authenticated protected GitHub reader required');
  const query=(sql,...values)=>db.prepare(sql).bind(...values);
  if(op==='generation_pending_readback') {
    // Read-only queue discovery. A restarted worker never receives an old
    // send permit. It may reconcile authenticated state for one sent update.
    const keys=Array.isArray(access.automatic_delivery_tasks)?access.automatic_delivery_tasks:[];
    const grant=access.automatic_delivery_verifier_grant;
    if(!grant||!keys.includes(grant.task_id)||grant.repository!==repository||grant.expires_at<=now)
      return deny(403,'Active exact delivery scope required');
    const pending=await query(`SELECT h.record AS reserved,i.record AS integration
      FROM delivery_generation_transfer_leases s JOIN delivery_generation_events h
        ON h.owner_id=s.owner_id AND h.namespace=s.namespace AND h.repository=s.repository
        AND h.integration_id=s.integration_id AND h.generation_id=s.generation_id AND h.event_id=s.reservation_event
      JOIN integration_runs i ON i.owner_id=h.owner_id AND i.namespace=h.namespace AND i.id=h.integration_id
      WHERE h.owner_id=? AND h.namespace=? AND h.repository=? AND h.task_id=? AND h.kind='advance_reserved'
      AND json_extract(i.record,'$.repository')=h.repository
      AND json_extract(i.record,'$.same_pull_lane.ruleset_id')=?
      AND coalesce(json_extract(i.record,'$.policy.automatic_lease_pool'),0)=?
      AND i.head_sha=json_extract(h.record,'$.previous_head')
      AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
        AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal)
      ORDER BY s.started_at LIMIT 1`,owner,namespace,repository,grant.task_id,grant.lane_ruleset_id,Number(Boolean(access.automatic_delivery_pool_guard))).first();
    if(pending) {
      const reserved=JSON.parse(pending.reserved), run=JSON.parse(pending.integration);
      const seen=await reconcileCurrentGeneration({db,owner,namespace,run,expected_generation:reserved.generation_id,
        reservation_id:reserved.event_id,event_id:operation_id,github,now});
      return allowed(200,{observed:Boolean(seen),state:seen?'checking':'awaiting_readback'});
    }
    const proof=await query(`SELECT a.*,i.record AS integration FROM delivery_generation_proofs a
      JOIN integration_runs i ON i.owner_id=a.owner_id AND i.namespace=a.namespace AND i.id=a.integration_id
      JOIN delivery_generation_events h ON h.owner_id=a.owner_id AND h.namespace=a.namespace AND h.repository=a.repository
        AND h.integration_id=a.integration_id AND h.event_id=a.opening_event AND h.generation_id=a.generation_id
      WHERE a.owner_id=? AND a.namespace=? AND a.repository=? AND i.task_id=? AND a.send_event IS NOT NULL AND a.verified_at IS NULL
        AND json_extract(i.record,'$.repository')=a.repository
        AND json_extract(i.record,'$.same_pull_lane.ruleset_id')=?
      AND coalesce(json_extract(i.record,'$.policy.automatic_lease_pool'),0)=?
        AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
          AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal)
      ORDER BY a.expires_at LIMIT 1`,owner,namespace,repository,grant.task_id,grant.lane_ruleset_id,Number(Boolean(access.automatic_delivery_pool_guard))).first();
    if(!proof)return allowed(200,{observed:false,state:'idle'});
    return generationTransferOperation({db,owner,namespace,repository,worker,deliveryWorker,access,github,now,active,
      body:{...body,op:'generation_proof_readback',id:proof.integration_id,generation_id:proof.generation_id,
        claim_id:proof.claim_id,tree:proof.tree,expected_version:JSON.parse(proof.integration).version}});
  }
  const row=await query(`SELECT record FROM integration_runs WHERE owner_id=? AND namespace=? AND id=?`,owner,namespace,id).first();
  if(!row)return deny(404,'Delivery generation unavailable');
  const run=JSON.parse(row.record), grant=access.automatic_delivery_verifier_grant, task=run.task?.id;
  const validGrant=()=>run.repository===repository&&task&&Array.isArray(access.automatic_delivery_tasks)&&
    access.automatic_delivery_tasks.includes(task)&&Date.parse(access.automatic_delivery_since)<=now&&grant?.task_id===task&&grant.repository===repository&&
    grant.lane_ruleset_id===run.same_pull_lane?.ruleset_id&&grant.expires_at>now&&grant.expires_at<=now+86400_000&&
    Boolean(run.policy?.automatic_lease_pool)===Boolean(access.automatic_delivery_pool_guard)&&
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
      repair_id:candidate.attempt_id.slice(8),lane_ruleset_id:grant.lane_ruleset_id,chain:candidate.chain};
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
      attempt.revision!==(event.rejected_chain?.at(-1)??event.previous_head)||attempt.spec_version!==grant.spec_version||
      snapshot.base_revision!==attempt.revision||snapshot.spec_version!==grant.spec_version||snapshot.revision!==current.revision||
      snapshot.implementation_session!==attempt.session_id||!binding||binding.integration_id!==id||binding.pr_number!==run.pr_number||
      binding.head_sha!==event.previous_head||binding.base_sha!==event.base_stop||binding.lane_ruleset_id!==grant.lane_ruleset_id||
      report.outcome!=='passed'||!sha(report.tree)||report.session_id===attempt.session_id||!session(report.session_id)||
      cfg.delivery_sequence!==run.policy.sequence||!Number.isSafeInteger(cfg.max_repairs)||cfg.max_repairs<event.spent||
      !sha(current.revision)||!/^[a-f0-9]{64}$/u.test(current.report_digest??''))return null;
    return {review:{purpose:'full',outcome:'passed',policy_id:current.policy_id,repository,integration_id:id,task_id:task,
      pr_number:run.pr_number,base:event.base_stop,review_generation_id:generation_id,prior:event.previous_head,head:current.revision,
      tree:report.tree,attempt_id:attempt.id,task_version:current.version,review_id:current.id,report_digest:current.report_digest,
      implementation_session:attempt.session_id,verifier_session:report.session_id},
      policy:{id:current.policy_id,max_repairs:cfg.max_repairs,expires_at:current.expires_at},retained_branch:attempt.branch};
  }
  async function storedProof() {
    return query(`SELECT * FROM delivery_generation_proofs WHERE owner_id=? AND namespace=? AND repository=?
      AND integration_id=? AND generation_id=? AND opening_event=?`,...scope,id,generation_id,event.event_id).first();
  }
  async function reviewProof(proof) {
    const {review,retained_branch}=proof;
    if(retained_branch!=='codex/aads-task-'+task.slice(5))return null;
    const branch='aads/integration/'+review.attempt_id.slice(8);
    const chain=event.rejected_chain?.length?[...event.rejected_chain,review.head]:undefined;
    return {branch,tree:review.tree,head:review.head,attempt_id:review.attempt_id,chain,
      taskView:{id:task,head_sha:review.head,parent_sha:chain?.at(-2)??event.previous_head,tree_sha:review.tree,branch:retained_branch},
      proofView:{task_id:task,candidate_sha:review.head,head_sha:event.previous_head,tree_sha:review.tree,
        retained_branch,attempt_id:review.attempt_id,...(chain?{chain}:{})}};
  }
  if(op.startsWith('generation_proof_')) {
    if(!['generation_opened','verifier_continued'].includes(event.kind)||run.stopped)return deny(409,'Generation proof is no longer available');
    const proof=await reviewCurrent(), current=proof&&await reviewProof(proof);
    if(!current)return deny(409,'Exact full review required for the candidate proof');
    if(op==='generation_proof_claim') {
      if(!await active())return deny(409,'Generation publication is off or out of scope');
      const claimed=await query(`INSERT INTO delivery_generation_proofs(owner_id,namespace,repository,integration_id,
        generation_id,opening_event,claim_id,worker_id,expires_at,proof_branch,candidate,tree,review_id,report_digest)
        SELECT h.owner_id,h.namespace,h.repository,h.integration_id,h.generation_id,h.event_id,?,?,?,?,?,?,?,?
        FROM delivery_generation_events h JOIN integration_runs i ON i.owner_id=h.owner_id AND i.namespace=h.namespace AND i.id=h.integration_id
        JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
        JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.repository=h.repository
          AND v.task_id=p.task_id AND v.task_version=p.version
        WHERE h.owner_id=? AND h.namespace=? AND h.repository=? AND h.integration_id=? AND h.generation_id=? AND h.event_id=?
          AND h.kind IN ('generation_opened','verifier_continued') AND i.version=? AND i.head_sha=? AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
          AND v.id=? AND v.report_digest=? AND v.state='passed' AND v.cancelled_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
            AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal)
        ON CONFLICT DO NOTHING RETURNING claim_id`,operation_id,worker_id,now+workLease,current.branch,current.head,current.tree,
        proof.review.review_id,proof.review.report_digest,...scope,id,generation_id,event.event_id,run.version,run.head_sha,
        proof.review.review_id,proof.review.report_digest).first();
      if(!claimed)return deny(409,'Proof was already claimed or changed');
      return allowed(200,{job:{kind:'repair_proof',integration_id:id,generation_id,claim_id:claimed.claim_id,
        expected_version:run.version,ref_id:current.attempt_id.slice(8),branch:current.branch,repair_paths:event.paths,
        task:current.taskView,proof:current.proofView}});
    }
    const row=await storedProof();
    if(!row||row.claim_id!==body.claim_id||body.expected_version!==run.version||body.tree!==row.tree||
      row.tree!==current.tree||row.candidate!==current.head||row.review_id!==proof.review.review_id||
      row.report_digest!==proof.review.report_digest||row.proof_branch!==current.branch)return deny(409,'Exact proof claim changed');
    if(op==='generation_proof_begin') {
      if(row.worker_id!==worker_id||row.expires_at<=now||row.send_event||!github.publicationSource||
        (body.shallow_base!==undefined&&(!sha(body.shallow_base)||!github.transferAnchor||!await github.transferAnchor(body.shallow_base))))
        return deny(409,'Exact proof upload lease changed');
      const previous=observedGenerationSource(run);
      if(previous?.status!=='observed'||previous.candidate!==event.previous_head||previous.base!==event.base_stop)
        return deny(409,'Previous protected PR proof unavailable');
      const old=await github.samePullSource({integration_id:id,pr_number:run.pr_number,branch:run.published_branch,
        prior:previous.prior,candidate:previous.candidate,tree:previous.tree,base:previous.base,
        proof_branch:previous.proof_branch,repair_id:previous.repair_id,lane_ruleset_id:previous.lane_ruleset_id,chain:previous.chain});
      if(old?.repository!==repository||old.pr_number!==run.pr_number||old.branch!==run.published_branch||
        old.head_sha!==event.previous_head||old.base_sha!==event.base_stop||old.tree_sha!==event.previous_tree||
        old.proof_head!==previous.candidate||old.proof_tree!==previous.tree||old.proof_branch!==previous.proof_branch)
        return deny(409,'Previously observed protected PR head changed');
      const pre=await github.publicationSource(current.taskView,current.branch);
      if(!(pre?.transfer_required||pre?.available&&pre.tree_sha===current.tree&&!pre.pr_number)||!await active())
        return deny(409,'Protected proof destination changed');
      const send=await query(`UPDATE delivery_generation_proofs AS a SET send_event=?
        WHERE owner_id=? AND namespace=? AND repository=? AND integration_id=? AND generation_id=? AND claim_id=?
          AND worker_id=? AND expires_at>? AND send_event IS NULL
          AND EXISTS(SELECT 1 FROM integration_runs i JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
          JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.repository=a.repository
            AND v.task_id=p.task_id AND v.task_version=p.version
          JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id
          WHERE i.owner_id=a.owner_id AND i.namespace=a.namespace AND i.id=a.integration_id
          AND i.version=? AND i.head_sha=? AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
          AND json_extract(p.engine,'$.delivery_generation_id')=a.generation_id AND v.id=a.review_id
          AND v.revision=a.candidate AND v.report_digest=a.report_digest AND v.state='passed' AND v.cancelled_at IS NULL
          AND k.expires_at>? AND k.id=json_extract(i.record,'$.policy.verifier_policy_id'))
        RETURNING send_event`,operation_id,...scope,id,generation_id,row.claim_id,worker_id,now,run.version,run.head_sha,now).first();
      return send?allowed(200,{send:true}):deny(409,'Proof upload already started or changed');
    }
    if(!row.send_event)return deny(409,'No authorized proof upload to reconcile');
    const remote=await github.samePullSource(sourceRequest({head:current.head,tree:current.tree,proof_branch:current.branch,attempt_id:current.attempt_id,chain:current.chain}));
    if(remote?.repository!==repository||remote.pr_number!==run.pr_number||remote.branch!==run.published_branch||
      remote.head_sha!==event.previous_head||remote.base_sha!==event.base_stop||remote.proof_branch!==current.branch||
      remote.proof_head!==current.head||remote.proof_tree!==current.tree||
      !await github.repairDiffAllowed(event.previous_head,current.head,event.paths,current.chain))
      return allowed(200,{observed:false,state:'awaiting_proof'});
    const observed=await query(`UPDATE delivery_generation_proofs AS a SET verified_at=COALESCE(verified_at,?)
      WHERE owner_id=? AND namespace=? AND repository=? AND integration_id=? AND generation_id=? AND claim_id=? AND send_event=?
      AND EXISTS(SELECT 1 FROM integration_runs i JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
        JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.repository=a.repository
          AND v.task_id=p.task_id AND v.task_version=p.version
        WHERE i.owner_id=a.owner_id AND i.namespace=a.namespace AND i.id=a.integration_id
        AND i.version=? AND i.head_sha=? AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
        AND v.id=a.review_id AND v.revision=a.candidate AND v.report_digest=a.report_digest AND v.state='passed'
        AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL)
      RETURNING verified_at`,now,...scope,id,generation_id,row.claim_id,row.send_event,run.version,event.previous_head).first();
    return allowed(200,{observed:Boolean(observed),state:observed?'proof_verified':'awaiting_proof'});
  }
  if(op==='generation_advance_claim') {
    if(!['generation_opened','verifier_continued'].includes(event.kind)||run.stopped)return deny(409,'Generation already claimed or stopped');
    const proof=await reviewCurrent(); if(!proof)return deny(409,'Exact full review required');
    const frozen=await storedProof();
    if(!frozen?.verified_at||!frozen.send_event||frozen.candidate!==proof.review.head||frozen.tree!==proof.review.tree||
      frozen.review_id!==proof.review.review_id||frozen.report_digest!==proof.review.report_digest)
      return deny(409,'Exact generation proof must be frozen and independently observed');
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
      !await github.repairDiffAllowed(event.previous_head,event.head,event.paths,event.chain)||!await active())return deny(409,'Protected generation source changed');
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

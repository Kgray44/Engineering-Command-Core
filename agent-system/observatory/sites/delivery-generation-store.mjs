import {observeGenerationAdvance,reserveGenerationAdvance} from './delivery-generations.mjs';

export async function appendGenerationEvent({db,owner,namespace,repository,integration_id,expected_version,
  expected_head,event,previous_event_id,strict_reservation=false,bootstrap=false}) {
  if(!event||event.integration_id!==integration_id||event.repository!==repository||!Number.isSafeInteger(expected_version)||
    expected_version<1||typeof expected_head!=='string'||!/^[a-f0-9]{40}$/u.test(expected_head)||
    !['generation_opened','advance_reserved','advance_observed'].includes(event.kind)||
    typeof event.event_id!=='string'||typeof event.generation_id!=='string')return null;
  const anchor=event.kind==='generation_opened'?event.prior_event_id:
    event.kind==='advance_reserved'?event.opening_event_id:event.reservation_event;
  if(previous_event_id!==null&&anchor!==previous_event_id)return null;
  const sql=`
  WITH prior AS (
    SELECT ordinal,event_id,kind,generation_id,generation_number FROM delivery_generation_events
    WHERE owner_id=? AND namespace=? AND repository=? AND integration_id=? ORDER BY ordinal DESC LIMIT 1
  )
  INSERT INTO delivery_generation_events(owner_id,namespace,repository,integration_id,task_id,ordinal,generation_id,
    generation_number,event_id,kind,record)
  SELECT i.owner_id,i.namespace,?,i.id,i.task_id,COALESCE(p.ordinal,0)+1,?,?,?, ?,?
  FROM integration_runs i LEFT JOIN prior p ON 1=1
  WHERE i.owner_id=? AND i.namespace=? AND i.id=? AND i.task_id=? AND i.version=? AND i.head_sha=?
    AND json_extract(i.record,'$.repository')=?
    AND (?=0 OR EXISTS (
      SELECT 1 FROM proposals p JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.task_id=p.task_id
      JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id
      WHERE p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id AND p.version=?
        AND json_extract(p.record,'$.owner_acceptance')='not_reviewed' AND json_extract(p.record,'$.repository')=?
        AND json_extract(p.engine,'$.state')='verifying' AND json_extract(p.engine,'$.delivery_generation_id')=?
        AND json_extract(p.engine,'$.attempts[#-1].id')=? AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=?
        AND v.repository=? AND v.id=? AND v.task_version=p.version AND v.attempt_id=? AND v.revision=?
        AND v.state='passed' AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL AND v.report_digest=?
        AND json_extract(v.report,'$.outcome')='passed' AND json_extract(v.report,'$.tree')=?
        AND json_extract(v.report,'$.session_id')<>json_extract(p.engine,'$.attempts[#-1].session_id')
        AND json_extract(v.snapshot,'$.implementation_session')=json_extract(p.engine,'$.attempts[#-1].session_id')
        AND json_extract(v.snapshot,'$.spec_version')=json_extract(p.engine,'$.attempts[#-1].spec_version')
        AND json_extract(v.snapshot,'$.base_revision')=json_extract(p.engine,'$.attempts[#-1].revision')
        AND json_extract(v.snapshot,'$.purpose')='full' AND json_extract(v.snapshot,'$.delivery_generation_id')=?
        AND json_extract(v.snapshot,'$.published_binding.integration_id')=i.id
        AND json_extract(v.snapshot,'$.published_binding.pr_number')=i.pr_number
        AND json_extract(v.snapshot,'$.published_binding.head_sha')=i.head_sha
        AND json_extract(v.snapshot,'$.published_binding.base_sha')=?
        AND json_extract(v.snapshot,'$.published_binding.lane_ruleset_id')=json_extract(i.record,'$.same_pull_lane.ruleset_id')
        AND k.id=json_extract(i.record,'$.policy.verifier_policy_id') AND k.expires_at>?))
    AND (?=0 OR (
      json_extract(i.record,'$.same_pull_advance.status')='observed'
      AND json_extract(i.record,'$.same_pull_advance.operation_id')=?
      AND json_extract(i.record,'$.same_pull_advance.candidate')=i.head_sha
      AND i.state IN ('checking','blocked','merge_ready')
      AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
      AND COALESCE(json_type(i.record,'$.merge_attempt'),'null')<>'object'
      AND EXISTS(SELECT 1 FROM verifier_reviews v JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace
        AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id
        WHERE v.owner_id=i.owner_id AND v.namespace=i.namespace AND v.repository=? AND v.task_id=i.task_id
        AND v.id=? AND v.attempt_id=? AND v.task_version=? AND v.revision=i.head_sha
        AND v.state='passed' AND v.report_digest=? AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL
        AND k.id=json_extract(i.record,'$.policy.verifier_policy_id') AND k.expires_at>?
        AND json_extract(v.snapshot,'$.purpose')='full' AND json_extract(v.report,'$.tree')=?)))
    AND ((p.ordinal IS NULL AND ? IS NULL AND ?='advance_observed' AND ?=1)
      OR (p.event_id=? AND (
        (?='generation_opened' AND p.kind='advance_observed' AND ?=p.generation_number+1 AND ?<>p.generation_id)
        OR (p.generation_number=? AND p.generation_id=? AND (
          (p.kind IN ('generation_opened','verifier_continued') AND ?='advance_reserved') OR
          (p.kind='advance_reserved' AND ?='advance_observed'))))))
  ON CONFLICT DO NOTHING RETURNING ordinal,event_id`;
  return await db.prepare(sql).bind(owner,namespace,repository,integration_id,repository,event.generation_id,event.number,event.event_id,
    event.kind,JSON.stringify(event),owner,namespace,integration_id,event.task_id,expected_version,expected_head,repository,
    Number(strict_reservation),event.task_version??null,repository,event.generation_id,event.attempt_id??null,event.head??null,
    repository,event.review_id??null,event.attempt_id??null,event.head??null,event.report_digest??null,event.tree??null,
    event.generation_id,event.base_stop??null,event.reserved_at??null,
    Number(bootstrap),event.event_id,repository,event.review_id??null,event.attempt_id??null,event.task_version??null,
    event.report_digest??null,event.observed_at??null,event.tree??null,
    previous_event_id,event.kind,event.number,previous_event_id,event.kind,event.number,event.generation_id,
    event.number,event.generation_id,event.kind,event.kind).first();
}

// Reserves state only: no network effect is permitted until this exact CAS
// returned a new receipt. A late result uses the existing readback path, not
// an unrelated replacement reservation. No production worker consumes this
// until it can create and install the generation-scoped review snapshot.
export async function reserveCurrentGeneration({db,owner,namespace,run,history,policy,grant,now,review,expected_generation,event_id,
  github,active,worker_lease}) {
  const event=reserveGenerationAdvance({run,history,policy,grant,now,review,expected_generation,event_id});
  if(!event||!github?.samePullSource||!github?.repairDiffAllowed||typeof active!=='function')return null;
  const observation=await github.samePullSource({integration_id:run.id,pr_number:run.pr_number,branch:run.published_branch,
    prior:event.previous_head,candidate:event.head,tree:event.tree,base:event.base_stop,proof_branch:event.proof_branch,
    repair_id:event.attempt_id.slice(8),lane_ruleset_id:event.lane_ruleset_id,chain:event.chain});
  if(!observation||observation.repository!==event.repository||observation.pr_number!==event.pr_number||
    observation.branch!==event.branch||observation.head_sha!==event.previous_head||observation.base_sha!==event.base_stop||
    observation.proof_branch!==event.proof_branch||observation.proof_head!==event.head||observation.proof_tree!==event.tree||
    !await github.repairDiffAllowed(event.previous_head,event.head,event.paths,event.chain)||!await active())return null;
  return await appendGenerationEvent({db,owner,namespace,repository:run.repository,integration_id:run.id,
    expected_version:run.version,expected_head:run.head_sha,previous_event_id:event.opening_event_id,
    strict_reservation:true,event:{...event,reserved_at:now,...(worker_lease?{worker_lease}:{})}});
}

const operationId=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value);
const exactSHA=value=>typeof value==='string'&&/^[a-f0-9]{40}$/u.test(value);
const same=(a,b,keys)=>!!a&&!!b&&keys.every(key=>a[key]===b[key]);

// Import the prior protected advance once. This cannot reopen a merged Task,
// bootstrap an already superseded ref, or turn a custody pass into history.
export async function bootstrapObservedGeneration({db,owner,namespace,run,grant,now,github,active,worker_lease}) {
  const old=run?.same_pull_advance, source=run?.reviewed_source, taskId=run?.task?.id;
  if(namespace!=='live'||!old||old.status!=='observed'||run.stopped||run.merge_attempt||
    !['checking','blocked','merge_ready'].includes(run.state)||!taskId||run.target!=='main'||
    run.policy?.approval!=='verified_delivery_defaults'||!['pr_first','completion_first'].includes(run.policy.sequence)||
    run.pr_number!==old.pr_number||run.published_branch!=='aads/repair-pr/'+run.id||old.branch!==run.published_branch||
    old.task_id!==taskId||old.candidate!==run.head_sha||!exactSHA(old.base)||!exactSHA(old.prior)||!exactSHA(old.tree)||
    !same(source,{id:taskId,attempt_id:old.attempt_id,task_version:old.task_version,head_sha:old.candidate,
      tree_sha:old.tree,review_id:old.review_id},['id','attempt_id','task_version','head_sha','tree_sha','review_id'])||
    !operationId(old.operation_id)||!operationId(old.repair_id)||old.attempt_id!=='attempt_'+old.repair_id||
    old.proof_branch!=='aads/integration/'+old.repair_id||old.lane_ruleset_id!==run.same_pull_lane?.ruleset_id||
    grant?.task_id!==taskId||grant.repository!==run.repository||grant.lane_ruleset_id!==old.lane_ruleset_id||
    !(grant.expires_at>now)||!github?.samePullSource||typeof active!=='function')return null;
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  const row=await query(`SELECT p.engine,p.record,v.report,v.snapshot,v.report_digest,k.configuration FROM proposals p
    JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.task_id=p.task_id AND v.task_version=p.version
    JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository
      AND k.task_id=v.task_id AND k.id=v.policy_id
    WHERE p.owner_id=? AND p.namespace=? AND p.task_id=? AND p.version=? AND v.repository=? AND v.id=? AND v.attempt_id=?
      AND v.revision=? AND v.state='passed' AND v.diagnostic_request_id IS NULL AND v.cancelled_at IS NULL AND k.id=? AND k.expires_at>?`,
    owner,namespace,taskId,old.task_version,run.repository,old.review_id,old.attempt_id,old.candidate,run.policy.verifier_policy_id,now).first();
  if(!row||!/^[a-f0-9]{64}$/u.test(row.report_digest??''))return null;
  const engine=JSON.parse(row.engine), task=JSON.parse(row.record), report=JSON.parse(row.report), snapshot=JSON.parse(row.snapshot),
    config=JSON.parse(row.configuration), last=engine.attempts?.at(-1);
  const binding={integration_id:run.id,pr_number:run.pr_number,head_sha:old.prior,base_sha:old.base,lane_ruleset_id:old.lane_ruleset_id};
  const spent=(engine.verifier_repairs?.length??0)+(engine.ci_source_repair?1:0);
  if(task.repository!==run.repository||task.owner_acceptance!=='not_reviewed'||engine.state!=='verifying'||engine.delivery_generation_id||
    last?.id!==old.attempt_id||last.candidate_revision!==old.candidate||last.spec_version!==grant.spec_version||
    snapshot.purpose!=='full'||snapshot.delivery_generation_id||snapshot.spec_version!==grant.spec_version||snapshot.revision!==old.candidate||
    snapshot.base_revision!==last.revision||snapshot.implementation_session!==last.session_id||
    !same(snapshot.published_binding,binding,Object.keys(binding))||report.outcome!=='passed'||report.tree!==old.tree||
    typeof report.session_id!=='string'||report.session_id===last.session_id||config.delivery_sequence!==run.policy.sequence||
    !Number.isSafeInteger(config.max_repairs)||config.max_repairs>3||spent<1||spent>config.max_repairs)return null;
  const observation=await github.samePullSource({integration_id:run.id,pr_number:run.pr_number,branch:run.published_branch,
    prior:old.prior,candidate:old.candidate,tree:old.tree,base:old.base,proof_branch:old.proof_branch,
    repair_id:old.repair_id,lane_ruleset_id:old.lane_ruleset_id,chain:old.chain});
  if(!same(observation,{repository:run.repository,pr_number:run.pr_number,branch:run.published_branch,head_sha:old.candidate,
    tree_sha:old.tree,base_sha:old.base,proof_branch:old.proof_branch,proof_head:old.candidate,proof_tree:old.tree},
    ['repository','pr_number','branch','head_sha','tree_sha','base_sha','proof_branch','proof_head','proof_tree'])||!await active())return null;
  const event={kind:'advance_observed',number:1,event_id:old.operation_id,generation_id:old.operation_id,repository:run.repository,
    integration_id:run.id,task_id:taskId,pr_number:run.pr_number,branch:run.published_branch,previous_head:old.prior,
    head:old.candidate,tree:old.tree,base_stop:old.base,attempt_id:old.attempt_id,task_version:old.task_version,
    lane_ruleset_id:old.lane_ruleset_id,policy_id:run.policy.verifier_policy_id,spent,review_id:old.review_id,
    report_digest:row.report_digest,observed_at:now};
  return await appendGenerationEvent({db,owner,namespace,repository:run.repository,integration_id:run.id,expected_version:run.version,
    expected_head:run.head_sha,previous_event_id:null,event,bootstrap:true})?event:null;
}

export async function reconcileCurrentGeneration({db,owner,namespace,run,expected_generation,reservation_id,event_id,github,now}) {
  if(namespace!=='live'||!github?.samePullSource||!Number.isSafeInteger(run?.version)||run.merge_attempt||
    !['blocked','checking','merge_ready'].includes(run.state))return null;
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  const row=await query(`SELECT record FROM delivery_generation_events WHERE owner_id=? AND namespace=? AND repository=?
    AND integration_id=? ORDER BY ordinal DESC LIMIT 1`,owner,namespace,run.repository,run.id).first();
  if(!row)return null;
  const active=JSON.parse(row.record);
  if(active.kind!=='advance_reserved'||active.generation_id!==expected_generation||active.event_id!==reservation_id||
    active.previous_head!==run.head_sha||active.repository!==run.repository||active.pr_number!==run.pr_number||
    active.task_id!==run.task?.id||active.branch!==run.published_branch||active.lane_ruleset_id!==run.same_pull_lane?.ruleset_id||
    active.policy_id!==run.policy?.verifier_policy_id)return null;
  const observation=await github.samePullSource({integration_id:run.id,pr_number:active.pr_number,branch:active.branch,
    prior:active.previous_head,candidate:active.head,tree:active.tree,base:active.base_stop,proof_branch:active.proof_branch,
    repair_id:active.attempt_id.slice(8),lane_ruleset_id:active.lane_ruleset_id,chain:active.chain});
  if(!observation)return null;
  const readback=observeGenerationAdvance({history:[active],reservation_event:reservation_id,event_id,
    observation:{repository:observation.repository,integration_id:run.id,generation_id:expected_generation,pr_number:observation.pr_number,
      branch:observation.branch,prior:active.previous_head,base:observation.base_sha,head:observation.head_sha,tree:observation.tree_sha,
      proof_branch:observation.proof_branch,proof_head:observation.proof_head,proof_tree:observation.proof_tree}});
  if(!readback)return null;
  const next={...run,version:run.version+1,head_sha:readback.head,state:'checking',delivery_generation_advance:readback,policy:{...run.policy}};
  for(const key of ['auto_ci_reruns','auto_source_repair']) {
    if(next.policy[key]?.status==='armed')next.policy[key]={...next.policy[key],status:'disarmed',reason:'source_changed'};
  }
  for(const key of ['evidence','log_diagnostics','transfer','merge_attempt'])delete next[key];
  try{
    return await query(`UPDATE integration_runs SET record=?,head_sha=?,state='checking',version=version+1,updated_at=?,event=?
      WHERE owner_id=? AND namespace=? AND id=? AND version=? AND head_sha=? AND pr_number=? AND task_id=?
      AND json_extract(record,'$.repository')=? RETURNING record`,JSON.stringify(next),next.head_sha,new Date(now).toISOString(),
      JSON.stringify({operation_id:event_id,kind:'delivery_generation_advance_observed',source:'github-readback'}),
      owner,namespace,run.id,run.version,run.head_sha,run.pr_number,run.task.id,run.repository).first()?next:null;
  }catch(error){
    if(String(error).includes('Delivery generation readback fence changed'))return null;
    throw error;
  }
}

// Read-only check. This does not reserve or request a merge. Green evidence
// for a prior generation is never a substitute for green checks on this head.
export async function assessGenerationForMerge({db,owner,namespace,run,grant,github,now}) {
  const observed=run?.delivery_generation_advance;
  if(namespace!=='live'||!observed||observed.kind!=='advance_observed'||run.stopped||run.merge_attempt||
    observed.head!==run.head_sha||observed.pr_number!==run.pr_number||observed.branch!==run.published_branch||
    observed.repository!==run.repository||observed.integration_id!==run.id||observed.policy_id!==run.policy?.verifier_policy_id||
    observed.task_id!==run.task?.id||grant?.task_id!==run.task?.id||grant.repository!==run.repository||
    grant.lane_ruleset_id!==observed.lane_ruleset_id||!(grant.expires_at>now)||!github?.preview)return null;
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  const matched=await query(`SELECT p.engine,v.report,v.snapshot FROM delivery_generation_events h
    JOIN proposals p ON p.owner_id=h.owner_id AND p.namespace=h.namespace AND p.task_id=h.task_id
    JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.repository=h.repository
      AND v.task_id=p.task_id AND v.task_version=p.version
    JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository
      AND k.task_id=v.task_id AND k.id=v.policy_id
    WHERE h.owner_id=? AND h.namespace=? AND h.repository=? AND h.integration_id=? AND h.event_id=? AND h.kind='advance_observed'
      AND h.generation_id=? AND v.id=? AND v.attempt_id=? AND v.revision=? AND v.task_version=? AND v.report_digest=?
      AND v.state='passed' AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL AND k.id=? AND k.expires_at>?
      AND json_extract(p.engine,'$.delivery_generation_id')=h.generation_id
      AND json_extract(p.engine,'$.attempts[#-1].id')=v.attempt_id
      AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=v.revision
      AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
        AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal)`,
    owner,namespace,run.repository,run.id,observed.event_id,observed.generation_id,observed.review_id,observed.attempt_id,
    observed.head,observed.task_version,observed.report_digest,observed.policy_id,now).first();
  if(!matched)return null;
  const report=JSON.parse(matched.report), snapshot=JSON.parse(matched.snapshot), attempt=JSON.parse(matched.engine).attempts.at(-1);
  if(report.outcome!=='passed'||report.tree!==observed.tree||report.session_id===attempt.session_id||
    snapshot.purpose!=='full'||snapshot.delivery_generation_id!==observed.generation_id||
    snapshot.spec_version!==grant.spec_version||snapshot.implementation_session!==attempt.session_id||
    attempt.revision!==(observed.chain?.at(-2)??observed.previous_head)||snapshot.base_revision!==attempt.revision||
    !same(snapshot.published_binding,{integration_id:run.id,pr_number:run.pr_number,head_sha:observed.previous_head,
      base_sha:observed.base_stop,lane_ruleset_id:grant.lane_ruleset_id},['integration_id','pr_number','head_sha','base_sha','lane_ruleset_id']))return null;
  const evidence=await github.preview({...run,reviewed_source:{id:run.task.id,branch:attempt.branch,
    head_sha:observed.head,parent_sha:observed.chain?.at(-2)??observed.previous_head,tree_sha:observed.tree},expected_base:observed.base_stop});
  if(evidence?.state!=='merge_ready'||evidence.policy_observed!==true||!evidence.queue_required&&!evidence.strict_base||
    evidence.check_source!=='github_authenticated_check_runs'||evidence.pr_number!==run.pr_number||
    evidence.observed_head!==observed.head||evidence.tree_sha!==observed.tree||evidence.base_sha!==observed.base_stop||
    !Array.isArray(evidence.checks)||!evidence.checks.length||evidence.checks.some(check=>check.state!=='passed')||
    !evidence.workflows?.some(work=>work.same_repository===true&&work.head_sha===observed.head&&work.status==='completed'&&work.conclusion==='success'))return null;
  const unchanged=await query(`SELECT 1 AS ok FROM integration_runs WHERE owner_id=? AND namespace=? AND id=? AND version=?
    AND head_sha=? AND json_extract(record,'$.delivery_generation_advance.event_id')=? AND COALESCE(json_extract(record,'$.stopped'),0)=0
    AND EXISTS(SELECT 1 FROM proposals p JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace
      AND v.task_id=p.task_id AND v.task_version=p.version
      JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository
        AND k.task_id=v.task_id AND k.id=v.policy_id
      WHERE p.owner_id=integration_runs.owner_id AND p.namespace=integration_runs.namespace AND p.task_id=integration_runs.task_id
        AND v.repository=? AND v.id=? AND v.report_digest=? AND v.state='passed' AND v.cancelled_at IS NULL
        AND v.diagnostic_request_id IS NULL AND k.id=? AND k.expires_at>?)`,
    owner,namespace,run.id,run.version,observed.head,observed.event_id,run.repository,observed.review_id,
    observed.report_digest,observed.policy_id,now).first();
  return unchanged?{read_only:true,generation_id:observed.generation_id,review_id:observed.review_id,
    head_sha:observed.head,tree_sha:observed.tree,base_sha:observed.base_stop,checks:evidence.checks,
    queue_required:evidence.queue_required===true}:null;
}

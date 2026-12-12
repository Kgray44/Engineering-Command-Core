import {reserveGenerationAdvance} from './delivery-generations.mjs';

export async function appendGenerationEvent({db,owner,namespace,repository,integration_id,expected_version,
  expected_head,event,previous_event_id,strict_reservation=false}) {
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
    AND ((p.ordinal IS NULL AND ? IS NULL AND ?='advance_observed' AND ?=1)
      OR (p.event_id=? AND (
        (?='generation_opened' AND p.kind='advance_observed' AND ?=p.generation_number+1 AND ?<>p.generation_id)
        OR (p.generation_number=? AND p.generation_id=? AND (
          (p.kind='generation_opened' AND ?='advance_reserved') OR
          (p.kind='advance_reserved' AND ?='advance_observed'))))))
  ON CONFLICT DO NOTHING RETURNING ordinal,event_id`;
  return await db.prepare(sql).bind(owner,namespace,repository,integration_id,repository,event.generation_id,event.number,event.event_id,
    event.kind,JSON.stringify(event),owner,namespace,integration_id,event.task_id,expected_version,expected_head,repository,
    Number(strict_reservation),event.task_version??null,repository,event.generation_id,event.attempt_id??null,event.head??null,
    repository,event.review_id??null,event.attempt_id??null,event.head??null,event.report_digest??null,event.tree??null,
    event.generation_id,event.base_stop??null,event.reserved_at??null,
    previous_event_id,event.kind,event.number,previous_event_id,event.kind,event.number,event.generation_id,
    event.number,event.generation_id,event.kind,event.kind).first();
}

// Reserves state only: no network effect is permitted until this exact CAS
// returned a new receipt. A late result uses the existing readback path, not
// an unrelated replacement reservation. No production worker consumes this
// until it can create and install the generation-scoped review snapshot.
export async function reserveCurrentGeneration({db,owner,namespace,run,history,policy,grant,now,review,expected_generation,event_id,
  github,active}) {
  const event=reserveGenerationAdvance({run,history,policy,grant,now,review,expected_generation,event_id});
  if(!event||!github?.samePullSource||!github?.repairDiffAllowed||typeof active!=='function')return null;
  const observation=await github.samePullSource({integration_id:run.id,pr_number:run.pr_number,branch:run.published_branch,
    prior:event.previous_head,candidate:event.head,tree:event.tree,base:event.base_stop,proof_branch:event.proof_branch,
    repair_id:event.attempt_id.slice(8),lane_ruleset_id:event.lane_ruleset_id});
  if(!observation||observation.repository!==event.repository||observation.pr_number!==event.pr_number||
    observation.branch!==event.branch||observation.head_sha!==event.previous_head||observation.base_sha!==event.base_stop||
    observation.proof_branch!==event.proof_branch||observation.proof_head!==event.head||observation.proof_tree!==event.tree||
    !await github.repairDiffAllowed(event.previous_head,event.head,event.paths)||!await active())return null;
  return await appendGenerationEvent({db,owner,namespace,repository:run.repository,integration_id:run.id,
    expected_version:run.version,expected_head:run.head_sha,previous_event_id:event.opening_event_id,
    strict_reservation:true,event:{...event,reserved_at:now}});
}

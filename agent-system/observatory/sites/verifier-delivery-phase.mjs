// A publication only changes the review order when it matches the current
// repository, Task version, attempt, head and the automatic delivery lane.
export const publishedCurrentCandidate = `EXISTS (
  SELECT 1 FROM integration_runs i
  WHERE i.owner_id=p.owner_id AND i.namespace=p.namespace AND i.task_id=p.task_id
    AND ((i.task_attempt_id=json_extract(p.engine,'$.attempts[#-1].id')
      AND i.head_sha=json_extract(p.engine,'$.attempts[#-1].candidate_revision')
      AND json_extract(i.record,'$.task.delivery_task_version')=p.version)
      OR (i.id=json_extract(p.engine,'$.ci_source_repair.integration_id')
        AND i.pr_number=json_extract(p.engine,'$.ci_source_repair.pr_number')
        AND i.head_sha=json_extract(p.engine,'$.ci_source_repair.revision')
        AND i.head_sha=json_extract(p.engine,'$.attempts[#-1].revision')
        AND i.task_attempt_id=json_extract(p.engine,'$.attempts[#-2].id')
        AND json_extract(p.engine,'$.attempts[#-2].state')='checkpointed'
        AND i.head_sha=json_extract(p.engine,'$.attempts[#-2].candidate_revision')
        AND json_extract(i.record,'$.evidence.base_sha')=json_extract(p.engine,'$.ci_source_repair.base_sha')))
    AND i.pr_number>0 AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
    AND json_extract(i.record,'$.repository')=json_extract(p.record,'$.repository')
    AND json_extract(i.record,'$.policy.approval')='verified_delivery_defaults'
    AND json_extract(i.record,'$.policy.sequence') IN ('completion_first','pr_first')
    AND json_type(i.record,'$.task.tree_sha')='text'
    AND json_extract(i.record,'$.task.tree_sha')=json_extract(i.record,'$.publication.tree_sha')
    AND EXISTS (SELECT 1 FROM verifier_policies k
      WHERE k.owner_id=p.owner_id AND k.namespace=p.namespace AND k.task_id=p.task_id
        AND k.repository=json_extract(p.record,'$.repository')
        AND k.id=json_extract(i.record,'$.policy.verifier_policy_id')))`;

export function exactPRFirstGrant(access,repository,now) {
  const grant=access?.automatic_delivery_verifier_grant;
  return access?.automatic_delivery_enabled===true&&access?.publish_enabled===true&&
    grant?.repository===repository&&Array.isArray(access.automatic_delivery_tasks)&&
    access.automatic_delivery_tasks.includes(grant.task_id)&&
    Number.isSafeInteger(grant.lane_ruleset_id)&&grant.lane_ruleset_id>0&&
    grant.expires_at>now&&grant.expires_at<=now+24*3600_000 ? grant : null;
}

export const reviewPurposeSQL = alias =>
  `COALESCE(json_extract(${alias}.snapshot,'$.purpose'),'full')`;

// A publication only changes the review order when it matches the current
// repository, Task version, attempt, head and the automatic delivery lane.
const exactPublication = `i.owner_id=p.owner_id AND i.namespace=p.namespace AND i.task_id=p.task_id
    AND ((i.task_attempt_id=json_extract(p.engine,'$.attempts[#-1].id')
      AND i.head_sha=json_extract(p.engine,'$.attempts[#-1].candidate_revision')
      AND json_extract(i.record,'$.task.delivery_task_version')=p.version)
      OR (json_extract(i.record,'$.same_pull_advance.status')='observed'
        AND json_extract(i.record,'$.reviewed_source.attempt_id')=json_extract(p.engine,'$.attempts[#-1].id')
        AND json_extract(i.record,'$.reviewed_source.task_version')=p.version
        AND i.head_sha=json_extract(p.engine,'$.attempts[#-1].candidate_revision')
        AND i.head_sha=json_extract(i.record,'$.same_pull_advance.candidate')
        AND json_extract(i.record,'$.same_pull_advance.tree')=json_extract(i.record,'$.reviewed_source.tree_sha'))
      OR (i.id=json_extract(p.engine,'$.ci_source_repair.integration_id')
        AND i.pr_number=json_extract(p.engine,'$.ci_source_repair.pr_number')
        AND i.head_sha=json_extract(p.engine,'$.ci_source_repair.revision')
        AND i.head_sha=json_extract(p.engine,'$.attempts[#-1].revision')
        AND i.task_attempt_id=json_extract(p.engine,'$.attempts[#-2].id')
        AND json_extract(p.engine,'$.attempts[#-2].state')='checkpointed'
        AND i.head_sha=json_extract(p.engine,'$.attempts[#-2].candidate_revision')
        AND json_extract(i.record,'$.evidence.base_sha')=json_extract(p.engine,'$.ci_source_repair.base_sha'))
      OR (json_extract(p.engine,'$.feedback_origin')='verifier'
        AND EXISTS(SELECT 1 FROM json_each(p.engine,'$.attempts') origin
          WHERE json_extract(origin.value,'$.id')=i.task_attempt_id AND json_extract(origin.value,'$.candidate_revision')=i.head_sha)
        AND json_extract(p.engine,'$.attempts[#-2].state')='checkpointed'
        AND json_extract(p.engine,'$.attempts[#-2].candidate_revision')=json_extract(p.engine,'$.attempts[#-1].revision')
        AND EXISTS(SELECT 1 FROM verifier_reviews prior
          WHERE prior.owner_id=p.owner_id AND prior.namespace=p.namespace AND prior.task_id=p.task_id
            AND prior.repository=json_extract(p.record,'$.repository')
            AND prior.revision=json_extract(p.engine,'$.attempts[#-2].candidate_revision')
            AND prior.attempt_id=json_extract(p.engine,'$.attempts[#-2].id')
            AND prior.task_version=COALESCE(json_extract(p.engine,'$.verifier_repairs[#-1].task_version'),
              json_extract(i.record,'$.task.delivery_task_version'))
            AND prior.id=json_extract(p.engine,'$.verifier_repairs[#-1].review_id')
            AND prior.report_digest=json_extract(p.engine,'$.verifier_repairs[#-1].report_digest')
            AND prior.state='repair-required' AND prior.cancelled_at IS NULL AND prior.diagnostic_request_id IS NULL
            AND json_extract(prior.snapshot,'$.purpose')='full'
            AND json_extract(prior.snapshot,'$.published_binding.integration_id')=i.id
            AND json_extract(prior.snapshot,'$.published_binding.pr_number')=i.pr_number
            AND json_extract(prior.snapshot,'$.published_binding.head_sha')=i.head_sha
            AND json_extract(prior.snapshot,'$.published_binding.base_sha')=json_extract(i.record,'$.evidence.base_sha')
            AND json_extract(prior.snapshot,'$.published_binding.lane_ruleset_id')=json_extract(i.record,'$.same_pull_lane.ruleset_id')
            AND prior.policy_id=json_extract(i.record,'$.policy.verifier_policy_id'))))
    AND i.pr_number>0 AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
    AND json_extract(i.record,'$.repository')=json_extract(p.record,'$.repository')
    AND json_extract(i.record,'$.policy.approval')='verified_delivery_defaults'
    AND json_extract(i.record,'$.policy.sequence') IN ('completion_first','pr_first')
    AND ((json_type(i.record,'$.task.tree_sha')='text'
      AND json_extract(i.record,'$.task.tree_sha')=json_extract(i.record,'$.publication.tree_sha'))
      OR (json_extract(i.record,'$.same_pull_advance.status')='observed'
        AND json_type(i.record,'$.reviewed_source.tree_sha')='text'
        AND i.head_sha=json_extract(i.record,'$.reviewed_source.head_sha')))
    AND EXISTS (SELECT 1 FROM verifier_policies k
      WHERE k.owner_id=p.owner_id AND k.namespace=p.namespace AND k.task_id=p.task_id
        AND k.repository=json_extract(p.record,'$.repository')
        AND k.id=json_extract(i.record,'$.policy.verifier_policy_id'))`;

export const publishedCurrentCandidate = `EXISTS (SELECT 1 FROM integration_runs i WHERE ${exactPublication})`;
export const publishedCandidateBinding = `(SELECT json_object(
  'integration_id',i.id,'pr_number',i.pr_number,'head_sha',i.head_sha,
  'base_sha',json_extract(i.record,'$.evidence.base_sha'),
  'lane_ruleset_id',json_extract(i.record,'$.same_pull_lane.ruleset_id'))
  FROM integration_runs i WHERE ${exactPublication} ORDER BY i.updated_at DESC,i.id LIMIT 1)`;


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

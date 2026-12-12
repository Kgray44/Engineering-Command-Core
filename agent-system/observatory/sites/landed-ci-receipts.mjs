import { repositoryName } from './application-config.mjs';
import { isRevision } from './github.mjs';
import { observedAdvanceParent } from './landed-check-lineage.mjs';

const positive = value => Number.isSafeInteger(value) && value > 0;
const states = new Set(['passed','failed','pending','blocked']);

// Historical consumers bind to the recorded attempt. The current Task recap
// also checks the latest attempt before displaying this evidence.
export function landedDeliveryIdentity(row, repository) {
  const run = JSON.parse(row.record);
  // The original integration row keeps its original attempt for history.
  // Only an observed same-PR advance may attribute native CI to a repair.
  if (run.task?.id !== row.task_id || run.task.attempt_id !== row.task_attempt_id) return null;
  const generation=run.delivery_generation_landed&&run.delivery_generation_advance;
  const source=generation?{id:generation.task_id,attempt_id:generation.attempt_id,head_sha:generation.head,
    parent_sha:generation.previous_head,tree_sha:generation.tree,review_id:generation.review_id}:run.reviewed_source??run.task;
  if(generation) {
    const landed=run.delivery_generation_landed;
    if(generation.kind!=='advance_observed'||generation.generation_id!==landed.generation_id||
      generation.repository!==repository||generation.integration_id!==row.id||generation.pr_number!==row.pr_number||
      generation.branch!==run.published_branch||generation.branch!=='aads/repair-pr/'+row.id||
      !positive(generation.lane_ruleset_id)||generation.lane_ruleset_id!==run.same_pull_lane?.ruleset_id||
      generation.policy_id!==run.policy?.verifier_policy_id||generation.task_id!==row.task_id||
      !source.review_id||!/^[a-f0-9]{64}$/u.test(generation.report_digest??'')||!isRevision(generation.base_stop)||
      generation.base_stop!==run.merge_attempt?.base_sha||landed.reservation_id!==run.merge_attempt?.id||
      !isRevision(source.parent_sha)||source.head_sha!==row.head_sha||source.attempt_id===row.task_attempt_id) return null;
  } else if (run.reviewed_source || run.same_pull_advance) {
    const advance = run.same_pull_advance;
    if (advance?.status !== 'observed' || advance.pr_number !== row.pr_number ||
        run.published_branch !== 'aads/repair-pr/'+row.id || advance.branch !== run.published_branch ||
        !positive(advance.lane_ruleset_id) || advance.lane_ruleset_id !== run.same_pull_lane?.ruleset_id ||
        advance.task_id !== row.task_id || advance.attempt_id !== source.attempt_id ||
        !source.review_id || advance.review_id !== source.review_id ||
        !source.repair_id || advance.repair_id !== source.repair_id ||
        advance.prior !== run.task.head_sha || observedAdvanceParent(advance) !== source.parent_sha ||
        !isRevision(advance.base) || advance.base !== run.merge_attempt?.base_sha ||
        advance.candidate !== source.head_sha || advance.tree !== source.tree_sha ||
        source.head_sha !== row.head_sha || source.attempt_id === row.task_attempt_id) return null;
  }
  const expectedTree = source.tree_sha, landed = run.evidence?.merged_sha;
  if (run.id !== row.id || run.repository !== repository || run.target !== 'main' ||
      source.id !== row.task_id || !source.attempt_id || source.head_sha !== row.head_sha || !isRevision(expectedTree) ||
      run.evidence?.state !== 'merged' || !isRevision(landed) ||
      run.head_sha !== row.head_sha || !isRevision(run.head_sha) ||
      run.merge_attempt?.head_sha !== run.head_sha || run.evidence.observed_head !== run.head_sha ||
      !Array.isArray(run.merge_attempt.checks) || !run.merge_attempt.checks.length ||
      run.pr_number !== row.pr_number || !positive(row.pr_number)) return null;
  return { run, attempt_id:source.attempt_id, landed, expectedTree };
}

export function landedCIReceipt(row, repository, {run, attempt_id, landed, expectedTree}) {
  const receipt = run.landed_ci;
  if (!Number.isFinite(Date.parse(row.observed_at)) || !states.has(receipt?.state)) return null;
  const terminal = receipt.state === 'passed' || receipt.state === 'failed';
  const runs = Array.isArray(receipt.runs) ? [...new Set(receipt.runs.filter(positive))].slice(0,100) : [];
  if ((receipt.head !== undefined && receipt.head !== landed) ||
      (receipt.tree !== undefined && receipt.tree !== expectedTree) ||
      (terminal && (receipt.head !== landed || receipt.tree !== expectedTree || !runs.length))) return null;
  return { state:receipt.state, integration_id:row.id, task_id:row.task_id, attempt_id,
    repository, pr_number:row.pr_number, head:landed, runs, observed_at:row.observed_at,
    ...(receipt.tree === expectedTree ? {tree:expectedTree} : {}) };
}

// Project/Task views consume the saved provider observation. They never poll
// GitHub or translate a merge, an approval, or a PR check into a landed pass.
export async function readLandedCIReceipts({ db, owner, namespace, repository, taskRows }) {
  const receipts = new Map();
  if (!repositoryName.test(repository ?? '')) return receipts;
  const candidates = new Map();
  for (const row of taskRows) {
    if (JSON.parse(row.record).repository !== repository || !row.engine) continue;
    const latest = JSON.parse(row.engine).attempts?.at(-1);
    if (latest?.id && isRevision(latest.candidate_revision)) candidates.set(row.task_id, latest);
  }
  if (!candidates.size) return receipts;
  const currentAttempts = JSON.stringify(Object.fromEntries([...candidates].map(([id, value]) => [id, value.id])));
  const { results } = await db.prepare(`SELECT r.id, r.task_id, r.task_attempt_id, r.head_sha, r.pr_number, r.record,
    (SELECT json_extract(e.event, '$.at') FROM integration_events e
      WHERE e.owner_id = r.owner_id AND e.namespace = r.namespace AND e.integration_id = r.id
        AND json_extract(e.event, '$.kind') = 'landed_ci_observed'
        AND json_extract(e.event, '$.head_sha') = r.head_sha
        AND json_extract(e.event, '$.pr_number') = r.pr_number
      ORDER BY e.version DESC LIMIT 1) AS observed_at
    FROM integration_runs r
    WHERE r.owner_id = ? AND r.namespace = ? AND r.state IN ('merged','deployed')
      AND json_extract(r.record, '$.repository') = ?
      AND EXISTS (SELECT 1 FROM json_each(?) c WHERE c.key = r.task_id AND
        (c.value = r.task_attempt_id OR
          (json_extract(r.record, '$.same_pull_advance.status') = 'observed'
           AND c.value = json_extract(r.record, '$.reviewed_source.attempt_id')) OR
          (json_type(r.record,'$.delivery_generation_landed')='object'
           AND c.value=json_extract(r.record,'$.delivery_generation_advance.attempt_id'))))
      AND json_type(r.record, '$.landed_ci') = 'object'`)
    .bind(owner, namespace, repository, currentAttempts).all();
  for (const row of results) {
    const candidate = candidates.get(row.task_id);
    const identity = landedDeliveryIdentity(row, repository);
    if (!identity || identity.attempt_id !== candidate?.id || row.head_sha !== candidate.candidate_revision) continue;
    const result = landedCIReceipt(row, repository, identity);
    if (!result) continue;
    receipts.set(row.task_id, result);
  }
  return receipts;
}

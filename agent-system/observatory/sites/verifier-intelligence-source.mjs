import { isRevision } from './github.mjs';
import { readLandedCIReceipts } from './landed-ci-receipts.mjs';
import { operationId } from './proposal-controls.mjs';
import { verifierQuery } from './verifier-queries.mjs';
import { compareVerificationRuns, completionFacts, verificationCoverage, verificationIdentity } from './verifier-intelligence-data.mjs';

const taskId = /^task_[a-f0-9-]{36}$/;
export const validReviewId = id => typeof id==='string' && operationId.test(id);
export const validTaskId = id => typeof id==='string' && taskId.test(id);
export const queryScope = scope => [scope.owner,scope.namespace,scope.repository];

export async function readVerificationRun(db, scope, id) {
  if (!validReviewId(id)) return null;
  const binding=await db.prepare('SELECT 1 AS bound FROM application_partition WHERE singleton=1 AND application_id=? AND repository=?')
    .bind(scope.applicationId,scope.repository).first();
  if (!binding) return null;
  const params = new URLSearchParams({run_id:id});
  const result = await verifierQuery({db,...scope,params,dispatch:false});
  const review = result.status===200 ? result.body.review : null;
  return verificationIdentity(scope,review) ? review : null;
}

export async function readCompletionState(db, scope, review) {
  const [proposal,directDelivery]=await Promise.all([
    db.prepare(`SELECT task_id,record,engine FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?
      AND json_extract(record,'$.repository')=?`).bind(scope.owner,scope.namespace,review.task_id,scope.repository).first(),
    db.prepare(`SELECT id,head_sha,state,pr_number,record FROM integration_runs
      WHERE owner_id=? AND namespace=? AND task_id=? AND task_attempt_id=? AND head_sha=?
        AND json_extract(record,'$.repository')=?`)
      .bind(scope.owner,scope.namespace,review.task_id,review.attempt_id,review.revision,scope.repository).first(),
  ]);
  if (!proposal) return null;

  const landed=await readLandedCIReceipts({db,...scope,taskRows:[proposal]});
  const receipt=landed.get(review.task_id);
  // The integration keeps the original attempt after a same-PR repair.
  // Its separately validated landed observation binds the row to the reviewed repair.
  const exactReceipt=receipt?.attempt_id===review.attempt_id &&
    (!receipt.tree || receipt.tree===review.tree) ? receipt : null;
  let delivery=directDelivery;
  if (!delivery && exactReceipt) delivery=await db.prepare(`SELECT id,head_sha,state,pr_number,record FROM integration_runs
    WHERE owner_id=? AND namespace=? AND task_id=? AND id=? AND head_sha=? AND pr_number=? AND state IN ('merged','deployed')
      AND json_extract(record,'$.repository')=? AND json_extract(record,'$.evidence.merged_sha')=?`)
    .bind(scope.owner,scope.namespace,review.task_id,exactReceipt.integration_id,review.revision,
      exactReceipt.pr_number,scope.repository,exactReceipt.head).first();
  const deliveries=delivery ? [{...JSON.parse(delivery.record),...delivery,task_attempt_id:review.attempt_id}] : [];
  return completionFacts(review,{task:JSON.parse(proposal.record),engine:JSON.parse(proposal.engine),
    deliveries,landedCI:exactReceipt});
}

export async function readVerifierIntelligence(db, scope, {runId, taskId:task, compareTo}) {
  if (!runId && validTaskId(task)) {
    const row = await db.prepare(`SELECT v.id FROM verifier_reviews v
      JOIN proposals p ON p.owner_id=v.owner_id AND p.namespace=v.namespace AND p.task_id=v.task_id
      WHERE v.owner_id=? AND v.namespace=? AND v.repository=? AND v.task_id=?
        AND v.report_digest IS NOT NULL AND v.diagnostic_request_id IS NULL
      ORDER BY (v.revision=json_extract(p.engine,'$.attempts[#-1].candidate_revision')) DESC,
        v.updated_at DESC,v.id LIMIT 1`).bind(...queryScope(scope),task).first();
    runId = row?.id;
  }
  const review = await readVerificationRun(db,scope,runId);
  if (!review || (task && review.task_id!==task)) return null;
  const before = compareTo ? await readVerificationRun(db,scope,compareTo) : null;
  const comparison = compareTo ? compareVerificationRuns(before,review) : null;
  const completion = await readCompletionState(db,scope,review);
  return {review, before:comparison?.compatible ? before : null, comparison, completion,
    identity:verificationIdentity(scope,review), coverage:verificationCoverage(review)};
}

export function exactVerificationSubject(source, subject) {
  return Boolean(source && source.identity.revision === subject.revision && isRevision(subject.revision) &&
    source.identity.report === subject.report &&
    (!subject.compareTo || (source.comparison?.compatible && source.before?.report_digest === subject.comparisonReport)));
}

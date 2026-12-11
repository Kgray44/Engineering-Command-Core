import { isRevision } from './github.mjs';

const session=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const attemptId=/^attempt_([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/u;

// Resolve the repair from the canonical Task and independent receipt, not
// from worker-supplied success fields. One same-session, direct continuation
// keeps the original Task and prevents an unrelated attempt taking its PR.
export async function resolveReviewedTaskRepair({query,scope,run,row,specVersion}) {
  if (!row || !run?.task || !Array.isArray(scope) || scope.length!==3 || scope[2]!==run.repository ||
      !Number.isSafeInteger(row.version) || !Number.isSafeInteger(specVersion) || specVersion<1) return null;
  try {
    const task=JSON.parse(row.record), engine=JSON.parse(row.engine);
    const prior=engine.attempts?.at(-2), latest=engine.attempts?.at(-1);
    const repair=attemptId.exec(latest?.id??'')?.[1];
    if (!repair || !isRevision(run.head_sha) || task.id!==run.task.id || task.repository!==run.repository ||
        task.owner_acceptance!=='not_reviewed'||engine.state!=='verifying'||engine.pending_spec||
        prior?.id!==run.task.attempt_id||prior.state!=='checkpointed'||prior.candidate_revision!==run.head_sha||
        latest.state!=='verifying'||latest.executor!=='codex'||latest.revision!==run.head_sha||
        !isRevision(latest.candidate_revision)||latest.candidate_revision===run.head_sha||
        (latest.spec_version??engine.spec_version??1)!==specVersion||(prior.spec_version??engine.spec_version??1)!==specVersion||
        !session.test(latest.session_id??'')||latest.session_id!==prior.session_id||
        latest.branch!=='codex/aads-task-'+task.id.slice(5)) return null;
    const receipt=await query(`SELECT id,report,snapshot FROM verifier_reviews
      WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND task_version=?
      AND attempt_id=? AND revision=? AND state='passed' AND diagnostic_request_id IS NULL AND cancelled_at IS NULL
      AND COALESCE(json_extract(snapshot,'$.purpose'),'full')='full'
      ORDER BY updated_at DESC LIMIT 1`,...scope,task.id,row.version,latest.id,latest.candidate_revision).first();
    if (!receipt || !session.test(receipt.id??''))return null;
    const report=JSON.parse(receipt.report), snapshot=JSON.parse(receipt.snapshot);
    if(report.outcome!=='passed'||!isRevision(report.tree)||!session.test(report.session_id??'')||
        report.session_id===latest.session_id||snapshot.implementation_session!==latest.session_id||
        snapshot.spec_version!==specVersion||snapshot.base_revision!==run.head_sha||snapshot.revision!==latest.candidate_revision)return null;
    return {id:repair,review_id:receipt.id,status:'independently_verified',head_sha:run.head_sha,
      candidate_sha:latest.candidate_revision,tree_sha:report.tree,proof_branch:'aads/integration/'+repair,
      task_id:task.id,task_version:row.version,attempt_id:latest.id,retained_branch:latest.branch};
  } catch { return null; }
}

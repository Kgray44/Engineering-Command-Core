import { isRevision } from './github.mjs';
import { readLandedCIReceipts } from './landed-ci-receipts.mjs';

const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const patterns={ task_id:new RegExp('^task_'+uuid+'$'), attempt_id:new RegExp('^attempt_'+uuid+'$'),
  review_id:new RegExp('^'+uuid+'$') };
const held=reason=>({state:'held',reason});

// Read-only planning evidence. The local custodian must independently
// verify ownership, locks, Git state and retention before any removal.
export async function verifierCleanupEligibility({db,owner,namespace,repository,body}) {
  if (!Object.entries(patterns).every(([name, pattern])=>(name==='review_id'&&body?.[name]===undefined)||(typeof body?.[name]==='string' && pattern.test(body[name]))) ||
      !isRevision(body.revision) || !isRevision(body.tree)) return held('invalid_checkout_identity');
  const {task_id,attempt_id,revision,tree,review_id}=body;
  const row=await db.prepare(`SELECT task_id,version,record,engine FROM proposals
    WHERE owner_id=? AND namespace=? AND task_id=? AND json_extract(record,'$.repository')=?`)
    .bind(owner,namespace,task_id,repository).first();
  if(!row) return held('task_not_found');
  const lifecycle=JSON.parse(row.engine??'null');
  if(lifecycle?.state!=='completed') return held('task_not_completed');
  const candidate=lifecycle.attempts?.at(-1);
  if(candidate?.id!==attempt_id || candidate?.candidate_revision!==revision) return held('candidate_changed');
  const values=[owner,namespace,repository,task_id,attempt_id,revision];
  const reviewScope='owner_id=? AND namespace=? AND repository=? AND task_id=? AND attempt_id=? AND revision=?';
  if(await db.prepare(`SELECT 1 FROM verifier_reviews WHERE ${reviewScope}
    AND state IN ('queued','active') LIMIT 1`).bind(...values).first()) return held('review_in_use');
  const review=await db.prepare(`SELECT id,report,report_digest FROM verifier_reviews WHERE ${reviewScope}
    AND (? IS NULL OR id=?) AND state='passed' AND completed_at IS NOT NULL
    AND diagnostic_request_id IS NULL AND COALESCE(json_extract(snapshot,'$.purpose'),'full')='full'
    AND json_extract(report,'$.outcome')='passed'
    AND json_extract(report,'$.tree')=? ORDER BY updated_at DESC,id LIMIT 1`).bind(...values,review_id??null,review_id??null,tree).first();
  if(!/^[a-f0-9]{64}$/.test(review?.report_digest??'') || JSON.parse(review.report??'null')?.outcome!=='passed' || JSON.parse(review.report).tree!==tree)
    return held('independent_report_missing');
  const receipt=(await readLandedCIReceipts({db,owner,namespace,repository,taskRows:[row]})).get(task_id);
  if(receipt?.state!=='passed' || receipt.tree!==tree) return held('landed_ci_not_passed');
  // Guard an intervening Task mutation; an assessment does not confer a lock.
  const current=await db.prepare(`SELECT version,engine FROM proposals
    WHERE owner_id=? AND namespace=? AND task_id=?`).bind(owner,namespace,task_id).first();
  if(current?.version!==row.version || current.engine!==row.engine) return held('candidate_changed');
  return {state:'eligible',proof:{repository,task_id,attempt_id,revision,tree,review_id:review.id,report_digest:review.report_digest,
    landed_sha:receipt.head,pr_number:receipt.pr_number,ci_runs:receipt.runs,observed_at:receipt.observed_at}};
}

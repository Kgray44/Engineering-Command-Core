import { isRevision } from './github.mjs';
import { repairablePath } from './source-repair.mjs';

const session=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const attemptId=/^attempt_([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/u;

// Resolve the repair from the canonical Task and independent receipt, not
// from worker-supplied success fields. One same-session, direct continuation
// keeps the original Task and prevents an unrelated attempt taking its PR.
export async function resolveReviewedTaskRepair({query,scope,run,row,specVersion,requiredBinding}) {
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
    const receipt=await query(`SELECT id,report,snapshot,policy_id FROM verifier_reviews
      WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND task_version=?
      AND attempt_id=? AND revision=? AND state='passed' AND diagnostic_request_id IS NULL AND cancelled_at IS NULL
      AND COALESCE(json_extract(snapshot,'$.purpose'),'full')='full'
      ORDER BY updated_at DESC LIMIT 1`,...scope,task.id,row.version,latest.id,latest.candidate_revision).first();
    if (!receipt || !session.test(receipt.id??''))return null;
    const report=JSON.parse(receipt.report), snapshot=JSON.parse(receipt.snapshot);
    if(report.outcome!=='passed'||!isRevision(report.tree)||!session.test(report.session_id??'')||
        report.session_id===latest.session_id||snapshot.implementation_session!==latest.session_id||
        snapshot.spec_version!==specVersion||snapshot.base_revision!==run.head_sha||snapshot.revision!==latest.candidate_revision||
        (run.policy?.verifier_policy_id&&receipt.policy_id!==run.policy.verifier_policy_id)||
        (requiredBinding&&!sameBinding(snapshot.published_binding,requiredBinding)))return null;
    return {id:repair,review_id:receipt.id,status:'independently_verified',head_sha:run.head_sha,
      candidate_sha:latest.candidate_revision,tree_sha:report.tree,proof_branch:'aads/integration/'+repair,
      task_id:task.id,task_version:row.version,attempt_id:latest.id,retained_branch:latest.branch};
  } catch { return null; }
}

export const allowedVerifierContinuationPaths = paths => Array.isArray(paths)&&paths.length>0&&paths.length<=12&&
  new Set(paths).size===paths.length&&paths.every(repairablePath);

// The post-publication repair is authorised by a distinct full Verifier
// finding, not by synthetic CI evidence. Git transport still insists on a
// direct parent and exact, scope-checked immutable candidate objects.
export async function resolvePublishedVerifierRepair({query,scope,run,row,grant,now,base=run?.evidence?.base_sha}) {
  const policyId=run?.policy?.verifier_policy_id;
  const paths=grant?.verifier_continuation_paths;
  if(!policyId||!['pr_first','completion_first'].includes(run.policy.sequence)||
     !allowedVerifierContinuationPaths(paths)||!isRevision(base)||!positivePR(run.pr_number)||
     grant.task_id!==run.task?.id||grant.repository!==run.repository||
     grant.lane_ruleset_id!==run.same_pull_lane?.ruleset_id||grant.expires_at<=now) return null;
  try{
    const engine=JSON.parse(row?.engine??'null');
    const prior=engine?.attempts?.at(-2), latest=engine?.attempts?.at(-1);
    const rejected=engine?.verifier_repairs?.at(-1);
    if(engine?.feedback_origin!=='verifier'||!session.test(rejected?.review_id??'')||
       !/^[a-f0-9]{64}$/u.test(rejected.report_digest??'')||rejected.revision!==run.head_sha||
       !prior||!latest||latest.revision!==run.head_sha||prior.id!==run.task.attempt_id) return null;
    const receipt=await query(`SELECT v.report,v.snapshot FROM verifier_reviews v JOIN verifier_policies k
      ON v.owner_id=k.owner_id AND v.namespace=k.namespace AND v.repository=k.repository AND v.task_id=k.task_id AND v.policy_id=k.id
      WHERE v.owner_id=? AND v.namespace=? AND v.repository=? AND v.task_id=? AND v.task_version=?
      AND v.attempt_id=? AND v.revision=? AND v.id=? AND v.policy_id=? AND v.state='repair-required'
      AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL AND v.report_digest=?
      AND k.expires_at>? AND json_extract(k.configuration,'$.delivery_sequence')=?
      AND json_extract(k.configuration,'$.max_repairs')>=?`,...scope,run.task.id,run.task.delivery_task_version,
      prior.id,run.head_sha,rejected.review_id,policyId,rejected.report_digest,now,run.policy.sequence,engine.verifier_repairs.length).first();
    if(!receipt)return null;
    const snapshot=JSON.parse(receipt.snapshot), report=JSON.parse(receipt.report), binding=snapshot.published_binding;
    if(snapshot.purpose!=='full'||snapshot.spec_version!==grant.spec_version||snapshot.revision!==run.head_sha||
       snapshot.implementation_session!==prior.session_id||!session.test(report.session_id??'')||report.session_id===prior.session_id||
       report.outcome!=='repair-required'||!report.criteria?.some(x=>x.status==='failed'&&x.repair)||
       report.criteria?.some(x=>x.status==='blocked')||
       binding?.integration_id!==run.id||binding.pr_number!==run.pr_number||
       binding.head_sha!==run.head_sha||binding.base_sha!==base||binding.lane_ruleset_id!==grant.lane_ruleset_id)return null;
    const proof=await resolveReviewedTaskRepair({query,scope,run,row,specVersion:grant.spec_version,requiredBinding:binding});
    return proof?{...proof,paths:[...paths],authority:{kind:'verifier_continuation',
      rejected_review_id:rejected.review_id,report_digest:rejected.report_digest,policy_id:policyId,paths:[...paths]}}:null;
  }catch{return null;}
}

const positivePR = value => Number.isSafeInteger(value)&&value>0;
const bindingFields = ['integration_id','pr_number','head_sha','base_sha','lane_ruleset_id'];
const sameBinding = (one,two) => !!one&&!!two&&bindingFields.every(key=>one[key]===two[key]);

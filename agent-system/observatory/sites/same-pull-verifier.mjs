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
// bounded exact first-parent chain and scope-checked immutable candidate objects.
export async function resolvePublishedVerifierRepair({query,scope,run,row,grant,now,base=run?.evidence?.base_sha}) {
  const policyId=run?.policy?.verifier_policy_id;
  const grantedPaths=grant?.verifier_continuation_paths;
  let paths=grantedPaths;
  if(!policyId||!['pr_first','completion_first'].includes(run.policy.sequence)||
     !allowedVerifierContinuationPaths(paths)||!isRevision(base)||!positivePR(run.pr_number)||
     grant.task_id!==run.task?.id||grant.repository!==run.repository||scope?.[2]!==run.repository||
     grant.lane_ruleset_id!==run.same_pull_lane?.ruleset_id||grant.expires_at<=now) return null;
  try{
    const task=JSON.parse(row?.record??'null'), engine=JSON.parse(row?.engine??'null');
    if(task?.id!==run.task.id||task.repository!==run.repository||task.owner_acceptance!=='not_reviewed'||
       engine?.feedback_origin!=='verifier'||engine.state!=='verifying'||engine.pending_spec)return null;
    const start=engine.attempts.findIndex(a=>a.id===run.task.attempt_id&&a.candidate_revision===run.head_sha);
    if(start<0)return null;
    const attempts=engine.attempts.slice(start), latest=attempts.at(-1), hops=attempts.length-1;
    const version=Number(row.version), receipts=engine.verifier_repairs;
    const native=engine.ci_source_repair;
    const offset=native?1:0;
    if(native) {
      const normalized=boundNativeContinuation(native,run,base);
      if(!normalized||hops<2)return null;
      paths=grantedPaths.filter(path=>native.paths.includes(path));
      if(!paths.length)return null;
    }
    const policy=await query(`SELECT configuration FROM verifier_policies WHERE owner_id=? AND namespace=? AND repository=?
      AND task_id=? AND id=? AND expires_at>?`,...scope,task.id,policyId,now).first();
    const config=policy?JSON.parse(policy.configuration):null;
    if(!config||config.delivery_sequence!==run.policy.sequence||!Number.isSafeInteger(config.max_repairs)||config.max_repairs>3||
       !Array.isArray(receipts)||hops<1||hops>3||hops-offset>receipts.length||receipts.length+offset>config.max_repairs||
       !Number.isSafeInteger(version)||!session.test(latest.session_id??'')||
       latest.state!=='verifying'||latest.executor!=='codex'||latest.branch!=='codex/aads-task-'+task.id.slice(5)||
       new Set(attempts.map(a=>a.id)).size!==attempts.length||
       new Set(attempts.map(a=>a.candidate_revision)).size!==attempts.length||
       attempts.some((a,i)=>!attemptId.test(a.id)||!isRevision(a.candidate_revision)||
         (a.spec_version??engine.spec_version??1)!==grant.spec_version||a.session_id!==latest.session_id||a.branch!==latest.branch||
         (i<hops&&(a.state!=='checkpointed'||attempts[i+1].revision!==a.candidate_revision))))return null;
    const lineage=receipts.slice(-(hops-offset)), binding={integration_id:run.id,pr_number:run.pr_number,
      head_sha:run.head_sha,base_sha:base,lane_ruleset_id:grant.lane_ruleset_id};
    let previousVersion=run.task.delivery_task_version-1;
    const seen=new Set();
    for(const [i,rejected] of lineage.entries()) {
      const predecessor=attempts[i+offset], expectedVersion=rejected.task_version??(i===0&&!native?run.task.delivery_task_version:null);
      if(!session.test(rejected.review_id??'')||seen.has(rejected.review_id)||
         !/^[a-f0-9]{64}$/u.test(rejected.report_digest??'')||rejected.revision!==predecessor.candidate_revision||
         !Number.isSafeInteger(expectedVersion)||expectedVersion<=previousVersion||expectedVersion>=version||
         (i===0&&(native?expectedVersion<=run.task.delivery_task_version:expectedVersion!==run.task.delivery_task_version)))return null;
      seen.add(rejected.review_id); previousVersion=expectedVersion;
      const receipt=await query(`SELECT report,snapshot FROM verifier_reviews
        WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND task_version=?
        AND attempt_id=? AND revision=? AND id=? AND policy_id=? AND state='repair-required'
        AND cancelled_at IS NULL AND diagnostic_request_id IS NULL AND report_digest=?`,...scope,task.id,
        expectedVersion,predecessor.id,rejected.revision,rejected.review_id,policyId,rejected.report_digest).first();
      if(!receipt)return null;
      const snapshot=JSON.parse(receipt.snapshot), report=JSON.parse(receipt.report);
      if(snapshot.purpose!=='full'||snapshot.spec_version!==grant.spec_version||snapshot.revision!==rejected.revision||
         snapshot.base_revision!==predecessor.revision||snapshot.implementation_session!==predecessor.session_id||
         !session.test(report.session_id??'')||report.session_id===predecessor.session_id||
         report.outcome!=='repair-required'||!report.criteria?.some(x=>x.status==='failed'&&x.repair)||
         report.criteria?.some(x=>x.status==='blocked')||!sameBinding(snapshot.published_binding,binding)||
         (native&&!matchesNativeSnapshot(snapshot.ci_source_repair,native,run.task.attempt_id)))return null;
    }
    const final=await query(`SELECT id,report,snapshot FROM verifier_reviews
      WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND task_version=?
      AND attempt_id=? AND revision=? AND policy_id=? AND state='passed' AND cancelled_at IS NULL
      AND diagnostic_request_id IS NULL AND json_extract(snapshot,'$.purpose')='full'
      ORDER BY updated_at DESC LIMIT 1`,...scope,task.id,version,latest.id,latest.candidate_revision,policyId).first();
    if(!final||!session.test(final.id??''))return null;
    const report=JSON.parse(final.report), snapshot=JSON.parse(final.snapshot);
    if(report.outcome!=='passed'||!isRevision(report.tree)||!session.test(report.session_id??'')||
       report.session_id===latest.session_id||snapshot.implementation_session!==latest.session_id||
       snapshot.spec_version!==grant.spec_version||snapshot.revision!==latest.candidate_revision||
       snapshot.base_revision!==latest.revision||!sameBinding(snapshot.published_binding,binding)||
       (native&&!matchesNativeSnapshot(snapshot.ci_source_repair,native,run.task.attempt_id)))return null;
    const chain=attempts.slice(1).map(a=>a.candidate_revision), id=attemptId.exec(latest.id)[1];
    return {id,review_id:final.id,status:'independently_verified',head_sha:run.head_sha,candidate_sha:latest.candidate_revision,
      tree_sha:report.tree,proof_branch:'aads/integration/'+id,task_id:task.id,task_version:version,attempt_id:latest.id,
      retained_branch:latest.branch,paths:[...paths],...(hops>1?{chain}:{}),
      authority:{kind:'verifier_continuation',rejected_review_id:lineage[0].review_id,report_digest:lineage[0].report_digest,
        policy_id:policyId,paths:[...paths],...(native?{native_ci:native}:{}),lineage:lineage.map(r=>[r.review_id,r.report_digest,r.revision])}};
  }catch{return null;}
}

export function boundNativeContinuation(receipt,run,base) {
  const {published_source:source,jobs,paths}=receipt??{};
  if(!source||!attemptId.test(source.attempt_id??'')||!positivePR(source.task_version)||
     !positivePR(source.lane_ruleset_id)||!session.test(source.policy_id??'')||source.attempt_id!==run.task?.attempt_id||source.task_version!==run.task?.delivery_task_version||
     source.lane_ruleset_id!==run.same_pull_lane?.ruleset_id||source.policy_id!==run.policy?.verifier_policy_id||
     receipt.integration_id!==run.id||receipt.pr_number!==run.pr_number||receipt.base_sha!==base||
     receipt.revision!==run.head_sha||!allowedVerifierContinuationPaths(paths)||!Array.isArray(jobs)||jobs.length<1||
     jobs.length>5||jobs.some(job=>!job||!['run_id','workflow_id','run_attempt','job_id'].every(key=>positivePR(job[key])))||
     new Set(jobs.map(job=>[job.run_id,job.workflow_id,job.run_attempt,job.job_id].join('/'))).size!==jobs.length)return null;
  return receipt;
}
export function matchesNativeSnapshot(record,receipt,attempt) {
  return record?.source_attempt_id===attempt&&['integration_id','pr_number','revision','base_sha'].every(key=>record[key]===receipt[key])&&
    JSON.stringify(record.paths)===JSON.stringify(receipt.paths)&&JSON.stringify(record.jobs)===JSON.stringify(receipt.jobs);
}

const positivePR = value => Number.isSafeInteger(value)&&value>0;
const bindingFields = ['integration_id','pr_number','head_sha','base_sha','lane_ruleset_id'];
const sameBinding = (one,two) => !!one&&!!two&&bindingFields.every(key=>one[key]===two[key]);

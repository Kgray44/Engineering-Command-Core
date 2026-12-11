const revision = /^[a-f0-9]{40}$/u;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const isSha = value => typeof value === 'string' && revision.test(value);
const settledMerge = new Set(['failed','rejected','unavailable']);

// Inputs must be resolved server-side: canonical run/Verifier/store, an owner
// grant, and fresh authenticated GitHub observation. The caller must persist
// the returned run using its existing expected-version CAS before any write.
function sameTaskBinding(run, binding) {
  const task=run.task;
  return !!task && task.id===binding.task_id && uuid.test(task.id.slice(5)) &&
    binding.attempt_id==='attempt_'+binding.repair_id && binding.attempt_id!==task.attempt_id &&
    Number.isSafeInteger(task.delivery_task_version) && Number.isSafeInteger(binding.task_version) &&
    binding.task_version>task.delivery_task_version && binding.retained_branch==='codex/aads-task-'+task.id.slice(5);
}
export function reserveSamePullAdvance({run,source,grant,observation,now,operation_id}) {
  const verifier=source?.authority?.kind==='verifier_continuation';
  if (!run || !source || !grant || !observation || run.same_pull_advance || run.stopped ||
      (verifier ? !['checking','merge_ready','blocked'].includes(run.state)||
        !['pr_first','completion_first'].includes(run.policy?.sequence)||
        source.authority.policy_id!==run.policy.verifier_policy_id||
        !uuid.test(source.authority.rejected_review_id??'')||
        !/^[a-f0-9]{64}$/u.test(source.authority.report_digest??'') :
        run.state!=='blocked'||run.evidence?.reason!=='ci_failure') ||
      (run.merge_attempt && !settledMerge.has(run.merge_attempt.status)) ||
      !Number.isFinite(now) || !Number.isFinite(grant.expires_at) || now>=grant.expires_at ||
      typeof operation_id!=='string' || !operation_id ||
      !uuid.test(run.id) || !uuid.test(source.id) || !source.review_id ||
      !sameTaskBinding(run,{...source,repair_id:source.id}) ||
      !Number.isSafeInteger(run.pr_number) || run.pr_number<1 ||
      run.published_branch!=='aads/repair-pr/'+run.id ||
      !Number.isSafeInteger(grant.lane_ruleset_id)||grant.lane_ruleset_id<1||
      grant.repository!==run.repository || grant.integration_id!==run.id || grant.pr_number!==run.pr_number ||
      !isSha(run.head_sha) || grant.head_sha!==run.head_sha || run.evidence.observed_head!==run.head_sha ||
      !isSha(grant.base_sha) || grant.base_sha!==run.evidence.base_sha ||
      source.status!=='independently_verified' || source.head_sha!==run.head_sha ||
      !isSha(source.candidate_sha) || source.candidate_sha===run.head_sha || !isSha(source.tree_sha) ||
      source.proof_branch!=='aads/integration/'+source.id ||
      (source.chain!==undefined&&(!verifier||!Array.isArray(source.chain)||source.chain.length<2||source.chain.length>3||
        !source.chain.every(isSha)||new Set([source.head_sha,...source.chain]).size!==source.chain.length+1||
        source.chain.at(-1)!==source.candidate_sha)) ||
      observation.repository!==run.repository || observation.pr_number!==run.pr_number ||
      observation.branch!==run.published_branch || observation.head_sha!==run.head_sha ||
      observation.base_sha!==grant.base_sha || observation.proof_branch!==source.proof_branch ||
      observation.proof_head!==source.candidate_sha || observation.proof_tree!==source.tree_sha) return null;
  return {...run,same_pull_advance:{status:'reserved',operation_id, prior:run.head_sha, base:grant.base_sha,
    candidate:source.candidate_sha, tree:source.tree_sha, repair_id:source.id, review_id:source.review_id,
    task_id:source.task_id,task_version:source.task_version,attempt_id:source.attempt_id,
    retained_branch:source.retained_branch,proof_branch:source.proof_branch, lane_ruleset_id:grant.lane_ruleset_id, pr_number:run.pr_number,
    branch:run.published_branch,...(verifier?{authority:{...source.authority}}:{}),
    ...(verifier&&source.chain?{chain:[...source.chain]}:{})}};
}

// Readback can settle an already issued write, but never authorizes another.
export function settleSamePullAdvance({run,operation_id,observation}) {
  const lease=run?.same_pull_advance;
  if (lease?.status!=='reserved'||lease.operation_id!==operation_id||!observation||!sameTaskBinding(run,lease)||
      run.pr_number!==lease.pr_number||run.head_sha!==lease.prior||run.published_branch!==lease.branch||
      observation.repository!==run.repository||observation.pr_number!==lease.pr_number||
      observation.branch!==lease.branch||observation.base_sha!==lease.base||
      observation.head_sha!==lease.candidate||observation.tree_sha!==lease.tree||
      observation.proof_branch!==lease.proof_branch||observation.proof_head!==lease.candidate||
      observation.proof_tree!==lease.tree) return null;
  const next={...run,head_sha:lease.candidate,original_head_sha:run.original_head_sha??lease.prior,
    state:'checking',same_pull_advance:{...lease,status:'observed'},
    reviewed_source:{id:lease.task_id,attempt_id:lease.attempt_id,task_version:lease.task_version,
      review_id:lease.review_id,repair_id:lease.repair_id,head_sha:lease.candidate,
      parent_sha:lease.chain?.at(-2)??lease.prior,branch:lease.retained_branch,tree_sha:lease.tree},policy:{...run.policy}};
  for(const key of ['auto_ci_reruns','auto_source_repair']) {
    if(next.policy[key]?.status==='armed')next.policy[key]={...next.policy[key],status:'disarmed',reason:'source_changed'};
  }
  for(const key of ['evidence','merge_attempt','log_diagnostics','transfer','publication'])delete next[key];
  return next;
}

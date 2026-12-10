const revision = /^[a-f0-9]{40}$/u;
const positive = Number.isSafeInteger;
const usable = value => positive(value) && value > 0;
const runKey = row => [row.run_id, row.workflow_id, row.attempt].join(':');
const hasRunIdentity = row => row && [row.run_id,row.workflow_id,row.attempt].every(usable);

// Only use observations from the authenticated repository reader. A red
// optional workflow cannot justify a repair, and an old attempt cannot supply
// diagnostics for a newer required workflow failure.
export function requiredRepairJobs(scope, evidence) {
  if (!scope || !evidence || !usable(scope.pr_number) ||
      typeof scope.head_sha !== 'string' || !revision.test(scope.head_sha) ||
      typeof scope.base_sha !== 'string' || !revision.test(scope.base_sha) ||
      evidence.reason !== 'ci_failure' || evidence.policy_observed !== true ||
      evidence.check_source !== 'github_authenticated_check_runs' ||
      evidence.pr_number !== scope.pr_number || evidence.observed_head !== scope.head_sha ||
      evidence.base_sha !== scope.base_sha || !Array.isArray(evidence.workflows) || !Array.isArray(evidence.jobs)) return [];
  const runs = new Set(evidence.workflows.filter(run => hasRunIdentity(run) && run.head_sha === scope.head_sha &&
    run.same_repository === true && run.status === 'completed' && run.conclusion === 'failure').map(runKey));
  const jobs = evidence.jobs.filter(job => hasRunIdentity(job) && usable(job.job_id) &&
    job.head_sha === scope.head_sha && job.infrastructure !== true && job.conclusion === 'failure' && runs.has(runKey(job)));
  const required = new Set(jobs.filter(job => job.required_check === true).map(runKey));
  return jobs.filter(job => required.has(runKey(job)) && Array.isArray(job.failed_steps) && job.failed_steps.length);
}

import { isRevision } from './github.mjs';
import { operationId } from './proposal-controls.mjs';
import { repairablePath } from './source-repair.mjs';

const sessionId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function currentVerifierCandidate(task, engine, repository) {
  const attempt = engine?.attempts?.at(-1);
  const criteria = task?.acceptance?.criteria;
  let blocker = null;
  if (task?.repository !== repository || engine?.state !== 'verifying' || attempt?.state !== 'verifying' ||
      !isRevision(attempt?.candidate_revision) || !isRevision(attempt?.revision) ||
      attempt.revision === attempt.candidate_revision || !sessionId.test(attempt.session_id ?? '') || engine.pending_spec) {
    blocker = 'Current candidate with known implementation session required';
  } else if (!Array.isArray(criteria) || !criteria.length || criteria.length > 40 ||
      new Set(criteria.map(c => c?.id)).size !== criteria.length ||
      criteria.some(c => typeof c?.id !== 'string' || !c.id.trim() || c.id.length > 100)) {
    blocker = 'Task has no stable acceptance criteria';
  }
  return { attempt, criteria, blocker };
}
const positive = value => Number.isSafeInteger(value) && value > 0;

export function verifierRepairEvidence(task, engine, attempt) {
  const baseline = isRevision(task.revision) ? {task_base_revision:task.revision} : {};
  const receipt = engine.ci_source_repair;
  if (!receipt || !operationId.test(receipt.integration_id ?? '') || !positive(receipt.pr_number) ||
      !isRevision(receipt.base_sha) || !isRevision(receipt.revision) ||
      !Array.isArray(receipt.paths) || !receipt.paths.length || receipt.paths.length > 12 ||
      !receipt.paths.every(repairablePath) || !Array.isArray(receipt.jobs) || !receipt.jobs.length || receipt.jobs.length > 5 ||
      !receipt.jobs.every(j => j && [j.run_id,j.workflow_id,j.run_attempt,j.job_id].every(positive))) return baseline;

  // Only a current continuation of the recorded failed candidate may use this evidence.
  const history=engine.attempts.slice(0,-1);
  const matches=history.filter(item=>item.candidate_revision===receipt.revision);
  if (matches.length!==1) return baseline;
  const original=matches[0];
  const chain=engine.attempts.slice(history.indexOf(original));
  const spec=item=>item.spec_version??engine.spec_version??1;
  if (!attempt.branch || chain.some((item,index)=>item.branch!==attempt.branch ||
      spec(item)!==spec(attempt) || (index<chain.length-1 &&
        (item.state!=='checkpointed' || item.candidate_revision!==chain[index+1].revision)))) return baseline;
  const {integration_id,pr_number,base_sha,revision,paths}=receipt;
  return {...baseline,ci_source_repair:{integration_id,pr_number,base_sha,revision,paths,source_attempt_id:original.id,
    jobs:receipt.jobs.map(({run_id,workflow_id,run_attempt,job_id})=>({run_id,workflow_id,run_attempt,job_id}))}};
}

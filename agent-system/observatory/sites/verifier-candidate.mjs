import { isRevision } from './github.mjs';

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
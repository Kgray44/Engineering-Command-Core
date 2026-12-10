export const list = value => Array.isArray(value) ? value : [];
export const timestamp = value => {
  const result = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(result) && Math.abs(result) <= 8.64e15 ? result : null;
};
export const stateKey = value => typeof value === 'string' ? value.replaceAll('_', '-') : '';
export const activeRun = run => ['active', 'running', 'verifying'].includes(stateKey(run?.state));

export function elapsedBetween(start, end) {
  const from = timestamp(start), to = timestamp(end);
  return from !== null && to !== null && to >= from ? to - from : null;
}

export function runElapsed(run, now) {
  return elapsedBetween(run.started_at, activeRun(run) ? now : run.completed_at);
}

export function mergeRunEvents(previous, received) {
  const events = new Map(previous.map(event => [event.sequence, event]));
  for (const event of list(received)) {
    if (Number.isSafeInteger(event?.sequence) && event.sequence > 0 && !events.has(event.sequence)) {
      events.set(event.sequence, event);
    }
  }
  return [...events.values()].sort((a, b) => a.sequence - b.sequence);
}

export function deriveRunEvidence(run, events) {
  const progress = new Map();
  const testCommands = new Map();
  for (const {kind, recorded_at, payload = {}} of events) {
    const objective = payload.criterion_id ?? payload.objective_id;
    if (kind === 'objective_started' && objective) {
      progress.set(objective, {status:'running', started_at:recorded_at});
    } else if (kind === 'objective_completed' && objective) {
      progress.set(objective, {...progress.get(objective), status:payload.status, completed_at:recorded_at});
    }
    if (kind === 'command_started' && payload.command_id && payload.suite) {
      testCommands.set(payload.command_id, {...payload, id:payload.command_id, started_at:recorded_at});
    } else if (kind === 'command_completed' && payload.command_id) {
      const started = testCommands.get(payload.command_id);
      if (started || payload.suite) {
        testCommands.set(payload.command_id, {...started, ...payload, id:payload.command_id, completed_at:recorded_at,
          duration_ms:payload.duration_ms ?? elapsedBetween(started?.started_at, recorded_at)});
      }
    }
  }
  const criteria = list(run.criteria).map(criterion => {
    const id = criterion.criterion_id ?? criterion.id;
    const observed = progress.get(id);
    const state = stateKey(criterion.status ?? criterion.outcome);
    const status = state && state !== 'pending' && (state !== 'running' || activeRun(run)) ? state :
      observed?.status && (observed.status !== 'running' || activeRun(run)) ? observed.status :
      stateKey(run.state) === 'queued' || activeRun(run) ? 'pending' : 'unverified';
    return {...observed, ...criterion, id, status};
  });
  const findings = Array.isArray(run.findings) ? run.findings : criteria.flatMap(criterion => {
    if (!['failed', 'blocked'].includes(criterion.status) || !criterion.finding) return [];
    return [{
      objective_id:criterion.id, status:criterion.status, summary:criterion.finding,
      repair:criterion.repair, severity:criterion.severity, category:criterion.category,
      blocking:criterion.blocking, evidence:criterion.evidence,
    }];
  });
  return {
    criteria,
    findings,
    tests:list(run.tests).length ? run.tests : [...testCommands.values()],
    evidence:criteria.flatMap(criterion => list(criterion.evidence).map(item => ({
      ...item, objective_id:criterion.id,
    }))),
  };
}

import { redactVerifierText } from './verifier-telemetry.mjs';
export { verifierHeartbeatFreshMs as workerFreshMs } from './verifier-telemetry.mjs';

const decode = (value) => value ? JSON.parse(value) : null;
const list = value => Array.isArray(value) ? value : [];
const verifiedStatuses = new Set(['passed', 'failed', 'blocked', 'skipped', 'not-applicable', 'unverified', 'inconclusive']);
export const elapsed = (from, to) => Number.isSafeInteger(from) && Number.isSafeInteger(to) && to >= from ? to - from : null;
export function projectVerifierReview(row, events = [], detail = false) {
  const snapshot = decode(row.snapshot);
  const report = decode(row.report);
  const counts = {declared:list(snapshot.criteria).length,completed:0,passed:0,failed:0,blocked:0,pending:0,running:0};
  const results = new Map(list(report?.criteria).map(item => [item.id,item]));
  const progress = new Map();
  const tests = new Map();
  const evidence = [];
  for (const event of events) {
    const data = event.payload;
    if (data?.criterion_id && event.category === 'objective') {
      const item = progress.get(data.criterion_id) ?? {};
      if (event.kind === 'objective_started') Object.assign(item,{status:'running',started_at:event.recorded_at});
      if (event.kind === 'objective_completed' && verifiedStatuses.has(data.status)) {
        Object.assign(item,{status:data.status,completed_at:event.recorded_at});
      }
      progress.set(data.criterion_id,item);
    }
    if (event.category === 'command' && data?.command_id) {
      const test = tests.get(data.command_id);
      if (event.kind === 'command_started' && data.suite) {
        tests.set(data.command_id,{id:data.command_id,suite:data.suite,started_at:event.recorded_at,sequence:event.sequence,
          provenance:'Independent verifier'});
      } else if (event.kind === 'command_completed' && (test || data.suite)) {
        tests.set(data.command_id,{...test,...data,id:data.command_id,completed_at:event.recorded_at,
          duration_ms:data.duration_ms??null,provenance:'Independent verifier'});
      }
    }
    if (event.category === 'evidence' && data) evidence.push({...data,sequence:event.sequence,kind:event.kind,recorded_at:event.recorded_at});
  }
  const criteria = list(snapshot.criteria).map(declared => {
    const result = results.get(declared.id);
    const observed = progress.get(declared.id);
    const status = result?.status ?? observed?.status ?? (row.display_state === 'active' || row.display_state === 'queued' ? 'pending' : 'unverified');
    if (Object.hasOwn(counts,status)) counts[status]++;
    if (verifiedStatuses.has(status)) counts.completed++;
    return {...declared,...observed,...result,status,...(result ? {
      finding:redactVerifierText(result.finding??''),
      repair:result.repair ? redactVerifierText(result.repair) : undefined,
      evidence:list(result.evidence).map(item=>({...item,detail:redactVerifierText(item.detail??'')})),
    } : {})};
  });
  const objectiveFindings = report ? criteria.filter(item => item.status === 'failed' || item.status === 'blocked').map(item => ({
    id:item.id,objective_id:item.id,title:item.description ?? item.title ?? item.id,
    status:item.status,summary:item.finding,category:item.category ?? (item.status === 'blocked' ? 'Verification blocked' : 'Objective failed'),
    blocking:item.status === 'failed' ? true : null, severity:item.severity ?? null,
    finding:item.finding,repair:item.repair,evidence:list(item.evidence),
  })) : [];
  const advisories = list(report?.nonblocking_findings).map(item => ({
    ...item,id:'advisory/'+item.id,objective_id:item.criterion_id,title:item.category?.replaceAll('-',' ')??'Advisory finding',
    status:'advisory',blocking:false,summary:redactVerifierText(item.summary??''),
    repair:item.repair?redactVerifierText(item.repair):null,
    evidence:list(item.evidence).map(proof=>({...proof,detail:redactVerifierText(proof.detail??'')})),
  }));
  const findings = [...objectiveFindings,...advisories];
  const event = events.findLast(item => item.category === 'lifecycle' && item.kind!=='queued') ?? (row.latest_event ? JSON.parse(row.latest_event) : null);
  const latest=events.at(-1)??event;
  const currentObjective=latest?.payload?.criterion_id;
  const completed = row.completed_at ?? row.cancelled_at ?? row.interrupted_at ?? null;
  const prepared = events.some(item=>item.kind==='report_prepared') || event?.kind==='report_prepared';
  const storageWait = row.display_state==='externally-blocked'&&row.queue_eligible&&Number.isSafeInteger(row.storage_wait_bytes);
  const stale = !storageWait&&Boolean(row.worker_stale);
  const operationalStatus = storageWait ? 'waiting-for-storage' : !report && row.display_state==='interrupted' && stale ? 'worker-stopped-reporting' :
    !report && row.display_state==='active' && prepared ? 'report-pending' : null;
  const active = row.display_state==='active' && !stale && !prepared && !report;
  const waiting = storageWait || row.display_state==='queued' || (row.display_state==='active' && !stale && !prepared);
  // Only the latest declared check with an observed start and no disposition
  // is in progress. Starting a check is not itself verification evidence.
  const focused = active ? events.findLast(item=>item.kind==='objective_started' &&
    progress.get(item.payload?.criterion_id)?.status==='running' &&
    criteria.some(criterion=>criterion.id===item.payload?.criterion_id))?.payload.criterion_id ?? null : null;
  const checklist = {
    run_id:row.id, task_id:row.task_id, attempt_id:row.attempt_id, revision:row.revision,
    state:row.display_state, purpose:snapshot.purpose??'full', current:Boolean(row.current),
    report_state:report ? 'recorded' :
      waiting ? 'pending' : row.display_state==='active'&&!stale&&prepared ? 'prepared' : 'not-recorded',
    report_prepared:prepared, worker_stale:stale, operational_status:operationalStatus, criterion_in_progress:focused,
    criteria:criteria.map(criterion=>{
      const result = results.has(criterion.id);
      const status = result ? criterion.status : focused===criterion.id ? 'running' :
        waiting && progress.get(criterion.id)?.status==='running' ? 'awaiting-result' :
        waiting ? 'pending' : 'unverified';
      return {id:criterion.id,description:criterion.description??criterion.title??criterion.id,status,
        ...(result ? {finding:criterion.finding,repair:criterion.repair,evidence:criterion.evidence} : {}),
        ...(report ? {advisories:advisories.filter(item=>item.criterion_id===criterion.id)
          .map(({id,summary,repair})=>({id,summary,repair}))} : {}),
      };
    }),
  };
  return {
    id:row.id,task_id:row.task_id,attempt_id:row.attempt_id,revision:row.revision,repository:row.repository,
    title:snapshot.title ?? row.task_title ?? row.task_id,objective:detail ? snapshot.objective ?? null : undefined,
    project_id:row.root_project_id ?? null,project_name:row.project_name ?? null,
    subproject_id:row.subproject_id ?? null,subproject_name:row.subproject_name ?? null,
    spec_version:snapshot.spec_version,base_revision:snapshot.base_revision,branch:snapshot.branch ?? null,
    tree:report?.tree ?? events.findLast(item=>item.kind==='candidate_validated')?.payload?.tree ?? null,authority:'independent_assessment_only',report_digest:detail ? row.report_digest : undefined,
    state:row.display_state,current:Boolean(row.current),outcome:report?.outcome ?? null,trigger:row.trigger,
    purpose:snapshot.purpose??'full',
    diagnostic:Boolean(row.diagnostic_request_id),can_cancel:(row.display_state==='queued'||storageWait)&&Boolean(row.current),
    ...(storageWait?{storage_wait:{required_bytes:row.storage_wait_bytes}}:{}),
    can_reverify:!storageWait&&Boolean(row.can_reverify) && operationalStatus!=='worker-stopped-reporting',
    policy_mode:row.policy_id ? 'independent' : 'manual',
    repair_count:snapshot.repair_count??null,
    repair_limit:snapshot.policy?.max_repairs ?? null,
    continuation_blocker:report?.outcome==='repair-required'&&snapshot.published_binding?
      snapshot.repair_count>=snapshot.policy?.max_repairs?'Automatic continuation budget exhausted':
      snapshot.continuation_scope==='not_configured'?'Protected PR continuation lacks an authorized file scope':null:null,
    worker_id:row.worker_id ?? null,heartbeat_at:row.heartbeat_at ?? null,
    worker_stale:stale,operational_status:operationalStatus,
    requested_at:row.requested_at ?? null,assigned_at:row.assigned_at ?? null,started_at:row.started_at ?? null,candidate_ready_at:snapshot.candidate_ready_at??null,
    completed_at:completed,updated_at:row.updated_at,
    execution_ms:elapsed(row.started_at,completed),queue_ms:elapsed(row.requested_at,row.assigned_at),
    wall_clock_ms:elapsed(row.requested_at,completed),
    objectives:counts,blocking_findings:report ? counts.failed : null,
    nonblocking_findings:Array.isArray(report?.nonblocking_findings) ? advisories.length : null,
    stage:event?.payload?.stage ?? event?.kind ?? null,activity:latest?.payload?.summary ?? (currentObjective ? criteria.find(item=>item.id===currentObjective)?.description : null) ?? null,
    last_event_at:latest?.recorded_at ?? null,
    eligible:row.display_state === 'queued' ? Boolean(row.queue_eligible) : undefined,
    queue_reason:row.display_state === 'queued' ? row.queue_eligible ? 'Waiting for a verifier worker' : 'Waiting for active verification authorization' : null,
    interruption_reason:row.interruption_reason ?? null,
    ...(detail ? {criteria,findings,checklist,tests:[...tests.values()],evidence,prior_review_id:snapshot.previous_review_id??null,telemetry:report?.telemetry ?? null} : {}),
  };
}

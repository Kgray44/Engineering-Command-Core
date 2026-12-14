import { isRevision } from './github.mjs';
import { operationId } from './proposal-controls.mjs';

export const isVerifierWorkerId = value => typeof value === 'string' && operationId.test(value);
const success = body => ({ status: 200, body });
const failure = (status, error) => ({ status, body: {error} });
const verifierEventLimit = 400;
export const verifierHeartbeatFreshMs = 120_000;
const suites = new Set(['node_test','npm_test','vitest','playwright','pytest','cargo_test','go_test','dotnet_test']);
const simpleStages = new Set(['worker_started','workspace_preparing','workspace_unavailable','investigation_started','report_prepared']);
const reasons = new Set(['execution_stopped','candidate_unavailable','lease_expired','storage_reserve_lost','model_unavailable']);
const scope = 'owner_id=? AND namespace=? AND repository=?';
const testCountFields = ['total','suites','passed','failed','cancelled','skipped','todo'];

function exactTestCounts(value) {
  if (!value || Array.isArray(value) || typeof value!=='object' || Object.keys(value).length!==testCountFields.length ||
      testCountFields.some(key=>!Number.isSafeInteger(value[key]) || value[key]<0 || value[key]>10_000_000)) return null;
  const {total,suites,passed,failed,cancelled,skipped,todo}=value;
  return total===passed+failed+cancelled+skipped+todo ? {total,suites,passed,failed,cancelled,skipped,todo} : null;
}

export function redactVerifierText(value) {
  return value
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi, '[redacted]')
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-|xox[bpars]-|AKIA)[A-Za-z0-9_-]{12,}\b/gi, '[redacted]')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/=._~-]{8,}/gi, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^@\s/]+@/gi, '$1[redacted]@')
    .replace(/\b((?:[\w-]*[_-])?(?:TOKEN|API[_-]?KEY|PASSWORD|SECRET))["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '$1=[redacted]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function safeEvent(event, criteria) {
  if (!event || !isVerifierWorkerId(event.id)) return null;
  const {id,kind,observed_at,...fields}=event;
  if (observed_at!==undefined && (!Number.isSafeInteger(observed_at) || observed_at<0 || observed_at>8.64e15)) return null;
  let category='lifecycle', payload={};
  if (simpleStages.has(kind) && !Object.keys(fields).length) {
    if (kind==='workspace_unavailable') payload={severity:'warning'};
  } else if(kind==='workspace_storage_denied' && Object.keys(fields).length===1 &&
      Number.isSafeInteger(fields.required_bytes) && fields.required_bytes>=0) {
    payload={severity:'warning',required_bytes:fields.required_bytes};
  } else if (kind==='candidate_validated' && Object.keys(fields).length===1 && isRevision(fields.tree)) {
    payload={tree:fields.tree};
  } else if (kind==='objective_started' && Object.keys(fields).length===1 && criteria.has(fields.criterion_id)) {
    category='objective';
    payload={criterion_id:fields.criterion_id};
  } else if (kind==='command_started' || kind==='command_completed') {
    const {command_id,suite,exit_code,duration_ms,counts,...extra}=fields;
    const measured=counts===undefined?undefined:exactTestCounts(counts);
    if (Object.keys(extra).length || !isVerifierWorkerId(command_id) || (suite!==undefined && !suites.has(suite)) ||
        (exit_code!==undefined && (!Number.isInteger(exit_code) || exit_code<0 || exit_code>255)) ||
        (duration_ms!==undefined && (!Number.isInteger(duration_ms) || duration_ms<0 || duration_ms>45*60_000)) ||
        (kind==='command_started' && (exit_code!==undefined || duration_ms!==undefined || counts!==undefined)) ||
        (counts!==undefined && (suite!=='node_test' || !measured))) return null;
    category='command';
    payload={command_id,suite,exit_code,duration_ms,counts:measured,severity:exit_code?'warning':'info'};
  } else return null;
  return {id,kind,category,payload:JSON.stringify({...payload,observed_at})};
}

export async function verifierTelemetryOperation({db,args,body,access,now,sourceCurrent}) {
  if (access!=='worker') return failure(403,'Independent verifier worker access required');
  const {id,receipt,worker_id:workerId,version}=body;
  if (!isVerifierWorkerId(workerId) ||
      (version!==undefined && (typeof version!=='string' || !/^[a-zA-Z0-9._-]{1,32}$/.test(version)))) {
    return failure(400,'Stable verifier worker identity required');
  }
  const q=(sql,...values)=>db.prepare(sql).bind(...values);
  const reviewScope='v.owner_id=? AND v.namespace=? AND v.repository=? AND v.id=? AND v.receipt=?';
  const runArgs=[...args,id,receipt];
  const active=`v.state='active' AND v.lease_until>? AND ${sourceCurrent}`;
  if (body.op==='heartbeat') {
    if (id!==undefined || receipt!==undefined) {
      if (!isVerifierWorkerId(id)||!isVerifierWorkerId(receipt)) return failure(400,'Exact review and claim receipt required');
      const row=await q(`UPDATE verifier_reviews AS v SET heartbeat_at=MAX(COALESCE(heartbeat_at,0),?),worker_id=?
        WHERE ${reviewScope} AND ${active} AND (v.worker_id IS NULL OR v.worker_id=?) RETURNING id`,
        now,workerId,...runArgs,now,workerId).first();
      if (!row) return failure(409,'Verifier claim is unavailable');
    }
    await q(`INSERT INTO verifier_workers (owner_id,namespace,repository,worker_id,last_seen_at,version,capabilities)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM verifier_workers WHERE ${scope} AND worker_id=?)
        OR (SELECT COUNT(*) FROM verifier_workers WHERE ${scope})<128
      ON CONFLICT(owner_id,namespace,repository,worker_id) DO UPDATE SET last_seen_at=excluded.last_seen_at,
        version=COALESCE(excluded.version,verifier_workers.version)
      WHERE excluded.last_seen_at>=verifier_workers.last_seen_at`,
      ...args,workerId,now,version??null,'["independent_verification"]',...args,workerId,...args).run();
    return success({accepted:true});
  }
  if (!isVerifierWorkerId(id)||!isVerifierWorkerId(receipt)) return failure(400,'Exact review and claim receipt required');
  const row=await q(`SELECT v.*,(${sourceCurrent}) AS current FROM verifier_reviews v WHERE ${reviewScope} AND v.worker_id=?`,
    ...runArgs,workerId).first();
  if (!row) return failure(404,'Verifier claim not found');
  if (body.op==='interrupt') {
    if (!reasons.has(body.reason)) return failure(400,'Known verifier interruption reason required');
    if (row.interrupted_at!==null) return success({accepted:true});
    const saved=await q(`UPDATE verifier_reviews AS v SET interrupted_at=?,interruption_reason=?,lease_until=MIN(lease_until,?),updated_at=?
      WHERE ${reviewScope} AND v.worker_id=? AND v.state='active' AND v.interrupted_at IS NULL AND v.storage_wait_bytes IS NULL RETURNING id`,
      now,body.reason,now,now,...runArgs,workerId).first();
    return saved ? success({accepted:true}) : failure(409,'Verifier claim is no longer active');
  }
  if (!Array.isArray(body.events) || !body.events.length || body.events.length>25) {
    return failure(400,'Expected one to 25 verifier observations');
  }
  const criteria=new Set(JSON.parse(row.snapshot).criteria.map(item=>item.id));
  const safe=body.events.map(event=>safeEvent(event,criteria));
  if (safe.some(event=>!event) || new Set(safe.map(event=>event.id)).size!==safe.length) {
    return failure(400,'Invalid verifier observation');
  }
  const incoming=JSON.stringify(safe);
  const replay=()=>q(`SELECT COUNT(*) AS matched FROM verifier_run_events e JOIN json_each(?) j
    ON e.event_key=json_extract(j.value,'$.id') AND e.kind=json_extract(j.value,'$.kind')
      AND e.payload=json_extract(j.value,'$.payload') WHERE e.owner_id=? AND e.namespace=? AND e.repository=? AND e.review_id=?`,
    incoming,...args,id).first();
  const {matched}=await replay();
  if (matched===safe.length) return success({accepted:true});
  if (!row.current || row.state!=='active' || row.lease_until<=now) return failure(409,'Verifier claim is no longer active');
  const count=await q(`INSERT INTO verifier_run_events (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
    SELECT v.owner_id,v.namespace,v.repository,v.id,json_extract(j.value,'$.id'),
      json_extract(j.value,'$.kind'),json_extract(j.value,'$.category'),?,json_extract(j.value,'$.payload')
    FROM verifier_reviews v JOIN json_each(?) j WHERE ${reviewScope} AND v.worker_id=? AND ${active}
    AND NOT EXISTS (SELECT 1 FROM verifier_run_events e JOIN json_each(?) extra ON e.event_key=json_extract(extra.value,'$.id')
      WHERE e.owner_id=v.owner_id AND e.namespace=v.namespace AND e.repository=v.repository AND e.review_id=v.id
      AND (e.kind<>json_extract(extra.value,'$.kind') OR e.payload<>json_extract(extra.value,'$.payload')))
    AND (SELECT COUNT(*) FROM verifier_run_events e WHERE e.owner_id=v.owner_id AND e.namespace=v.namespace
      AND e.repository=v.repository AND e.review_id=v.id)+?<=?
    ORDER BY j.key
    ON CONFLICT(owner_id,namespace,repository,review_id,event_key) DO NOTHING RETURNING sequence`,
    now,incoming,...runArgs,workerId,now,incoming,safe.length-matched,verifierEventLimit).all();
  return count.results.length+matched===safe.length || (await replay()).matched===safe.length ? success({accepted:true}) :
    failure(409,'Verifier observations exceeded capacity or changed concurrently');
}

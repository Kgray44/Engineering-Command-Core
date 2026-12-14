import {verifierCleanupEligibility} from './verifier-cleanup-eligibility.mjs';
import {generationReviewContext} from './delivery-generation-admission.mjs';
import {initialPublicationPaths} from './initial-publication-scope.mjs';
import { taskOperation } from './task-engine.mjs';
import { validateExecutionSettings } from '../execution-options.mjs';
import { isRevision } from './github.mjs';
import { operationId } from './proposal-controls.mjs';
import { sha256 } from './task-telemetry.mjs';
import { currentVerifierCandidate, verifierRepairEvidence } from './verifier-candidate.mjs';
import { exactPRFirstGrant, publishedCandidateBinding, publishedCurrentCandidate, reviewPurposeSQL } from './verifier-delivery-phase.mjs';
import { allowedVerifierContinuationPaths } from './same-pull-verifier.mjs';
import { isVerifierWorkerId, redactVerifierText, verifierTelemetryOperation } from './verifier-telemetry.mjs';

export const verifierPath = '/api/verifier/v1';
const uuid = value => typeof value === 'string' && operationId.test(value);
const sessionId = value => typeof value==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const isAttemptId = value => typeof value==='string' && value.startsWith('attempt_') && uuid(value.slice(8));
const isTaskId = value => typeof value === 'string' && value.startsWith('task_') && uuid(value.slice(5));
const outcomes = ['passed', 'repair-required', 'externally-blocked', 'rejected'];
const statuses = ['passed', 'failed', 'blocked'];
const advisorySeverities = ['info','low','medium'];
const findingSeverities = [...advisorySeverities,'high','critical'];
const findingCategories = ['missing-functionality','incorrect-behavior','incomplete-implementation','regression','security',
  'authorization','data-integrity','accessibility','performance','insufficient-evidence','scope-violation','infrastructure'];
const bounded = (value, max) => typeof value === 'string' && value.length <= max && value.trim().length > 0;
const ok = body => ({ status:200, body });
const fail = (status,error) => ({ status, body:{error} });
const nowISO = n => new Date(n).toISOString();
const sourceCurrent = `EXISTS (SELECT 1 FROM proposals p
  WHERE p.owner_id=v.owner_id AND p.namespace=v.namespace AND p.task_id=v.task_id AND p.version=v.task_version
    AND (json_extract(v.snapshot,'$.delivery_generation_id') IS NULL OR
      json_extract(v.snapshot,'$.delivery_generation_id')=json_extract(p.engine,'$.delivery_generation_id')))
  AND (v.policy_id IS NULL OR EXISTS (SELECT 1 FROM verifier_policies k WHERE k.owner_id=v.owner_id
    AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id))`;
const scope = 'owner_id=? AND namespace=? AND repository=?';
const whereScope = 'v.owner_id=? AND v.namespace=? AND v.repository=?';
const leaseMs = 45 * 60_000;
const maxRows = 200;

// Provider details are never returned. Only exact transient storage codes
// permit the native worker to retry its already-persisted claim receipt.
function claimStorageFailure(error,phase) {
  let storage_class='unclassified';
  let retryable=false;
  for(let layer=error,depth=0;layer&&depth<3;layer=layer.cause,depth++) {
    const code=layer.code;
    const primary=Number.isSafeInteger(layer.errcode)?(layer.errcode&255):null;
    if(['SQLITE_BUSY','SQLITE_BUSY_RECOVERY','SQLITE_BUSY_SNAPSHOT','SQLITE_BUSY_TIMEOUT',
      'SQLITE_LOCKED','SQLITE_LOCKED_SHAREDCACHE','D1_DATABASE_OVERLOADED'].includes(code)||primary===5||primary===6) {
      storage_class='database_busy'; retryable=true; break;
    }
    // Node and D1 wrap SQLite structural errors differently. These phrases
    // only choose a non-retryable category; no SQL or provider text escapes.
    const message=typeof layer.message==='string'?layer.message.slice(0,600):'';
    if(storage_class==='unclassified') {
      if(/\b(?:no such (?:table|column|index)|has no column named)\b/i.test(message))storage_class='schema_unavailable';
      else if(code==='SQLITE_RANGE'||primary===25||/\b(?:incorrect number of bindings|wrong number of parameter bindings|bind or column index out of range)\b/i.test(message))
        storage_class='binding_invalid';
      else if(code==='SQLITE_CONSTRAINT'||primary===19||/\bconstraint failed\b/i.test(message))storage_class='constraint';
      else if(/\bmalformed JSON\b/i.test(message))storage_class='record_encoding_invalid';
    }
  }
  return {status:retryable?503:409,body:{error:'Verifier claim deferred by storage diagnostics',phase,storage_class,retryable}};
}

// An explicitly requested diagnostic uses only bounded reads and reports a phase,
// never returned rows, SQL, interpolated values, or upstream exception text.
async function diagnoseEligibleStorage(q, args, now, eligibleSql, grantTaskId) {
  const scope = 'k.owner_id=? AND k.namespace=? AND k.repository=? AND k.expires_at>?';
  const join = 'FROM verifier_policies k JOIN proposals p ON p.owner_id=k.owner_id AND p.namespace=k.namespace AND p.task_id=k.task_id';
  const probes = [
    ['parameter_shape','SELECT typeof(?),typeof(?),typeof(?),typeof(?) FROM (SELECT 1)', [...args,now]],
    ['candidate_scan',`SELECT 1 ${join} WHERE ${scope} AND CASE WHEN json_valid(p.engine)
      THEN json_extract(p.engine,'$.state')='verifying' ELSE 0 END LIMIT 1`, [...args,now]],
    ['json_helpers',`SELECT json_extract('[1]','$[#-1]') FROM json_each('[1]') LIMIT 1`, []],
    ['publication_plan',`SELECT ${publishedCurrentCandidate} AS published ${join} WHERE ${scope} AND 0`, [...args,now]],
    ['combined_plan',`SELECT 1 FROM (${eligibleSql}) LIMIT 0`, [...args,now,grantTaskId]],
  ];
  for (const [phase,sql,values] of probes) {
    try {
      const result=await q(`/* ecc_eligible_probe:${phase} */ ${sql}`,...values).all();
      if (!Array.isArray(result?.results)) return phase;
    } catch { return phase; }
  }
  return 'combined_execution';
}

function validatedEvidence(items, required) {
  if (!Array.isArray(items) || items.length>6 || (required && !items.length)) return null;
  const evidence=[];
  for (const proof of items) {
    if (!proof || !['source','test','native','artifact'].includes(proof.type) || !bounded(proof.detail,700) ||
        !bounded(proof.path,300)) return null;
    const sourceOrArtifact=['source','artifact'].includes(proof.type);
    const directory=sourceOrArtifact&&proof.path.endsWith('/')&&proof.path!=='./'&&!proof.path.includes(':');
    const path=directory?proof.path.slice(0,-1):proof.path;
    if (!/^[A-Za-z0-9_./@+:-]+$/.test(path) ||
        (!(sourceOrArtifact&&path==='.') && !path.split('/').every(s=>s.length&&s!=='.'&&s!=='..')) ||
        path.startsWith('/') || /^[A-Za-z]:(?!\d+(?::\d+)?$)/.test(path)) return null;
    evidence.push({type:proof.type,path,detail:proof.detail});
  }
  return evidence;
}

function findingLabels(item, severities) {
  const {severity,category}=item;
  if ((severity!=null && !severities.includes(severity)) || (category!=null && !findingCategories.includes(category))) return null;
  return {...(severity!==undefined?{severity}:{}),...(category!==undefined?{category}:{})};
}

function validatedAdvisories(items, declared) {
  if (!Array.isArray(items) || items.length>20) return null;
  const seen=new Set();
  const findings=[];
  for (const item of items) {
    if (!item || typeof item.id!=='string' || !/^[A-Za-z0-9_-]{1,48}$/.test(item.id) || seen.has(item.id) ||
        !declared.has(item.criterion_id) || !bounded(item.summary,1200) || (item.repair!=null && !bounded(item.repair,1200))) return null;
    const evidence=validatedEvidence(item.evidence,true);
    const labels=findingLabels(item,advisorySeverities);
    if (!evidence || !labels) return null;
    seen.add(item.id);
    findings.push({id:item.id,criterion_id:item.criterion_id,summary:item.summary,evidence,...labels,
      ...(item.repair?{repair:item.repair}:{})});
  }
  return findings;
}

function validatedReport(report, snapshot) {
  if(snapshot.purpose==='custody') {
    if(!report||report.kind!=='custody_sealed'||report.base!==snapshot.base_revision||
       report.revision!==snapshot.revision||!isRevision(report.tree)||
       Object.keys(report).some(key=>!['kind','base','revision','tree'].includes(key))) return null;
    return {tree:report.tree,outcome:'custody-sealed',criteria:[]};
  }
  if (!report || !outcomes.includes(report.outcome) || report.base !== snapshot.base_revision ||
      report.revision !== snapshot.revision || !isRevision(report.tree) ||
      !sessionId(report.session_id) || report.session_id===snapshot.implementation_session ||
      !Array.isArray(report.criteria) || report.criteria.length !== snapshot.criteria.length) return null;
  const declared = new Set(snapshot.criteria.map(c=>c.id));
  const remaining = new Set(declared);
  const criteria = [];
  for (const item of report.criteria) {
    if (!item || !remaining.delete(item.id) || !statuses.includes(item.status) || !bounded(item.finding,1200) ||
        (item.repair!=null && !bounded(item.repair,1200))) return null;
    const evidence=validatedEvidence(item.evidence,item.status==='passed');
    const labels=findingLabels(item,item.status==='passed'?advisorySeverities:findingSeverities);
    if (!evidence || !labels) return null;
    criteria.push({id:item.id,status:item.status,finding:item.finding,evidence,...(item.repair?{repair:item.repair}:{}),...labels});
  }
  if ((report.outcome==='passed' && !criteria.every(x=>x.status==='passed')) ||
      (report.outcome==='repair-required' && !criteria.some(x=>x.status==='failed'&&x.repair)) ||
      (report.outcome==='externally-blocked' && !criteria.some(x=>x.status==='blocked')) ||
      (report.outcome==='rejected' && criteria.every(x=>x.status==='passed'))) return null;
  let advisories=report.nonblocking_findings;
  if (advisories!=null) {
    advisories=validatedAdvisories(advisories,declared);
    if (!advisories) return null;
  }
  let telemetry;
  if (report.telemetry!==undefined) {
    const observed=report.telemetry;
    if (!observed || observed.source!=='codex_exec_json' || !Number.isSafeInteger(observed.duration_ms) ||
        observed.duration_ms<0 || observed.duration_ms>45*60_000 || typeof observed.usage!=='object' || observed.usage===null) return null;
    const counts=Object.entries(observed.usage);
    if (counts.some(([key,n])=>!['input_tokens','cached_input_tokens','output_tokens','reasoning_output_tokens'].includes(key)||
      !Number.isSafeInteger(n)||n<0) || observed.usage.cached_input_tokens>observed.usage.input_tokens ||
      observed.usage.reasoning_output_tokens>observed.usage.output_tokens) return null;
    const {model,thinking}=observed.selection??{};
    if ((model!==undefined&&!bounded(model,90))||(thinking!==undefined&&!bounded(thinking,24))) return null;
    telemetry={source:observed.source,duration_ms:observed.duration_ms,usage:Object.fromEntries(counts),
      selection:{model,thinking},observed_model:null,observed_thinking:null};
  }
  return {criteria,tree:report.tree,session_id:report.session_id,outcome:report.outcome,...(telemetry?{telemetry}:{}),
    ...(advisories!==undefined?{nonblocking_findings:advisories}:{})};
}

function redactFindings(items, field) {
  return items.map(item=>({...item,[field]:redactVerifierText(item[field]),
    ...(item.repair?{repair:redactVerifierText(item.repair)}:{}),
    evidence:item.evidence.map(proof=>({...proof,path:redactVerifierText(proof.path),detail:redactVerifierText(proof.detail)}))}));
}

function claimedReview(row, repository) {
  return {id:row.id,task_id:row.task_id,attempt_id:row.attempt_id,repository,
    lease_until:nowISO(row.lease_until),...JSON.parse(row.snapshot),storage_wait_supported:true};
}

function publicReview(row, now) {
  const snapshot=JSON.parse(row.snapshot), report=row.report ? JSON.parse(row.report) : null;
  const {task_id,attempt_id,revision,id}=row;
  return {id,task_id,attempt_id,revision,base_revision:snapshot.base_revision,spec_version:snapshot.spec_version,
    tree:report?.tree??null,criteria:Array.isArray(report?.criteria)?redactFindings(report.criteria,'finding'):
      snapshot.criteria?.map(x=>({id:x.id,status:'pending'}))??[],
    ...(Array.isArray(report?.nonblocking_findings)?{nonblocking_findings:redactFindings(report.nonblocking_findings,'summary')}:{}),
    state:row.cancelled_at!==null?'cancelled':!row.current?'superseded':row.state==='active'&&row.lease_until<=now?'externally-blocked':row.state,
    ...(row.storage_wait_bytes!=null&&row.current&&row.cancelled_at===null&&snapshot.policy?.expires_at>now
      ?{storage_wait:{required_bytes:row.storage_wait_bytes}}:{}),
    outcome:report?.outcome??null,purpose:snapshot.purpose??'full',previous_review_id:snapshot.previous_review_id??null,diagnostic:Boolean(row.diagnostic_request_id),
    telemetry:report?.telemetry??null,authority:'independent_assessment_only',updated_at:nowISO(row.updated_at)};
}

// An independent assessment record is not Task acceptance or GitHub authority.
export async function verifierOperation({db,owner,namespace,repository,body,access,taskValidate,reviewDeliveryAccess,automaticPoolTask,automaticPoolContinuationRecheck,now=Date.now()}) {
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  if (!repository || !['owner','worker','scheduler'].includes(access)) return fail(403,'Verifier access required');
  const args=[owner,namespace,repository];
  const prGrant=namespace==='live'?exactPRFirstGrant(reviewDeliveryAccess,repository,now):null;
  const select=`SELECT v.*, ${sourceCurrent} AS current FROM verifier_reviews v`;
  if(automaticPoolTask!==undefined&&!Number.isSafeInteger(now))return fail(403,'Exact automatic Verifier Task required');
  const currentPoolLease=alias=>automaticPoolTask===undefined?'':`AND EXISTS (SELECT 1 FROM automatic_delivery_leases l
    WHERE l.owner_id=${alias}.owner_id AND l.namespace=${alias}.namespace AND l.repository=${alias}.repository
      AND l.task_id=${alias}.task_id AND l.task_version=${alias}.task_version AND l.attempt_id=${alias}.attempt_id
      AND l.revision=${alias}.revision AND l.expires_at>${now})
    AND NOT EXISTS (SELECT 1 FROM automatic_verifier_holds h WHERE h.owner_id=${alias}.owner_id
      AND h.namespace=${alias}.namespace AND h.repository=${alias}.repository AND h.task_id=${alias}.task_id)`;
  switch (body?.op) {
    case 'events':
    case 'heartbeat':
    case 'interrupt':
      return verifierTelemetryOperation({db,args,body,access,now,sourceCurrent});
    case 'cleanup_eligibility': {
      if (access!=='worker'||namespace!=='live') return fail(403,'Live Verifier worker access required');
      return ok(await verifierCleanupEligibility({db,owner,namespace,repository,body}));
    }
    case 'list': {
      if (access!=='owner') return fail(403,'Verifier owner access required');
      const {results}=await q(`${select} WHERE ${whereScope} ORDER BY updated_at DESC,id LIMIT ?`,...args,maxRows).all();
      return ok({access:{enabled:true},reviews:results.map(row=>publicReview(row,now))});
    }
    case 'policy': {
      if (access!=='owner') return fail(403,'Verifier owner access required');
      if (!isTaskId(body.task_id)||!['manual','independent'].includes(body.mode)) return fail(400,'Unsupported Verifier policy');
      const row=await q('SELECT record,engine FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?',owner,namespace,body.task_id).first();
      if (!row || JSON.parse(row.record).repository!==repository) return fail(404,'Task unavailable');
      if (body.mode==='manual') {
        await q(`INSERT INTO automatic_verifier_holds(owner_id,namespace,repository,task_id,marker_id,created_at)
          VALUES (?,?,?,?,?,?) ON CONFLICT(owner_id,namespace,repository,task_id)
          DO UPDATE SET marker_id=excluded.marker_id,created_at=excluded.created_at`,
          ...args,body.task_id,crypto.randomUUID(),now).run();
        return ok({policy:{mode:'manual'}});
      }
      const {model,thinking,expires_at,max_repairs=0}=body;
      if(!Number.isSafeInteger(max_repairs)||max_repairs<0||max_repairs>3) return fail(400,'Repair budget from zero to three required');
      try {validateExecutionSettings('codex',model,thinking);} catch {return fail(400,'Verifier model or thinking level unavailable');}
      if(!Number.isSafeInteger(expires_at)||expires_at<=now||expires_at>now+7*86400_000) return fail(400,'Explicit future expiry within seven days required');
      const preference=namespace==='live'?await q(`SELECT settings FROM integration_delivery_settings
        WHERE owner_id=? AND repository=?`,owner,repository).first():null;
      const previous=await q(`SELECT configuration FROM verifier_policies WHERE ${scope} AND task_id=?`,...args,body.task_id).first();
      const priorSequence=previous?JSON.parse(previous.configuration).delivery_sequence??'legacy':null;
      const preferences=preference?JSON.parse(preference.settings):{};
      const engine=row.engine?JSON.parse(row.engine):{};
      const spec=engine.attempts?.at(-1)?.spec_version??engine.spec_version??1;
      const stagedAvailable=prGrant?.task_id===body.task_id&&prGrant.spec_version===spec&&preferences.auto_pr!==false;
      const delivery_sequence=priorSequence??(stagedAvailable?(preferences.pre_pr_completion_check===true?'completion_first':'pr_first'):null);
      const configuration=JSON.stringify({mode:'independent',model,thinking,expires_at,max_repairs,
        ...(delivery_sequence&&delivery_sequence!=='legacy'?{delivery_sequence}:{})});
      await q(`INSERT INTO verifier_policies (owner_id,namespace,repository,task_id,id,configuration,expires_at,owner_resumption_marker)
        VALUES (?,?,?,?,?,?,?,(SELECT marker_id FROM automatic_verifier_holds WHERE ${scope} AND task_id=?))
        ON CONFLICT(owner_id,namespace,repository,task_id)
        DO UPDATE SET id=excluded.id,configuration=excluded.configuration,expires_at=excluded.expires_at,
          owner_resumption_marker=excluded.owner_resumption_marker
        WHERE configuration<>excluded.configuration OR excluded.owner_resumption_marker IS NOT NULL`,
        ...args,body.task_id,crypto.randomUUID(),configuration,expires_at,...args,body.task_id).run();
      return ok({policy:JSON.parse(configuration),sequence_status:delivery_sequence==='pr_first'&&!initialPublicationPaths(prGrant?.initial_publication_paths)?
        'initial_file_scope_not_configured':delivery_sequence&&delivery_sequence!=='legacy'?'pinned':
        preferences.auto_pr===false?'automatic_pr_off':!stagedAvailable?'no_matching_delivery_grant':'existing_independent_policy'});
    }
    case 'enroll': {
      if (access!=='owner' && access!=='scheduler') return fail(403,'Verifier owner access required');
      if (!isTaskId(body.task_id)||!isAttemptId(body.attempt_id)||!isRevision(body.revision)) return fail(400,'Exact Task candidate required');
      const taskRow=await q('SELECT * FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?',owner,namespace,body.task_id).first();
      if (!taskRow?.engine) return fail(404,'Task unavailable');
      const task=JSON.parse(taskRow.record), engine=JSON.parse(taskRow.engine);
      const {attempt,criteria,blocker}=currentVerifierCandidate(task,engine,repository);
      if (blocker) return fail(409,blocker);
      if (attempt.id!==body.attempt_id || attempt.candidate_revision!==body.revision)
        return fail(409,'Current candidate with known implementation session required');
      const policy=access==='scheduler'?await q(`SELECT * FROM verifier_policies WHERE ${scope} AND task_id=? AND expires_at>?`,
        ...args,body.task_id,now).first():null;
      if(access==='scheduler'&&!policy) return fail(409,'Verifier policy expired or revoked');
      const repair=engine.feedback_origin==='verifier' && (engine.verifier_repairs??[]).findLast(item=>item.revision===attempt.revision);
      const candidateReady=typeof attempt.finished_at==='string' ? Date.parse(attempt.finished_at) : NaN;
      const configuration=policy?JSON.parse(policy.configuration):null;
      const sequence=configuration?.delivery_sequence;
      const staged=sequence==='completion_first'||sequence==='pr_first';
      if(staged&&(prGrant?.task_id!==body.task_id||prGrant.spec_version!==(attempt.spec_version??engine.spec_version??1)))
        return fail(409,'Scoped publication authorization is no longer current');
      const stage=staged?await q(`SELECT ${publishedCandidateBinding} AS published
        FROM proposals p WHERE p.owner_id=? AND p.namespace=? AND p.task_id=? AND p.version=?`,
        owner,namespace,body.task_id,taskRow.version).first():null;
      if (staged&&!stage) return fail(409,'Task advanced during verification enrollment');
      const generation=engine.delivery_generation_id&&staged?await generationReviewContext({query:q,owner,namespace,
        repository,task,engine,attempt,policyId:policy.id,grant:prGrant,now}):null;
      if(engine.delivery_generation_id&&staged&&!generation)return fail(409,'Exact active delivery generation required');
      const purpose=stage && !stage.published&&!generation?(sequence==='pr_first'?'custody':'completion'):'full';
      const published=stage?.published?JSON.parse(stage.published):null;
      const snapshot=JSON.stringify({...(policy?{policy:configuration}:{}),...(stage?{purpose}:{}),
        ...(published?{published_binding:published,repair_count:(engine.verifier_repairs?.length??0)+(engine.ci_source_repair?1:0),
          continuation_scope:prGrant?.task_id===body.task_id&&allowedVerifierContinuationPaths(prGrant.verifier_continuation_paths)?'authorized':'not_configured'}:{}),title:task.title,
        ...(purpose==='custody'?{criteria:[]}:{objective:task.objective,criteria,acceptance:task.acceptance}),
        project_id:taskRow.project_id??null,trigger:policy?(repair?'reverification':'automatic'):'manual',
        ...(repair?{previous_review_id:repair.review_id}:{}),
        ...(Number.isFinite(candidateReady)&&candidateReady<=now?{candidate_ready_at:candidateReady}:{}),
        instructions:task.instructions,prerequisites:task.prerequisites,addenda:engine.addenda??[],
        spec_version:attempt.spec_version??engine.spec_version??1,base_revision:attempt.revision,
        ...verifierRepairEvidence(task,engine,attempt),...Object.fromEntries(Object.entries(generation??{}).filter(([key])=>key!=='generationLedger')),
        implementation_session:attempt.session_id,revision:body.revision,branch:attempt.branch});
      if (snapshot.length>100_000) return fail(409,'Verifier specification is too large');
      await q(`INSERT INTO verifier_reviews (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,policy_id,state,snapshot,updated_at,requested_at)
        SELECT ?,?,?,?,?,?,?,?,?,'queued',?,?,? FROM proposals p
        WHERE p.owner_id=? AND p.namespace=? AND p.task_id=? AND p.version=?
        ON CONFLICT DO NOTHING`,
        ...args,crypto.randomUUID(),body.task_id,taskRow.version,body.attempt_id,body.revision,policy?.id??null,snapshot,now,now,
        owner,namespace,body.task_id,taskRow.version).run();
      const enrolled=await q(`${select} WHERE ${whereScope} AND task_id=? AND task_version=? AND attempt_id=? AND revision=?
        AND policy_id IS ? AND diagnostic_request_id IS NULL AND ${reviewPurposeSQL('v')}=? AND json_extract(v.snapshot,'$.recovery_of') IS NULL`,
        ...args,body.task_id,taskRow.version,body.attempt_id,body.revision,policy?.id??null,purpose).first();
      return enrolled?.current ? ok({review:publicReview(enrolled,now)}) : fail(409,'Task advanced during enrollment');
    }
    case 'cancel': {
      if (access!=='owner') return fail(403,'Verifier owner access required');
      if (!uuid(body.id)) return fail(400,'Exact review ID required');
      await q(`UPDATE verifier_reviews AS v SET cancelled_at=?,updated_at=?
        WHERE ${whereScope} AND id=? AND (state='queued' OR (state='active' AND storage_wait_bytes IS NOT NULL)) AND cancelled_at IS NULL AND ${sourceCurrent}`,
        now,now,...args,body.id).run();
      const row=await q(`${select} WHERE ${whereScope} AND id=?`,...args,body.id).first();
      if (!row) return fail(404,'Review unavailable');
      return row.cancelled_at!==null ? ok({review:publicReview(row,now)}) : fail(409,'Only a current queued review can be cancelled');
    }
    case 'reverify': {
      if (access!=='owner') return fail(403,'Verifier owner access required');
      if (!uuid(body.id)||!uuid(body.operation_id)) return fail(400,'Exact prior review and stable operation ID required');
      const existing=()=>q(`${select} WHERE ${whereScope} AND diagnostic_request_id=?`,...args,body.operation_id).first();
      const replay=await existing();
      if (replay) return JSON.parse(replay.snapshot).previous_review_id===body.id ?
        ok({review:publicReview(replay,now)}) : fail(409,'Verification operation ID belongs to another request');
      const prior=await q(`${select} WHERE ${whereScope} AND id=?`,...args,body.id).first();
      if (!prior) return fail(404,'Review unavailable');
      if ((prior.state==='queued'&&prior.cancelled_at===null)||(prior.state==='active'&&(prior.lease_until>now||(prior.storage_wait_bytes!=null&&JSON.parse(prior.snapshot).policy?.expires_at>now))))
        return fail(409,'Wait for the exact prior review to finish');
      const taskRow=await q('SELECT * FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?',owner,namespace,prior.task_id).first();
      if (!taskRow?.engine||taskRow.version!==prior.task_version) return fail(409,'Prior review no longer matches the current Task revision');
      const {attempt,blocker}=currentVerifierCandidate(JSON.parse(taskRow.record),JSON.parse(taskRow.engine),repository);
      if (blocker || attempt.id!==prior.attempt_id || attempt.candidate_revision!==prior.revision)
        return fail(409,'Prior review no longer matches the current eligible candidate');
      const {policy:unusedPolicy,...source}=JSON.parse(prior.snapshot);
      const snapshot=JSON.stringify({...source,trigger:'reverification',previous_review_id:prior.id,diagnostic:true});
      await q(`INSERT INTO verifier_reviews (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,
        snapshot,updated_at,requested_at,diagnostic_request_id)
        SELECT ?,?,?,?,?,?,?,?,'queued',?,?,?,? FROM proposals p WHERE p.owner_id=? AND p.namespace=? AND p.task_id=? AND p.version=?
        AND NOT EXISTS (SELECT 1 FROM verifier_reviews q WHERE q.owner_id=p.owner_id AND q.namespace=p.namespace
          AND q.repository=? AND q.task_id=p.task_id AND q.task_version=p.version AND q.attempt_id=? AND q.revision=?
          AND q.cancelled_at IS NULL AND (q.state='queued' OR (q.state='active' AND (q.lease_until>? OR (q.storage_wait_bytes IS NOT NULL AND json_extract(q.snapshot,'$.policy.expires_at')>?)))))
        ON CONFLICT DO NOTHING`,...args,crypto.randomUUID(),prior.task_id,prior.task_version,prior.attempt_id,prior.revision,
        snapshot,now,now,body.operation_id,owner,namespace,prior.task_id,prior.task_version,repository,prior.attempt_id,prior.revision,now,now).run();
      const saved=await existing();
      if (!saved) return fail(409,'An exact review is already queued or running, or the candidate advanced');
      return JSON.parse(saved.snapshot).previous_review_id===body.id ?
        ok({review:publicReview(saved,now)}) : fail(409,'Verification operation ID belongs to another request');
    }
    case 'storage_wait':
    case 'storage_resume': {
      if (access!=='worker') return fail(403,'Independent verifier worker access required');
      if (![body.id,body.receipt,body.operation_id].every(uuid)||!isVerifierWorkerId(body.worker_id)||
          typeof body.storage_profile!=='string'||!/^[a-f0-9]{64}$/.test(body.storage_profile))
        return fail(400,'Exact review, receipt, worker and storage profile required');
      const read=()=>q(`${select} WHERE ${whereScope} AND id=? AND receipt=?`,...args,body.id,body.receipt).first();
      const row=await read();
      if (!row?.current||row.worker_id!==body.worker_id||row.cancelled_at!==null||
          row.state!=='active'||row.report_digest!==null)
        return fail(409,'Storage wait no longer matches the current review');
      const snapshot=JSON.parse(row.snapshot),expiry=snapshot.policy?.expires_at;
      if((snapshot.purpose==='custody'||snapshot.delivery_generation_id)&&prGrant?.task_id!==row.task_id)
        return fail(409,'Scoped custody or delivery authority is no longer active');
      if (!row.policy_id||!Number.isSafeInteger(expiry)||expiry<=now)
        return fail(409,'The original independent review policy is no longer active');
      const sameWait=r=>r?.current&&r.state==='active'&&r.cancelled_at===null&&r.worker_id===body.worker_id&&
        r.storage_wait_operation===body.operation_id&&r.storage_wait_profile===body.storage_profile;
      const mayUpdate=`${whereScope} AND id=? AND receipt=? AND worker_id=? AND state='active' AND cancelled_at IS NULL
        AND report_digest IS NULL AND ${sourceCurrent} ${currentPoolLease('v')}
        AND EXISTS (SELECT 1 FROM verifier_policies k WHERE k.owner_id=v.owner_id AND k.namespace=v.namespace
          AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id AND k.expires_at>?)`;
      const identity=[...args,body.id,body.receipt,body.worker_id,now];
      if (body.op==='storage_wait') {
        const lease=typeof body.lease_until==='string'?Date.parse(body.lease_until):NaN;
        if (!Number.isSafeInteger(lease)||!Number.isSafeInteger(body.required_bytes)||body.required_bytes<=0)
          return fail(400,'Positive storage requirement and exact lease required');
        if (sameWait(row)&&row.storage_wait_bytes===body.required_bytes) return ok({waiting:true});
        if (lease!==row.lease_until||lease<=now||row.started_at!==null||row.interrupted_at!==null)
          return fail(409,'Review is no longer in the matching preparation lease');
        await q(`UPDATE verifier_reviews AS v SET lease_until=0,storage_wait_bytes=?,storage_wait_profile=?,
          storage_wait_operation=?,updated_at=? WHERE ${mayUpdate} AND lease_until=?
          AND storage_wait_bytes IS NULL AND started_at IS NULL AND interrupted_at IS NULL
          AND (storage_wait_operation IS NULL OR storage_wait_operation<>?)`,
          body.required_bytes,body.storage_profile,body.operation_id,now,...identity,lease,body.operation_id).run();
        const saved=await read();
        return sameWait(saved)&&saved.storage_wait_bytes===body.required_bytes ? ok({waiting:true}) :
          fail(409,'The current preparation lease changed');
      }
      if (!sameWait(row)) return fail(409,'The exact storage wait is no longer active');
      if (row.storage_wait_bytes===null&&row.lease_until>now) return ok({claim:claimedReview(row,repository)});
      if (row.storage_wait_bytes===null) return fail(409,'The resumed lease expired');
      await q(`UPDATE verifier_reviews AS v SET lease_until=?,storage_wait_bytes=NULL,updated_at=?,heartbeat_at=?
        WHERE ${mayUpdate} AND storage_wait_profile=? AND storage_wait_operation=?
        AND lease_until=0 AND storage_wait_bytes IS NOT NULL
        AND (SELECT COUNT(*) FROM verifier_reviews r WHERE r.owner_id=v.owner_id AND r.namespace=v.namespace
          AND r.repository=v.repository AND r.state='active' AND r.lease_until>?)<2`,
        Math.min(now+leaseMs,expiry),now,now,...identity,body.storage_profile,body.operation_id,now).run();
      const saved=await read();
      if (!sameWait(saved)) return fail(409,'The current storage wait changed');
      return saved.storage_wait_bytes!==null ? ok({claim:null,waiting:true}) : ok({claim:claimedReview(saved,repository)});
    }
    case 'claim_task':
    case 'claim': {
      if (access!=='worker') return fail(403,'Independent verifier worker access required');
      if (!uuid(body.receipt) || (body.worker_id!==undefined&&!isVerifierWorkerId(body.worker_id))) return fail(400,'Stable claim receipt required');
      const scoped=body.op==='claim_task', taskScope=scoped?body.task_id:undefined;
      if(scoped&&(!isTaskId(taskScope)||!body.worker_id)||!scoped&&body.task_id!==undefined)
        return fail(400,'Exact task scope requires the scoped claim operation and a Verifier worker identity');
      if(automaticPoolTask!==undefined&&taskScope!==automaticPoolTask)return fail(403,'Exact automatic Verifier Task required');
      const matchingOrigin=(expression)=>`COALESCE(json_extract(${expression}),'')${automaticPoolTask?'=':'<>'}'automatic_delivery_pool'`;
      // All mutation phases use the same validated optional task scope. The
      // repository lease limit and owner authorization remain unchanged.
      const onlyTask=(column='task_id')=>taskScope===undefined?'':` AND ${column}=?`;
      const taskArgs=taskScope===undefined?[]:[taskScope];
      function claimBody(row) {
        return ok({claim:row?.state==='active'&&row.current&&row.lease_until>now&&
          (taskScope===undefined||row.task_id===taskScope)&&(!row.worker_id||row.worker_id===body.worker_id) ?
          claimedReview(row,repository):null});
      }
      const byReceipt=()=>q(`${select} WHERE ${whereScope} AND receipt=? AND ${matchingOrigin("v.snapshot,'$.policy.policy_origin'")} ${currentPoolLease('v')}`,...args,body.receipt).first();
      let phase='receipt_lookup',eligibleSql;
      try {
      const row=await byReceipt();
      if (row) return claimBody(row);
      phase='expired_sweep';
      await q(`UPDATE verifier_reviews SET interrupted_at=?,interruption_reason='lease_expired',updated_at=?
        WHERE ${scope} AND id IN (SELECT id FROM verifier_reviews WHERE ${scope}
          AND state='active' AND lease_until<=? AND assigned_at IS NOT NULL AND interrupted_at IS NULL AND storage_wait_bytes IS NULL${onlyTask()}
          AND ${matchingOrigin("snapshot,'$.policy.policy_origin'")}
          ORDER BY lease_until,id LIMIT 16)`,now,now,...args,...args,now,...taskArgs).run();
      // A stopped/expired native review gets at most one fresh, independently
      // leased successor. Keep the original receipt and events as evidence.
      phase='recovery_list';
      const {results:recoverable}=await q(`${select} WHERE ${whereScope} AND v.state='active'
        AND v.policy_id IS NOT NULL AND v.diagnostic_request_id IS NULL AND v.cancelled_at IS NULL
        AND v.report_digest IS NULL AND v.lease_until<=? AND v.interrupted_at IS NOT NULL
        AND v.interruption_reason IN ('execution_stopped','lease_expired')${onlyTask('v.task_id')}
        AND ${matchingOrigin("v.snapshot,'$.policy.policy_origin'")}
        AND json_extract(v.snapshot,'$.recovery_of') IS NULL AND ${sourceCurrent}
        AND EXISTS (SELECT 1 FROM verifier_policies p WHERE p.owner_id=v.owner_id AND p.namespace=v.namespace
          AND p.repository=v.repository AND p.task_id=v.task_id AND p.id=v.policy_id AND p.expires_at>?)
        AND NOT EXISTS (SELECT 1 FROM verifier_reviews successor WHERE successor.owner_id=v.owner_id
          AND successor.namespace=v.namespace AND successor.repository=v.repository
          AND json_extract(successor.snapshot,'$.recovery_of')=v.id)
        ORDER BY v.updated_at,v.id LIMIT 4`,...args,now,...taskArgs,now).all();
      phase='recovery_enqueue';
      for (const prior of recoverable) {
        const snapshot=JSON.stringify({...JSON.parse(prior.snapshot),recovery_of:prior.id,
          previous_review_id:prior.id,trigger:'reverification'});
        await q(`INSERT INTO verifier_reviews (owner_id,namespace,repository,id,task_id,task_version,attempt_id,
          revision,policy_id,state,snapshot,updated_at,requested_at)
          SELECT v.owner_id,v.namespace,v.repository,?,v.task_id,v.task_version,v.attempt_id,v.revision,
            v.policy_id,'queued',?,?,? FROM verifier_reviews v WHERE ${whereScope} AND v.id=?
          AND v.state='active' AND v.lease_until<=? AND v.report_digest IS NULL AND ${sourceCurrent}
          AND NOT EXISTS (SELECT 1 FROM verifier_reviews other WHERE other.owner_id=v.owner_id AND other.namespace=v.namespace
            AND other.repository=v.repository AND other.task_id=v.task_id AND other.task_version=v.task_version
            AND other.attempt_id=v.attempt_id AND other.revision=v.revision AND other.cancelled_at IS NULL
            AND (other.state='queued' OR (other.state='active' AND (other.lease_until>? OR (other.storage_wait_bytes IS NOT NULL AND json_extract(other.snapshot,'$.policy.expires_at')>?)))))
          ON CONFLICT DO NOTHING`,crypto.randomUUID(),snapshot,now,now,...args,prior.id,now,now,now).run();
      }
      if(taskValidate) {
        phase='repair_list';
        const {results:repairs}=await q(`${select} WHERE ${whereScope} AND state='repair-required'
          AND policy_id IS NOT NULL AND ${sourceCurrent}${onlyTask('v.task_id')}
          AND ${matchingOrigin("v.snapshot,'$.policy.policy_origin'")}
          AND EXISTS (SELECT 1 FROM verifier_policies p WHERE p.owner_id=v.owner_id AND p.namespace=v.namespace
            AND p.repository=v.repository AND p.task_id=v.task_id AND p.id=v.policy_id AND p.expires_at>?
            AND json_extract(p.configuration,'$.max_repairs')>0)
          ORDER BY COALESCE(repair_checked_at,0),updated_at,id LIMIT 8`,...args,...taskArgs,now).all();
        phase='repair_continue';
        for(const repair of repairs) {
          const snapshot=JSON.parse(repair.snapshot);
          if(snapshot.published_binding) {
            const bind=snapshot.published_binding;
            if(prGrant?.task_id!==repair.task_id||prGrant.spec_version!==snapshot.spec_version||
              prGrant.lane_ruleset_id!==bind.lane_ruleset_id||!allowedVerifierContinuationPaths(prGrant.verifier_continuation_paths)) continue;
            const published=await q(`SELECT ${publishedCandidateBinding} AS binding FROM proposals p
              WHERE p.owner_id=? AND p.namespace=? AND p.task_id=? AND p.version=?`,owner,namespace,repair.task_id,repair.task_version).first();
            if(!snapshot.delivery_generation_id&&(!published?.binding||JSON.stringify(JSON.parse(published.binding))!==JSON.stringify(bind)))continue;
            // The publication binding picks the original protected head even
            // when this exact review is for a later, unpublished candidate.
          }
          if(automaticPoolTask!==undefined&&(typeof automaticPoolContinuationRecheck!=='function'||
            !await automaticPoolContinuationRecheck()))continue;
          const attempt=await taskOperation({db,owner,namespace,repository,access:'verifier',validate:taskValidate,
          projectAware:true,now,publishedVerifierRepair:snapshot.published_binding?{
            binding:snapshot.published_binding, paths:prGrant.verifier_continuation_paths,
            ...(snapshot.delivery_generation_id?{generation_grant:prGrant}:{})}:null,
          body:{op:'command',task_id:repair.task_id,expected_version:repair.task_version,operation_id:repair.id,
            action:{type:'continue_candidate',attempt_id:repair.attempt_id,revision:repair.revision}}});
          if(attempt.status===409) await q(`UPDATE verifier_reviews SET repair_checked_at=? WHERE ${scope} AND id=? AND report_digest=?`,
            now,...args,repair.id,repair.report_digest).run();
        }
      }
      phase='eligible_list';
      // D1 rejects the deeply correlated combined plan, even without reading rows.
      // Compute the exact purpose in its own plan before checking for a prior review.
      eligibleSql=`WITH eligible_purposes AS MATERIALIZED (
        SELECT p.task_id,p.engine,p.created_at,p.version,k.owner_id,k.namespace,k.repository,k.id AS policy_id,
          CASE
            WHEN json_type(p.engine,'$.delivery_generation_id')='text' THEN 'full'
            WHEN json_extract(k.configuration,'$.delivery_sequence') IN ('completion_first','pr_first')
              AND NOT ${publishedCurrentCandidate}
            THEN CASE json_extract(k.configuration,'$.delivery_sequence')
              WHEN 'completion_first' THEN 'completion' ELSE 'custody' END
            ELSE 'full' END AS purpose
        FROM verifier_policies k JOIN proposals p ON p.owner_id=k.owner_id AND p.namespace=k.namespace AND p.task_id=k.task_id
        WHERE k.owner_id=? AND k.namespace=? AND k.repository=? AND k.expires_at>?${onlyTask('k.task_id')}
          AND ${matchingOrigin("k.configuration,'$.policy_origin'")}
          AND json_extract(p.engine,'$.state')='verifying'
          AND (COALESCE(json_extract(k.configuration,'$.delivery_sequence'),'legacy')<>'pr_first' OR k.task_id=?)
      )
      SELECT e.task_id,e.engine FROM eligible_purposes e
      WHERE NOT EXISTS (SELECT 1 FROM verifier_reviews v WHERE v.owner_id=e.owner_id AND v.namespace=e.namespace
        AND v.repository=e.repository AND v.task_id=e.task_id AND v.task_version=e.version AND v.policy_id=e.policy_id
        AND ${reviewPurposeSQL('v')}=e.purpose)
      ORDER BY e.created_at,e.task_id LIMIT 8`;
      const {results:eligible}=await q(eligibleSql,...args,now,...taskArgs,prGrant?.task_id??null).all();
      phase='eligible_enroll';
      for(const item of eligible) {
        const attempt=JSON.parse(item.engine).attempts.at(-1);
        if (attempt?.candidate_revision) await verifierOperation({db,owner,namespace,repository,access:'scheduler',now,reviewDeliveryAccess,
          body:{op:'enroll',task_id:item.task_id,attempt_id:attempt.id,revision:attempt.candidate_revision}});
      }
      phase='queue_reservation';
      await q(`UPDATE verifier_reviews AS v SET state='active',receipt=?,worker_id=?,assigned_at=?,
        lease_until=MIN(?,COALESCE(json_extract(snapshot,'$.policy.expires_at'),?)),updated_at=?
        WHERE ${whereScope} AND state='queued' AND cancelled_at IS NULL AND ${sourceCurrent}
        AND (SELECT COUNT(*) FROM verifier_reviews r WHERE r.owner_id=v.owner_id AND r.namespace=v.namespace
          AND r.repository=v.repository AND r.state='active' AND r.lease_until>?)<2
        AND NOT EXISTS (SELECT 1 FROM verifier_reviews r WHERE r.owner_id=v.owner_id AND r.namespace=v.namespace
          AND r.repository=v.repository AND r.receipt=?)
        AND id=(SELECT q.id FROM verifier_reviews q JOIN proposals p ON p.owner_id=q.owner_id
          AND p.namespace=q.namespace AND p.task_id=q.task_id AND p.version=q.task_version
          WHERE q.owner_id=v.owner_id AND q.namespace=v.namespace AND q.repository=v.repository AND q.state='queued' AND q.cancelled_at IS NULL${onlyTask('q.task_id')}
          AND ${matchingOrigin("q.snapshot,'$.policy.policy_origin'")} ${currentPoolLease('q')}
          AND (${reviewPurposeSQL('q')}<>'custody' OR (?=1 AND q.task_id=?))
          AND (${reviewPurposeSQL('q')}<>'completion' OR ?=1)
          AND (json_type(q.snapshot,'$.published_binding') IS NULL OR ?=1)
          AND (json_extract(q.snapshot,'$.delivery_generation_id') IS NULL OR (?=1 AND q.task_id=?))
          AND (q.policy_id IS NULL OR EXISTS (SELECT 1 FROM verifier_policies k WHERE k.owner_id=q.owner_id
            AND k.namespace=q.namespace AND k.repository=q.repository AND k.task_id=q.task_id AND k.id=q.policy_id AND k.expires_at>?))
          ORDER BY q.updated_at,q.id LIMIT 1)`,body.receipt,body.worker_id??null,now,now+leaseMs,now+leaseMs,now,...args,now,body.receipt,...taskArgs,
        body.supports_custody===true&&body.worker_id?1:0,prGrant?.task_id??null,
        body.supports_completion_review===true&&body.worker_id?1:0,body.supports_staged_reviews===true&&body.worker_id?1:0,
        body.supports_delivery_generations===true&&body.worker_id?1:0,prGrant?.task_id??null,now).run();
      phase='claim_readback';
      return claimBody(await byReceipt());
      } catch(error) {
        const failure=claimStorageFailure(error,phase);
        if (phase==='eligible_list'&&failure.body.storage_class==='unclassified'&&
            body.diagnose_eligible_storage===true&&body.worker_id&&prGrant&&taskScope===undefined) {
          failure.body.probe_phase=await diagnoseEligibleStorage(q,args,now,eligibleSql,prGrant.task_id);
        }
        return failure;
      }
    }
    case 'report': {
      if (access!=='worker') return fail(403,'Independent verifier worker access required');
      if (!uuid(body.receipt)||!uuid(body.id)) return fail(400,'Exact review and claim receipt required');
      const read=()=>q(`${select} WHERE ${whereScope} AND id=? AND receipt=?`,...args,body.id,body.receipt).first();
      const row=await read();
      if (!row) return fail(404,'Verifier claim not found');
      if (!row.current) return fail(409,'Task advanced while verification was running');
      const snapshot=JSON.parse(row.snapshot);
      if(snapshot.delivery_generation_id&&(!row.worker_id||row.worker_id!==body.worker_id))
        return fail(409,'The exact generation Verifier worker is required');
      const report=validatedReport(body.report,snapshot);
      if (!report) return fail(400,'Exact independent report with all criteria and supporting evidence required');
      const payload=JSON.stringify({...report,criteria:redactFindings(report.criteria,'finding'),
        ...(Array.isArray(report.nonblocking_findings)?{nonblocking_findings:redactFindings(report.nonblocking_findings,'summary')}:{})});
      const digest=await sha256(payload);
      if (row.report_digest===digest ||
          (row.report_digest && row.report_digest===await sha256(JSON.stringify(report)))) return ok({review:publicReview(row,now)});
      if (row.state!=='active'||row.lease_until<=now) return fail(409,'Verifier claim is expired or already resolved');
      await q(`UPDATE verifier_reviews AS v SET state=?,report=?,report_digest=?,updated_at=?,completed_at=? WHERE ${whereScope}
        AND id=? AND receipt=? AND state='active' AND lease_until>? AND ${sourceCurrent} ${currentPoolLease('v')}
        AND NOT EXISTS (SELECT 1 FROM verifier_run_events e WHERE e.owner_id=v.owner_id AND e.namespace=v.namespace
          AND e.repository=v.repository AND e.review_id=v.id AND e.kind='candidate_validated' AND json_extract(e.payload,'$.tree')<>?)
        AND ((? <> 'custody-sealed' AND json_extract(v.snapshot,'$.delivery_generation_id') IS NULL) OR EXISTS (SELECT 1 FROM verifier_run_events e WHERE e.owner_id=v.owner_id
          AND e.namespace=v.namespace AND e.repository=v.repository AND e.review_id=v.id
          AND e.kind='candidate_validated' AND json_extract(e.payload,'$.tree')=?))`,
        report.outcome==='custody-sealed'?'passed':report.outcome,payload,digest,now,now,...args,body.id,body.receipt,now,
        report.tree,report.outcome,report.tree).run();
      const saved=await read();
      return saved?.report_digest===digest&&saved.current ? ok({review:publicReview(saved,now)}) :
        fail(409,'Task, candidate tree, or verifier claim changed');
    }
    default: return fail(400,'Unknown Verifier operation');
  }
}

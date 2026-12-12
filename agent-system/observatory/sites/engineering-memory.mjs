import { isRevision } from './github.mjs';
import { sha256 } from './task-telemetry.mjs';
import { executionText } from './execution-ci-evidence.mjs';

export const engineeringMemoryPath = '/api/engineering-memory/v1';
const day = 86_400_000;
const observationLimit = 40;
const boundedScope = 'application_id=? AND owner_id=? AND namespace=? AND repository=?';
const stateNames = new Set(['proposed','corroborated','superseded','revoked','expired','deleted']);
const idPattern = /^[a-z0-9_-]{1,100}$/i;
const lessonPattern = /^lesson_[0-9a-f]{32}$/;
const { stringify, parse } = JSON;
const argsFor = scope => [scope?.application_id, scope?.owner, scope?.namespace, scope?.repository];
const scopeOK = scope => argsFor(scope).every(arg => typeof arg === 'string' && arg.length > 0 && arg.length <= 200);
const queryDB = db => (sql, ...args) => db.prepare(sql).bind(...args);
const iso = milliseconds => milliseconds == null ? null : new Date(milliseconds).toISOString();
const reply = (status, body) => ({status,body});
const error = (status, message) => reply(status,{error:message});
const clean = (value, limit) => executionText(value, limit);
const stateOf = (row, now) => ['proposed','corroborated'].includes(row.status) && row.expires_at != null && row.expires_at <= now
  ? 'expired' : row.status;

function getLesson(db, args, id) {
  return queryDB(db)('SELECT * FROM engineering_lessons WHERE ' + boundedScope + ' AND id=?', ...args,id).first();
}

async function observationMap(db, args, ids) {
  if (!ids.length) return new Map();
  const {results} = await queryDB(db)([
    'SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY lesson_id ORDER BY observed_at DESC, review_id) AS pos',
    'FROM engineering_lesson_observations WHERE ' + boundedScope,
    'AND lesson_id IN (SELECT value FROM json_each(?))) WHERE pos<=? ORDER BY lesson_id,pos',
  ].join(' '), ...args,stringify(ids),observationLimit).all();
  const byLesson = new Map();
  for (const row of results) {
    const items = byLesson.get(row.lesson_id) ?? [];
    items.push({...parse(row.payload), observed_at:iso(row.observed_at)});
    byLesson.set(row.lesson_id,items);
  }
  return byLesson;
}

function projectLesson(row, evidence, now) {
  const {id, version, repository, signature, project_id, superseded_by} = row;
  const status = stateOf(row,now);
  const payload=parse(row.payload);
  if (payload.origin_review_id && !payload.supersedes && !Object.hasOwn(payload,'suggested_resolution')) {
    payload.suggested_resolution=payload.resolution ?? null;
    payload.resolution=null;
  }
  const sources = payload.source ? [...evidence,payload.source] : evidence;
  const applicability=parse(row.applicability);
  const contradictions = row.last_validated_at == null ? [] : evidence.filter(item =>
    item.kind === 'failure' && Date.parse(item.observed_at) > row.last_validated_at);
  return {id,version,repository,signature,project_id,status,
    ...payload,...(row.status!=='deleted'?{component:payload.component ?? applicability.component ?? null}:{}),
    applicability,contraindications:parse(row.contraindications),
    created_at:iso(row.created_at),last_validated_at:iso(row.last_validated_at),expires_at:iso(row.expires_at),
    superseded_by,evidence:sources,contradictions,confidence:row.status==='deleted'?null:
      contradictions.length?'conflicting_observation':row.last_validated_at!=null?'resolution_observed':payload.source?'reported':'unverified'};
}

const words = value => new Set(value.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []);
const relatedTerms=[
  ['database','postgres','postgresql','sql','mysql','sqlite','connectionpool'],
  ['authorization','permission','permissions','denied','unauthorized','forbidden','credential','credentials'],
  ['capacity','contention','quota','saturation','exhaustion','throttled','throttling'],
  ['timeout','timed','deadline','hang','hung'],
  ['installation','install','dependency','dependencies','package','registry'],
  ['checkout','commit','revision','worktree','branch'],
];
const relatedSignals = tokens => relatedTerms.filter(group=>group.some(term=>tokens.has(term)));
const exactScopeFields = ['runtime','task_type','component'];
function applies(lesson, match) {
  if (lesson.contradictions.length) return false;
  const {dependencies = {}, ...fields} = lesson.applicability;
  return Object.entries(fields).every(([key,value]) => match[key] === value) &&
    Object.entries(dependencies).every(([key,value]) => Object.hasOwn(match.dependencies ?? {},key) && match.dependencies[key] === value) &&
    !lesson.contraindications.some(condition =>
      condition.key === 'dependency' ? match.dependencies?.[condition.name] === condition.value :
        match[condition.key] === condition.value);
}

export async function searchEngineeringLessons({db,scope,query = '',match = {},limit = 12,now = Date.now(),status,browse = false,projectOnly = false}) {
  if (!scopeOK(scope)) throw new Error('Engineering Memory scope required');
  const args = argsFor(scope);
  limit = Math.max(1,Math.min(Number.isSafeInteger(limit)?limit:12,40));
  const terms = words(clean(query,240));
  const concepts=relatedSignals(terms);
  const live = "status='corroborated' AND (expires_at IS NULL OR expires_at>?)";
  const condition = !browse ? live : status === 'expired'
    ? "status IN ('proposed','corroborated') AND expires_at<=?"
    : status === 'proposed' || status === 'corroborated'
      ? 'status=? AND (expires_at IS NULL OR expires_at>?)'
      : status ? 'status=?' : "status<>'deleted'";
  const states = !browse || status==='expired' ? [now] : status ? ['proposed','corroborated'].includes(status)?[status,now]:[status] : [];
  const filterSignature = typeof match.signature === 'string' && match.signature ? match.signature.slice(0,180) : '';
  const {results} = await queryDB(db)([
    'SELECT * FROM engineering_lessons WHERE ' + boundedScope + ' AND ' + condition +
      (projectOnly ? ' AND project_id IS ?' : ''),
    'ORDER BY CASE WHEN signature=? THEN 0 ELSE 1 END,',
    'CASE WHEN project_id=? THEN 0 ELSE 1 END, COALESCE(last_validated_at,created_at) DESC,id LIMIT 129',
  ].join(' '), ...args,...states,...(projectOnly?[match.project_id ?? null]:[]),filterSignature,match.project_id ?? null).all();
  const observations = await observationMap(db,args,results.slice(0,128).filter(row=>row.status!=='deleted').map(row=>row.id));
  const rows = results.slice(0,128).map(row=>projectLesson(row,observations.get(row.id) ?? [],now));
  const lessons = rows.flatMap(lesson => {
    if (!browse && !applies(lesson,match)) return [];
    const exact = filterSignature && filterSignature === lesson.signature;
    if (!browse && !exact && !terms.size) return [];
    const searchable = words([lesson.signature,lesson.component,...(lesson.symptoms ?? []),lesson.resolution,lesson.suggested_resolution].filter(Boolean).join(' '));
    const overlap = [...terms].filter(term=>searchable.has(term)).length;
    const related=concepts.filter(group=>group.some(term=>searchable.has(term))).length;
    if (!exact && (terms.size > 0 || filterSignature) && !overlap && !related) return [];
    const score = Number(Boolean(exact)) * 20 + overlap * 3 + related +
      Number(Boolean(match.project_id && match.project_id===lesson.project_id)) +
      Number(Boolean(match.component && match.component===lesson.component));
    return [{...lesson, applicability_note: browse ?
      'Review the recorded environment and supporting observations.' : 'Compare the prior environment and independent evidence with the current failure.',
      score}];
  }).sort((a,b)=>b.score-a.score);
  return {lessons:lessons.slice(0,limit).map(({score,...lesson})=>lesson),
    coverage:{scanned:rows.length,truncated:results.length>128 || lessons.length>limit, mode:browse?'history':'applicable'}};
}

function sourceReview(db, scope, id) {
  if (typeof id !== 'string' || !idPattern.test(id)) return null;
  return queryDB(db)([
    'SELECT v.*,p.project_id FROM verifier_reviews v JOIN proposals p',
    'ON p.owner_id=v.owner_id AND p.namespace=v.namespace AND p.task_id=v.task_id',
    'WHERE v.owner_id=? AND v.namespace=? AND v.repository=? AND v.id=? AND v.cancelled_at IS NULL AND v.report_digest IS NOT NULL',
  ].join(' '),scope.owner,scope.namespace,scope.repository,id).first();
}

function lessonSource(review) {
  if (!review || !['repair-required','passed'].includes(review.state) || !isRevision(review.revision)) return null;
  try {
    const report = parse(review.report);
    const snapshot = parse(review.snapshot);
    if (!isRevision(report?.tree) || !Array.isArray(report.criteria) ||
        !report.criteria.every(item=>typeof item?.id==='string') || !snapshot || typeof snapshot!=='object') return null;
    return (snapshot.purpose??'full')==='full'?{...review,report,snapshot}:null;
  } catch { return null; }
}

function validRepairPair(failed, passed) {
  return passed?.state==='passed' && failed.state==='repair-required' &&
    !failed.diagnostic_request_id && !passed.diagnostic_request_id &&
    passed.snapshot.previous_review_id===failed.id && passed.task_id===failed.task_id &&
    Number.isSafeInteger(failed.snapshot.spec_version) && failed.snapshot.spec_version>0 &&
    passed.snapshot.spec_version===failed.snapshot.spec_version &&
    Boolean(passed.attempt_id && failed.attempt_id) && passed.attempt_id!==failed.attempt_id && passed.revision!==failed.revision &&
    passed.report.tree!==failed.report.tree && passed.updated_at>=failed.updated_at &&
    failed.report.criteria.some(item=>item.status==='failed') && failed.report.criteria.filter(item=>item.status==='failed').every(item=>
      passed.report.criteria.some(verified=>verified.id===item.id && verified.status==='passed'));
}

function signatureFor(criteria) {
  return criteria.filter(item=>item.status==='failed').map(item=>
    clean(String(item.id),80) + ' ' + clean(item.finding,220).toLowerCase().replace(/\b\d+\b/g,'#').replace(/\s+/g,' '))
    .sort().join(' | ').slice(0,180).trim();
}

function refFor(review, kind) {
  return {kind,id:review.id,task_id:review.task_id,attempt_id:review.attempt_id,revision:review.revision,
    href:'#verifier/run/' + encodeURIComponent(review.id), report_digest:review.report_digest,
    findings:review.report.criteria.filter(item=>kind==='verification'?item.status==='passed':item.status==='failed').slice(0,12)
      .map(item=>({id:item.id,observation:clean(item.finding,300),suggested_resolution:clean(item.repair,300) || null}))};
}

async function rememberReview(db,args,id,review,kind) {
  return queryDB(db)([
    'INSERT OR IGNORE INTO engineering_lesson_observations',
    '(application_id,owner_id,namespace,repository,lesson_id,review_id,kind,payload,observed_at)',
    'SELECT application_id,owner_id,namespace,repository,id,?,?,?,? FROM engineering_lessons',
    'WHERE ' + boundedScope + " AND id=? AND status IN ('proposed','corroborated')",
    'AND (SELECT COUNT(*) FROM engineering_lesson_observations AS o WHERE o.application_id=engineering_lessons.application_id',
    'AND o.owner_id=engineering_lessons.owner_id AND o.namespace=engineering_lessons.namespace AND o.repository=engineering_lessons.repository',
    'AND o.lesson_id=engineering_lessons.id)<128',
  ].join(' '),review.id,kind,stringify(refFor(review,kind)),review.updated_at,...args,id).run();
}

async function propose(db,scope,failed,passed,now) {
  const args = argsFor(scope);
  const signature = failed?.state==='repair-required' ? signatureFor(failed.report.criteria) : '';
  if (!signature || (passed && !validRepairPair(failed,passed))) return error(409,'Linked independent repair evidence is required');
  const id = 'lesson_' + (await sha256(stringify([scope.repository,failed.project_id ?? failed.task_id,signature]))).slice(0,32);
  const findings = failed.report.criteria.filter(item=>item.status==='failed');
  const payload = stringify({component:null, symptoms:findings.slice(0,12).map(item=>clean(item.finding,360)),cause:null,
    resolution:null,suggested_resolution:findings.map(item=>clean(item.repair,260)).filter(Boolean).join('\n').slice(0,1200) || null,
    origin_review_id:failed.id, retention:'proposed_90_days_or_until_owner_action'});
  const q = queryDB(db);
  await q([
    'INSERT OR IGNORE INTO engineering_lessons (application_id,owner_id,namespace,repository,id,status,signature,project_id,payload,created_at,expires_at)',
    "SELECT ?,?,?,?,?,'proposed',?,?,?,?,? WHERE (SELECT COUNT(*) FROM engineering_lessons WHERE " + boundedScope + ')<2000',
  ].join(' '),...args,id,signature,failed.project_id,payload,now,now+90*day,...args).run();
  const existing = await getLesson(db,args,id);
  if (!existing) return error(409,'Engineering Memory reached its scoped retention limit');
  if (existing.status==='deleted') return error(410,'Lesson was deleted');
  await rememberReview(db,args,id,failed,'failure');
  if (passed && ['proposed','corroborated'].includes(existing.status)) await corroborate(db,scope,existing,failed,passed);
  return detail(db,args,id,now);
}

// These sources can record an observation without supplying a proposed fix
// or independent corroboration. Only the Verifier path can corroborate it.
export async function proposeDevelopmentObservation(q,scope,note,now) {
  const args=argsFor(scope);
  const id='lesson_'+(await sha256(stringify([scope.repository,'development-note',note.id]))).slice(0,32);
  const payload=stringify({knowledge_type:note.source==='agent'?'engineering_decision':note.source==='task'?'infrastructure':'delivery',
    symptoms:[note.title],description:note.source==='agent'?note.detail:null,cause:null,resolution:null,
    source:{id:note.id,kind:'Development note',task_id:note.task_id,href:'#tasks/'+encodeURIComponent(note.task_id),
      revision:note.revision,observed_at:iso(note.observed_at)}});
  await q('INSERT OR IGNORE INTO engineering_lessons (application_id,owner_id,namespace,repository,id,status,payload,created_at,expires_at) '+
    "SELECT ?,?,?,?,?,'proposed',?,?,? WHERE (SELECT COUNT(*) FROM engineering_lessons WHERE "+boundedScope+')<2000',
  ...args,id,payload,note.observed_at,now+90*day,...args).run();
  const stored=await q("SELECT id FROM engineering_lessons WHERE "+boundedScope+" AND id=? AND status<>'deleted'",...args,id).first();
  return stored?.id ?? null;
}

export async function captureEngineeringReview({db,scope,id,now}) {
  const review=lessonSource(await sourceReview(db,scope,id));
  if (!review) return null;
  const failed=review.state==='repair-required' ? review :
    lessonSource(await sourceReview(db,scope,review.snapshot.previous_review_id));
  if (!failed || review.state==='passed' && !validRepairPair(failed,review)) return null;
  const result=await propose(db,scope,failed,review.state==='passed'?review:null,now);
  if (result.status===409 && signatureFor(failed.report.criteria)) throw Error('Engineering Memory retention limit');
  const failedIds=new Set(failed.report.criteria.filter(item=>item.status==='failed').map(item=>item.id));
  const findings=review.report.criteria.filter(item=>failedIds.has(item.id));
  return {review,lessonId:result.body.lesson?.id ?? null,
    detail:findings.map(item=>clean(item.finding,300)).filter(Boolean).join('\n').slice(0,1200)};
}

async function corroborate(db,scope,row,failed,passed,overrides) {
  const args=argsFor(scope);
  if (!validRepairPair(failed,passed) || row.last_validated_at!==null && passed.updated_at<=row.last_validated_at) return false;
  const q=queryDB(db);
  const payload = parse(row.payload);
  // Independent passing evidence establishes the change in behavior. It
  // cannot establish an owner-authored explanation or proposed patch.
  if (payload.supersedes) {
    await rememberReview(db,args,row.id,passed,'verification');
    return false;
  }
  const evidence = await rememberReview(db,args,row.id,passed,'verification');
  if (evidence.meta?.changes===0) {
    const existing = await q('SELECT 1 FROM engineering_lesson_observations WHERE ' + boundedScope + ' AND lesson_id=? AND review_id=?',
      ...args,row.id,passed.id).first();
    if (!existing) return false;
  }
  const settings = overrides ?? {applicability:row.applicability,contraindications:row.contraindications,
    expires_at:row.status==='proposed'?null:row.expires_at};
  const updated = await q([
    "UPDATE engineering_lessons SET status='corroborated',last_validated_at=?, payload=?,",
    'applicability=?, contraindications=?, expires_at=?,version=version+1 WHERE ' + boundedScope,
    "AND id=? AND version=? AND status IN ('proposed','corroborated') RETURNING id",
  ].join(' '),passed.updated_at,stringify({...payload,retention:'until_revoked_superseded_or_configured_expiration'}),
  settings.applicability,settings.contraindications,settings.expires_at,...args,row.id,row.version).first();
  return Boolean(updated);
}

async function detail(db,args,id,now) {
  const row=await getLesson(db,args,id);
  if (!row) return error(404,'Engineering lesson not found');
  const observations=await observationMap(db,args,[id]);
  return reply(200,{lesson:projectLesson(row,observations.get(id) ?? [],now)});
}

function ownerConditions(body, row, now) {
  const conditions=body.applicability ?? parse(row.applicability);
  if (!conditions || typeof conditions!=='object' || Array.isArray(conditions) ||
      Object.keys(conditions).some(key=>![...exactScopeFields,'dependencies'].includes(key))) return null;
  const str=value=>typeof value==='string' && value.length>0 && value===clean(value,120);
  if (exactScopeFields.some(key=>Object.hasOwn(conditions,key) && !str(conditions[key]))) return null;
  const dependencies=conditions.dependencies ?? {};
  if (!dependencies || typeof dependencies!=='object' || Array.isArray(dependencies) ||
      Object.keys(dependencies).length>12 || Object.entries(dependencies).some(([key,value])=>!str(key)||!str(value))) return null;
  const contraindications=body.contraindications ?? parse(row.contraindications);
  if (!Array.isArray(contraindications) || contraindications.length>12 || contraindications.some(item=>
    !item || ![...exactScopeFields,'dependency'].includes(item.key) || !str(item.value) ||
    (item.key==='dependency' && !str(item.name)) || Object.keys(item).some(key=>!['key','name','value'].includes(key)))) return null;
  const until=body.expires_at === undefined ? row.expires_at : body.expires_at;
  const expiry=until === null ? null : typeof until==='string' ? Date.parse(until) : until;
  if (expiry!==null && (!Number.isSafeInteger(expiry)||expiry<=now||expiry>now+3650*day)) return null;
  return {applicability:stringify(conditions),contraindications:stringify(contraindications),expires_at:expiry};
}

export async function engineeringMemoryOperation({db,scope,body,now=Date.now()}) {
  if (!scopeOK(scope)) return error(403,'Engineering Memory owner scope required');
  if (!body || typeof body!=='object' || Array.isArray(body)) return error(400,'Engineering Memory operation required');
  const args=argsFor(scope), q=queryDB(db);
  const {op,id,expected_version}=body;
  if (op==='list_lessons') {
    if ((body.status!==undefined && !stateNames.has(body.status)) ||
        (body.q!==undefined && (typeof body.q!=='string'||body.q.length>240))) return error(400,'Invalid lesson query');
    return reply(200,await searchEngineeringLessons({db,scope,query:body.q,status:body.status,limit:body.limit,browse:true,now}));
  }
  if (op==='propose_lesson') {
    const failed=lessonSource(await sourceReview(db,scope,body.failure_review_id));
    const passed=lessonSource(await sourceReview(db,scope,body.success_review_id));
    if (!failed || (body.success_review_id!==undefined && !passed)) return error(404,'Independent review evidence unavailable');
    return propose(db,scope,failed,passed,now);
  }
  if (!lessonPattern.test(id ?? '')) return error(400,'Lesson identity required');
  if (op==='get_lesson') return detail(db,args,id,now);
  if (!['review_lesson','correct_lesson','revoke_lesson','delete_lesson','feedback'].includes(op) || !Number.isSafeInteger(expected_version))
    return error(400,'Engineering Memory operation and expected version required');
  const row=await getLesson(db,args,id);
  if (!row) return error(404,'Engineering lesson not found');
  if (row.version!==expected_version) return error(409,'Lesson version changed');
  if (row.status==='deleted') return error(410,'Lesson was deleted');
  if (op==='correct_lesson') {
    const original=parse(row.payload);
    const receipt=lessonSource(await sourceReview(db,scope,original.origin_review_id));
    const key=body.operation_id;
    const cause=clean(body.cause,500);
    const resolution=clean(body.resolution,1200);
    if (!idPattern.test(key ?? '') || !receipt || !resolution || resolution==='[withheld untrusted content]') {
      return error(400,'Correction requires an operation identity, resolution and original review evidence');
    }
    const replacement='lesson_' + (await sha256(stringify([scope.repository,'correction',id,key]))).slice(0,32);
    const content=stringify({...original,cause:cause||null,resolution,supersedes:id,
      retention:'proposed_90_days_or_until_owner_action'});
    await q([
      'INSERT OR IGNORE INTO engineering_lessons (application_id,owner_id,namespace,repository,id,status,signature,project_id,payload,',
      'applicability,contraindications,created_at,expires_at)',
      "SELECT application_id,owner_id,namespace,repository,?,'proposed',signature,project_id,?,applicability,contraindications,?,?",
      'FROM engineering_lessons WHERE ' + boundedScope + " AND id=? AND version=? AND status<>'deleted'",
      'AND (SELECT COUNT(*) FROM engineering_lessons WHERE ' + boundedScope + ')<2000',
    ].join(' '),replacement,content,now,now+90*day,...args,id,expected_version,...args).run();
    const correction=await getLesson(db,args,replacement);
    if (!correction || correction.status==='deleted' || correction.payload!==content) return error(409,'Correction source or operation identity changed');
    await rememberReview(db,args,replacement,receipt,'failure');
    return detail(db,args,replacement,now);
  }
  const predicate=boundedScope + ' AND id=? AND version=?';
  const target=[...args,id,expected_version];
  let updated;
  if (op==='feedback') {
    if (!['helpful','not_helpful','inapplicable'].includes(body.rating)) return error(400,'Invalid lesson feedback');
    const note=clean(body.note,240) || null;
    const key=idPattern.test(body.operation_id ?? '')?body.operation_id:crypto.randomUUID();
    await q([
      'INSERT OR IGNORE INTO engineering_lesson_feedback (application_id,owner_id,namespace,repository,lesson_id,id,rating,note,created_at)',
      'SELECT application_id,owner_id,namespace,repository,id,?,?,?,? FROM engineering_lessons WHERE ' + predicate,
      'AND (SELECT COUNT(*) FROM engineering_lesson_feedback AS f WHERE f.application_id=engineering_lessons.application_id',
      'AND f.owner_id=engineering_lessons.owner_id AND f.namespace=engineering_lessons.namespace AND f.repository=engineering_lessons.repository',
      'AND f.lesson_id=engineering_lessons.id)<128',
    ].join(' '),key,body.rating,note,now,...target).run();
    const receipt=await q('SELECT rating,note FROM engineering_lesson_feedback WHERE ' + boundedScope + ' AND lesson_id=? AND id=?',...args,id,key).first();
    return receipt?.rating===body.rating && receipt.note===note ? reply(200,{recorded:true}) : error(409,'Feedback limit or lesson version changed');
  }
  if (op==='delete_lesson') {
    updated=await q("UPDATE engineering_lessons SET status='deleted',signature=NULL,project_id=NULL,payload='{}',applicability='{}',contraindications='[]',last_validated_at=NULL,expires_at=NULL,version=version+1 WHERE " +
      predicate + ' RETURNING id',...target).first();
  } else if (op==='revoke_lesson') {
    updated=await q("UPDATE engineering_lessons SET status='revoked',version=version+1 WHERE " + predicate + ' RETURNING id',...target).first();
  } else if (!['proposed','corroborated'].includes(row.status)) {
    return error(409,'This lesson can only be revoked or deleted');
  } else if (body.replacement_id !== undefined) {
    const replacement=body.replacement_id;
    if (!lessonPattern.test(replacement) || replacement===id) return error(400,'A different replacement lesson is required');
    updated=await q("UPDATE engineering_lessons SET status='superseded',superseded_by=?,version=version+1 WHERE " + predicate +
      " AND EXISTS (SELECT 1 FROM engineering_lessons WHERE " + boundedScope +
      " AND id=? AND status IN ('proposed','corroborated') AND (expires_at IS NULL OR expires_at>?)) RETURNING id",
    replacement,...target,...args,replacement,now).first();
  } else {
    const settings=ownerConditions(body,row,now);
    if (!settings) return error(400,'Invalid applicability or retention');
    if (body.success_review_id !== undefined) {
      const failed=lessonSource(await sourceReview(db,scope,parse(row.payload).origin_review_id));
      const passed=lessonSource(await sourceReview(db,scope,body.success_review_id));
      if (!failed || !passed || row.status!=='proposed' || !validRepairPair(failed,passed)) return error(409,'Independent repair lineage unavailable');
      updated=await corroborate(db,scope,row,failed,passed,{...settings,expires_at:body.expires_at===undefined?null:settings.expires_at});
    } else {
      updated=await q('UPDATE engineering_lessons SET applicability=?,contraindications=?,expires_at=?,version=version+1 WHERE ' +
        predicate + ' RETURNING id',settings.applicability,settings.contraindications,settings.expires_at,...target).first();
    }
  }
  return updated ? detail(db,args,id,now) : error(409,'Lesson, evidence or replacement changed');
}

// Canonical reports are the durable source. This bounded reconciliation can be rerun after
// interrupted analysis and never calls a model or changes verification state.
export async function reconcileEngineeringLessons({db,scope,now=Date.now(),taskId=null}) {
  if (!scopeOK(scope)) throw new Error('Engineering Memory scope required');
  const q=queryDB(db);
  const {results}=await q([
    'SELECT v.id,v.state,v.task_id,json_extract(v.snapshot,' + "'$.previous_review_id'" + ') AS previous_review_id',
    'FROM verifier_reviews v WHERE v.owner_id=? AND v.namespace=? AND v.repository=? AND v.report_digest IS NOT NULL',
    "AND v.cancelled_at IS NULL AND (? IS NULL OR v.task_id=?) AND v.updated_at>=? AND (v.state='repair-required' OR",
    "(v.state='passed' AND json_extract(v.snapshot,'$.previous_review_id') IS NOT NULL)) ORDER BY v.updated_at DESC,v.id LIMIT 20",
  ].join(' '),scope.owner,scope.namespace,scope.repository,taskId,taskId,now-90*day).all();
  const failures=new Map();
  const pairs=[];
  for (const source of results) {
    const observed=lessonSource(await sourceReview(db,scope,source.id));
    if (!observed) continue;
    if (source.state==='passed') {
      const prior=lessonSource(await sourceReview(db,scope,source.previous_review_id));
      if (prior && validRepairPair(prior,observed)) pairs.push([prior,observed]);
    } else {
      const key=source.task_id+':'+signatureFor(observed.report.criteria);
      const group=failures.get(key) ?? [];
      group.push(observed);
      failures.set(key,group);
    }
  }
  for (const [failed,passed] of pairs.reverse()) await propose(db,scope,failed,passed,now);
  for (const group of failures.values()) {
    if (new Set(group.map(item=>item.attempt_id)).size>=2) {
      for (const failed of group.reverse()) await propose(db,scope,failed,null,now);
    }
  }
}

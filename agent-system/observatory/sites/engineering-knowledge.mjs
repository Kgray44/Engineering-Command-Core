import { taskDevelopmentNotes } from '../development-notes.mjs';
import { isRevision } from './github.mjs';
import { executionText } from './execution-ci-evidence.mjs';
import { captureEngineeringReview, proposeDevelopmentObservation } from './engineering-memory.mjs';

const scopeSQL = 'application_id=? AND owner_id=? AND namespace=? AND repository=?';
const scoped = scope => [scope.application_id, scope.owner, scope.namespace, scope.repository];
const query = db => (sql, ...args) => db.prepare(sql).bind(...args);
const pageSize = 4;
const retryDelay = 15_000;
const leaseDuration = 30_000;
const day = 86_400_000;
const safeID = /^[a-z0-9:_-]{1,160}$/i;
const iso = time => time == null ? null : new Date(time).toISOString();
const bindPartition = scope => [scope.owner, scope.namespace, scope.repository];

const sources = {
  reviews: {
    history: true,
    sql: "SELECT rowid AS sequence,id FROM verifier_reviews WHERE owner_id=? AND namespace=? AND repository=? AND rowid>? AND report_digest IS NOT NULL ORDER BY rowid LIMIT ?",
    process: captureReview,
  },
  verifier: {
    sql: "SELECT sequence,review_id AS id FROM verifier_run_events WHERE owner_id=? AND namespace=? AND repository=? AND sequence>? AND kind='finalized' ORDER BY sequence LIMIT ?",
    process: captureReview,
  },
  tasks: {
    sql: "SELECT e.rowid AS sequence,e.task_id,e.operation_id,e.event FROM task_engine_events e JOIN proposals p ON p.owner_id=e.owner_id AND p.namespace=e.namespace AND p.task_id=e.task_id WHERE e.owner_id=? AND e.namespace=? AND json_extract(p.record,'$.repository')=? AND e.rowid>? ORDER BY e.rowid LIMIT ?",
    process: captureTaskEvent,
  },
  integration: {
    sql: "SELECT e.rowid AS sequence,r.task_id,e.operation_id,e.event FROM integration_events e JOIN integration_runs r ON r.owner_id=e.owner_id AND r.namespace=e.namespace AND r.id=e.integration_id WHERE e.owner_id=? AND e.namespace=? AND json_extract(r.record,'$.repository')=? AND e.rowid>? ORDER BY e.rowid LIMIT ?",
    process: captureIntegrationEvent,
  },
  notes_history: {
    history: true,
    pageSize: 1,
    sql: "SELECT rowid AS sequence,task_id,payload FROM task_telemetry WHERE owner_id=? AND namespace=? AND json_extract(payload,'$.repository')=? AND rowid>? ORDER BY rowid LIMIT ?",
    process: captureTelemetry,
  },
  notes: {
    pageSize: 1,
    sql: "SELECT e.sequence,e.task_id,t.payload FROM engineering_telemetry_changes e JOIN task_telemetry t ON t.owner_id=e.owner_id AND t.namespace=e.namespace AND t.task_id=e.task_id WHERE e.owner_id=? AND e.namespace=? AND json_extract(t.payload,'$.repository')=? AND e.sequence>? ORDER BY e.sequence LIMIT ?",
    process: captureTelemetry,
  },
};

const taskEvents = {
  accept: ['decision','Owner accepted the candidate'],
  addendum: ['decision','Owner supplied a Task addendum'],
  append_addendum: ['decision','Owner supplied a Task addendum'],
  reject: ['finding','Owner requested a correction'],
  recover_worker_candidate: ['finding','Execution recovered an existing candidate'],
  lease_expired: ['warning','Execution lease expired'],
  attempt_time_limit_reached: ['warning','Execution reached its time limit'],
  failed: ['warning','Implementation attempt reported failure'],
};
const integrationReasons = {
  ci_failure: 'Required checks failed',
  ci_infrastructure: 'GitHub reported a CI infrastructure failure',
  merge_request_failed: 'The protected merge request failed',
  acceptance_changed: 'Task acceptance changed during delivery',
};

async function saveNote(q, scope, note, now, propose = false) {
  if (typeof note.id!=='string' || !safeID.test(note.id) || typeof note.task_id!=='string' ||
      !safeID.test(note.task_id) || !Number.isFinite(note.observed_at)) return;
  if (propose) note.lesson_id = await proposeDevelopmentObservation(q,scope,note,now);
  const document = { ...note, observed_at: iso(note.observed_at) };
  await q('INSERT OR IGNORE INTO engineering_development_notes VALUES (?,?,?,?,?,?,?,?)',
    ...scoped(scope),note.id,note.task_id,note.observed_at,JSON.stringify(document)).run();
}

async function captureReview(q, scope, row, now, db) {
  const result = await captureEngineeringReview({db,scope,id:row.id,now});
  if (!result) return;
  await saveNote(q,scope,{
    id:'review:'+result.review.id, task_id:result.review.task_id, attempt_id:result.review.attempt_id,
    revision:result.review.revision, observed_at:result.review.completed_at ?? result.review.updated_at,
    category:'finding', source:'verifier', confidence:'independent',
    title:result.review.state==='passed'?'Independent recheck passed':'Independent Verifier found a failed requirement',
    detail:result.detail, href:'#verifier/run/'+encodeURIComponent(result.review.id), lesson_id:result.lessonId,
  },now);
}

async function captureTaskEvent(q, scope, row, now) {
  const event = JSON.parse(row.event);
  const kind = Object.hasOwn(taskEvents,event.kind) ? taskEvents[event.kind] : null;
  if (!kind) return;
  await saveNote(q,scope,{
    id:'task:'+row.operation_id,task_id:row.task_id,attempt_id:event.attempt_id ?? null,
    revision:isRevision(event.candidate_revision)?event.candidate_revision:null,observed_at:Date.parse(event.at),
    category:kind[0],title:kind[1],source:'task',confidence:'recorded',
    detail: typeof event.failure_kind==='string' ? executionText(event.failure_kind,100) : null,
  },now,['lease_expired','attempt_time_limit_reached'].includes(event.kind));
}

async function captureIntegrationEvent(q, scope, row, now) {
  if (!row.task_id) return;
  const event = JSON.parse(row.event);
  const reason = Object.hasOwn(integrationReasons,event.reason) ? integrationReasons[event.reason] : null;
  const title = event.kind==='merge_response' && event.state==='merged' ? 'Protected merge recorded' :
    event.kind==='repair_response' && event.ci_repair?.status==='failed' ? 'CI repair attempt failed' :
    event.state==='blocked' ? reason : null;
  if (!title) return;
  await saveNote(q,scope,{
    id:'integration:'+row.operation_id,task_id:row.task_id,revision:isRevision(event.head_sha)?event.head_sha:null,
    observed_at:Date.parse(event.at),category:event.state==='merged'?'decision':'warning',
    title,source:'integration',confidence:'recorded',detail:null,
  },now,event.state==='blocked');
}

async function captureTelemetry(q, scope, row, now) {
  const telemetry = JSON.parse(row.payload);
  const attempts = telemetry.records.filter(record=>record.record_type==='attempt');
  const notes = taskDevelopmentNotes(row.task_id,telemetry.events,attempts);
  const pending = notes.map(event => {
    const note=event.development_note;
    return {id:'agent:'+event.event_id, task_id:row.task_id, attempt_id:event.attempt_id,
      revision:event.revision, observed_at:event.occurred_at, category:note.category, source:'agent', confidence:'reported',
      title:note.title ?? note.text, detail:note.detail ?? null};
  }).filter(note=>safeID.test(note.id) && Number.isFinite(Date.parse(note.observed_at)));
  // Keep explicit decisions discoverable without converting agent assertions
  // into independently verified advice or duplicating entire conversations.
  for (const note of pending.filter(item=>item.category==='decision' && item.detail).slice(0,3)) {
    note.lesson_id=await proposeDevelopmentObservation(q,scope,{...note,observed_at:Date.parse(note.observed_at)},now);
  }
  for (let offset=0;offset<pending.length;offset+=150) {
    const batch=pending.slice(offset,offset+150);
    await q("INSERT OR IGNORE INTO engineering_development_notes SELECT ?,?,?,?,json_extract(value,'$.id'),?,json_extract(value,'$.milliseconds'),json_remove(value,'$.milliseconds') FROM json_each(?)",
      ...scoped(scope),row.task_id,JSON.stringify(batch.map(note=>({...note,milliseconds:Date.parse(note.observed_at)})))).run();
  }
}

async function consumeSource(db, scope, source, definition, now, immediate) {
  const q = query(db);
  const args = [...scoped(scope),source];
  await q('INSERT OR IGNORE INTO engineering_knowledge_progress (application_id,owner_id,namespace,repository,source) VALUES (?,?,?,?,?)',...args).run();
  const lease = now + leaseDuration;
  const current = await q('UPDATE engineering_knowledge_progress SET last_attempt_at=?,retry_at=?,caught_up=0 WHERE '+scopeSQL+
    ' AND source=? AND (retry_at<=? OR (?=1 AND caught_up=1 AND failures=0)) AND (?=0 OR caught_up=0) RETURNING cursor,failures',
  now,lease,...args,now,Number(immediate),Number(Boolean(definition.history))).first();
  if (!current) return;
  let cursor = current.cursor;
  try {
    const limit=definition.pageSize ?? pageSize;
    const {results} = await q(definition.sql,...bindPartition(scope),cursor,limit).all();
    for (const row of results) {
      await definition.process(q,scope,row,now,db);
      cursor=row.sequence;
    }
    await q('UPDATE engineering_knowledge_progress SET cursor=?,last_success_at=?,failure=NULL,failures=0,caught_up=?,retry_at=? WHERE '+
      scopeSQL+' AND source=? AND retry_at=?',cursor,now,Number(results.length<limit),
    results.length<limit ? now+retryDelay : now,...args,lease).run();
  } catch {
    await q('UPDATE engineering_knowledge_progress SET cursor=?,failures=failures+1,failure=?,caught_up=0,retry_at=? WHERE '+
      scopeSQL+' AND source=? AND retry_at=?',cursor,'source_processing_failed',
    now+Math.min(retryDelay*2**Math.min(current.failures,5),5*60_000),...args,lease).run();
  }
}

export async function advanceEngineeringKnowledge({db,scope,now=Date.now(),priority}) {
  // Bound each poll. The canonical sources and progress are durable across
  // executions. A failed source does not prevent the remaining sources running.
  const q = query(db);
  const {results} = await q('SELECT source,retry_at,caught_up,last_attempt_at,failures FROM engineering_knowledge_progress WHERE '+scopeSQL,...scoped(scope)).all();
  const previous = new Map(results.map(row=>[row.source,row]));
  const eligible = Object.entries(sources).filter(([source,definition])=>{
    const state = previous.get(source);
    return !state || (state.retry_at<=now || priority===source && state.caught_up && !state.failures) &&
      (!definition.history || !state.caught_up);
  });
  eligible.sort(([a],[b])=>Number(b===priority)-Number(a===priority) ||
    (previous.get(a)?.last_attempt_at ?? -1)-(previous.get(b)?.last_attempt_at ?? -1));
  for (const [source,definition] of eligible.slice(0,2)) await consumeSource(db,scope,source,definition,now,priority===source);
}

export function scheduleEngineeringKnowledge(context, db, scope, priority) {
  const processing = advanceEngineeringKnowledge({db,scope,priority}).catch(()=>{
    // A database outage also prevents writing the progress error. Keep this
    // signal sanitized and leave the durable sources and cursors for retry.
    console.warn('Engineering knowledge progress storage unavailable');
  });
  if (context?.waitUntil) context.waitUntil(processing);
  else return processing;
}

export async function readEngineeringKnowledgeHealth(db, scope, now=Date.now()) {
  const q = query(db);
  const args = scoped(scope);
  const [progress,lessons,notes,context] = await Promise.all([
    q('SELECT source,last_attempt_at,last_success_at,retry_at,failures,failure,caught_up FROM engineering_knowledge_progress WHERE '+scopeSQL,...args).all(),
    q("SELECT status,COUNT(*) AS count FROM engineering_lessons WHERE "+scopeSQL+" AND status<>'deleted' GROUP BY status",...args).all(),
    q('SELECT COUNT(*) AS count FROM engineering_development_notes WHERE '+scopeSQL,...args).first(),
    q('SELECT COUNT(*) AS count, COALESCE(SUM(bytes),0) AS bytes FROM engineering_context_receipts WHERE '+scopeSQL,...args).first(),
  ]);
  const history = progress.results.filter(row=>sources[row.source]?.history && row.caught_up);
  const successes = progress.results.map(row=>row.last_success_at).filter(Boolean);
  return {
    state:progress.results.some(row=>row.failures) ? 'degraded' :
      successes.length && Math.max(...successes)<now-day ? 'inactive' :
      history.length===Object.values(sources).filter(source=>source.history).length ? 'active' : 'backfill_pending',
    notes:notes.count,context,lessons:Object.fromEntries(lessons.results.map(row=>[row.status,row.count])),
    sources: Object.keys(sources).map(source=>{
      const row=progress.results.find(item=>item.source===source);
      return {source,last_attempt_at:iso(row?.last_attempt_at),last_success_at:iso(row?.last_success_at),
        pending:!row?.caught_up,failures:row?.failures ?? 0,failure:row?.failure ?? null,
        retry_at:row?.failures?iso(row.retry_at):null};
    }),
  };
}

export async function readEngineeringNotes(db, scope, taskId) {
  const q=query(db);
  const args=scoped(scope);
  const [notes,context,progress] = await Promise.all([
    q('SELECT payload FROM engineering_development_notes WHERE '+scopeSQL+
      ' AND task_id=? ORDER BY observed_at DESC,id LIMIT 101',...args,taskId).all(),
    q('SELECT consumer,subject_id,recorded_at,lesson_ids,bytes FROM engineering_context_receipts WHERE '+scopeSQL+
      ' AND task_id=? ORDER BY recorded_at DESC LIMIT 12',...args,taskId).all(),
    q('SELECT failures,caught_up FROM engineering_knowledge_progress WHERE '+scopeSQL+
      " AND source IN ('reviews','notes_history','tasks','verifier','notes','integration')",...args).all(),
  ]);
  const receipts=context.results.map(row=>({...row,recorded_at:iso(row.recorded_at),lesson_ids:JSON.parse(row.lesson_ids)}));
  const ids=[...new Set(receipts.flatMap(row=>row.lesson_ids))];
  const titles=ids.length?(await q("SELECT id,json_extract(payload,'$.symptoms[0]') AS title FROM engineering_lessons WHERE "+
    scopeSQL+" AND status NOT IN ('deleted','revoked') AND id IN (SELECT value FROM json_each(?))",...args,JSON.stringify(ids)).all()).results:[];
  return { notes:notes.results.slice(0,100).map(row=>JSON.parse(row.payload)), truncated:notes.results.length>100,
    capture:progress.results.some(row=>row.failures)?'degraded':
      progress.results.length<Object.keys(sources).length || progress.results.some(row=>!row.caught_up)?'pending':null,
    context:receipts,lesson_titles:Object.fromEntries(titles.map(row=>[row.id,row.title])) };
}

export async function recordEngineeringContext({db,scope,consumer,subjectId,taskId,lessonIds,bytes,now=Date.now()}) {
  if (!lessonIds.length) return;
  return query(db)('INSERT OR IGNORE INTO engineering_context_receipts VALUES (?,?,?,?,?,?,?,?,?,?)',
    ...scoped(scope),consumer,subjectId,taskId,now,JSON.stringify(lessonIds),bytes).run();
}

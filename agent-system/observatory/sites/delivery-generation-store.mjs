// Experimental reference schema. Not in the deployed SQLite migration journal.
// The production next slice must atomically append and queue the Task within
// one store transaction; this reference only fences integration/event writes.
export const generationEventSchema=`
CREATE TABLE delivery_generation_events(
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  integration_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  generation_id TEXT NOT NULL,
  generation_number INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('generation_opened','advance_reserved','advance_observed')),
  record TEXT NOT NULL CHECK(json_valid(record)),
  PRIMARY KEY(owner_id,namespace,repository,integration_id,ordinal),
  UNIQUE(owner_id,namespace,repository,event_id)
);
CREATE TRIGGER no_generation_update BEFORE UPDATE ON delivery_generation_events
  BEGIN SELECT RAISE(ABORT,'Generation evidence is immutable'); END;
CREATE TRIGGER no_generation_delete BEFORE DELETE ON delivery_generation_events
  BEGIN SELECT RAISE(ABORT,'Generation evidence is immutable'); END;
`;

export async function appendGenerationEvent({db,owner,namespace,repository,integration_id,expected_version,
  expected_head,event,previous_event_id}) {
  if(!event||event.integration_id!==integration_id||event.repository!==repository||!Number.isSafeInteger(expected_version)||
    expected_version<1||typeof expected_head!=='string'||!/^[a-f0-9]{40}$/u.test(expected_head)||
    !['generation_opened','advance_reserved','advance_observed'].includes(event.kind)||
    typeof event.event_id!=='string'||typeof event.generation_id!=='string')return null;
  const anchor=event.kind==='generation_opened'?event.prior_event_id:
    event.kind==='advance_reserved'?event.opening_event_id:event.reservation_event;
  if(previous_event_id!==null&&anchor!==previous_event_id)return null;
  const sql=`
  WITH prior AS (
    SELECT ordinal,event_id,kind,generation_id,generation_number FROM delivery_generation_events
    WHERE owner_id=? AND namespace=? AND repository=? AND integration_id=? ORDER BY ordinal DESC LIMIT 1
  )
  INSERT INTO delivery_generation_events(owner_id,namespace,repository,integration_id,task_id,ordinal,generation_id,
    generation_number,event_id,kind,record)
  SELECT i.owner_id,i.namespace,?,i.id,i.task_id,COALESCE(p.ordinal,0)+1,?,?,?, ?,?
  FROM integration_runs i LEFT JOIN prior p ON 1=1
  WHERE i.owner_id=? AND i.namespace=? AND i.id=? AND i.task_id=? AND i.version=? AND i.head_sha=?
    AND json_extract(i.record,'$.repository')=?
    AND ((p.ordinal IS NULL AND ? IS NULL AND ?='advance_observed' AND ?=1)
      OR (p.event_id=? AND (
        (?='generation_opened' AND p.kind='advance_observed' AND ?=p.generation_number+1 AND ?<>p.generation_id)
        OR (p.generation_number=? AND p.generation_id=? AND (
          (p.kind='generation_opened' AND ?='advance_reserved') OR
          (p.kind='advance_reserved' AND ?='advance_observed'))))))
  ON CONFLICT DO NOTHING RETURNING ordinal,event_id`;
  return await db.prepare(sql).bind(owner,namespace,repository,integration_id,repository,event.generation_id,event.number,event.event_id,
    event.kind,JSON.stringify(event),owner,namespace,integration_id,event.task_id,expected_version,expected_head,repository,
    previous_event_id,event.kind,event.number,previous_event_id,event.kind,event.number,event.generation_id,
    event.number,event.generation_id,event.kind,event.kind).first();
}

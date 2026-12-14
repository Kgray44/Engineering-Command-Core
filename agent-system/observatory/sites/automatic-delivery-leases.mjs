export const maxAutomaticDeliveryLeases = 10;
const leaseMs = 60 * 60 * 1000;
const renewWithinMs = 5 * 60 * 1000;
const taskIdPattern = /^task_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function valid({owner,namespace,repository,taskId,now,enabled,capacity}) {
  return enabled===true&&namespace==='live'&&typeof owner==='string'&&owner.length>0&&
    typeof repository==='string'&&/^[\w.-]+\/[\w.-]+$/u.test(repository)&&
    typeof taskId==='string'&&taskIdPattern.test(taskId)&&Number.isSafeInteger(now)&&now>0&&
    Number.isSafeInteger(capacity)&&capacity>=1&&capacity<=maxAutomaticDeliveryLeases;
}

const latest=(path)=>"json_extract(p.engine,'$.attempts[#-1]."+path+"')";
const revision=latest('candidate_revision'), base=latest('revision'), attempt=latest('id'), spec=latest('spec_version');
const sha=field=>"(length("+field+")=40 AND "+field+" NOT GLOB '*[^0-9a-f]*')";
const eligible=`json_extract(p.record,'$.repository')=? AND json_extract(p.record,'$.owner_acceptance')='not_reviewed'
  AND NOT EXISTS (SELECT 1 FROM automatic_verifier_holds h WHERE h.owner_id=p.owner_id AND h.namespace=p.namespace
    AND h.repository=json_extract(p.record,'$.repository') AND h.task_id=p.task_id)
  AND json_extract(p.engine,'$.state')='verifying' AND json_extract(p.engine,'$.pending_spec') IS NULL
  AND ${latest('state')}='verifying' AND ${latest('executor')}='codex'
  AND ${sha(revision)} AND ${sha(base)} AND ${revision}<>${base}
  AND typeof(${attempt})='text' AND typeof(${spec})='integer' AND ${spec}>0`;
const exact=`p.version=l.task_version AND ${attempt}=l.attempt_id AND ${spec}=l.spec_version
  AND ${revision}=l.revision AND ${base}=l.base_revision`;
const fields='task_id,repository,task_version,attempt_id,spec_version,revision,base_revision,expires_at';

export async function readDeliveryLease(options) {
  if(!valid(options))return null;
  const {db,owner,namespace,repository,taskId,now}=options;
  return db.prepare(`SELECT ${fields.split(',').map(key=>'l.'+key).join(',')}
    FROM automatic_delivery_leases l JOIN proposals p
    ON p.owner_id=l.owner_id AND p.namespace=l.namespace AND p.task_id=l.task_id
    WHERE l.owner_id=? AND l.namespace=? AND l.repository=? AND l.task_id=? AND l.expires_at>?
      AND ${eligible} AND ${exact}`).bind(owner,namespace,repository,taskId,now,repository).first();
}

// The trusted scheduler calls this with a canonical Task ID. The worker never
// supplies a revision, verdict, GitHub permission, policy scope, or expiry.
export async function claimDeliveryLease(options) {
  if(!valid(options))return null;
  const {db,owner,namespace,repository,taskId,now,capacity}=options;
  return (await db.prepare(`INSERT INTO automatic_delivery_leases(owner_id,namespace,repository,
    task_id,task_version,attempt_id,spec_version,revision,base_revision,expires_at)
    SELECT p.owner_id,p.namespace,?,p.task_id,p.version,${attempt},${spec},${revision},${base},?
    FROM proposals p WHERE p.owner_id=? AND p.namespace=? AND p.task_id=? AND ${eligible}
    AND (SELECT count(*) FROM automatic_delivery_leases l
      JOIN proposals active ON active.owner_id=l.owner_id AND active.namespace=l.namespace AND active.task_id=l.task_id
      WHERE l.owner_id=p.owner_id AND l.namespace=p.namespace AND l.repository=? AND l.expires_at>? AND l.task_id<>p.task_id
      AND ${eligible.replaceAll('p.','active.')} AND ${exact.replaceAll('p.','active.')})<
        min(?,coalesce((SELECT CASE WHEN json_extract(s.settings,'$.auto_pr')=0 THEN 0
          WHEN json_type(s.settings,'$.automatic_delivery_limit')='integer'
            AND json_extract(s.settings,'$.automatic_delivery_limit') BETWEEN 1 AND 10
          THEN json_extract(s.settings,'$.automatic_delivery_limit') ELSE 10 END
          FROM integration_delivery_settings s WHERE s.owner_id=p.owner_id AND s.repository=?),10))
    ON CONFLICT(owner_id,namespace,repository,task_id) DO UPDATE SET task_version=excluded.task_version,
      attempt_id=excluded.attempt_id,spec_version=excluded.spec_version,revision=excluded.revision,
      base_revision=excluded.base_revision,expires_at=excluded.expires_at
    WHERE automatic_delivery_leases.expires_at<=? OR automatic_delivery_leases.task_version<>excluded.task_version
      OR automatic_delivery_leases.attempt_id<>excluded.attempt_id OR automatic_delivery_leases.spec_version<>excluded.spec_version
      OR automatic_delivery_leases.revision<>excluded.revision OR automatic_delivery_leases.base_revision<>excluded.base_revision
    RETURNING ${fields}`).bind(repository,now+leaseMs,owner,namespace,taskId,repository,repository,now,repository,capacity,repository,now+renewWithinMs).first())
    ?? await readDeliveryLease(options);
}

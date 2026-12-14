import {assessGenerationForMerge} from './delivery-generation-store.mjs';
const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/u.test(value);
const id=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[0-9a-f]{12}$/u.test(value);
const scope=(owner,namespace,run)=>[owner,namespace,run.repository,run.id,run.delivery_generation_advance.generation_id];

const landedObservationWindow=24*60*60_000;
const currentObservationSubject=`json_extract(i.record,'$.repository')=m.repository
  AND json_extract(p.record,'$.repository')=m.repository
  AND json_extract(i.record,'$.target')='main' AND json_extract(i.record,'$.task.id')=i.task_id
  AND i.state IN ('checking','blocked','merge_ready','merged')
  AND json_extract(i.record,'$.delivery_generation_advance.kind')='advance_observed'
  AND json_extract(i.record,'$.delivery_generation_advance.event_id')=json_extract(m.record,'$.source_event')
  AND json_extract(i.record,'$.delivery_generation_advance.generation_id')=m.generation_id
  AND json_extract(p.engine,'$.delivery_generation_id')=m.generation_id
  AND p.version=json_extract(i.record,'$.delivery_generation_advance.task_version')
  AND json_extract(p.engine,'$.attempts[#-1].id')=json_extract(i.record,'$.delivery_generation_advance.attempt_id')
  AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=i.head_sha
  AND i.head_sha=json_extract(m.record,'$.head_sha') AND i.pr_number=json_extract(m.record,'$.pr_number')
  AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
  AND m.send_event IS NOT NULL AND m.terminal_observation IS NULL
  AND EXISTS (SELECT 1 FROM delivery_generation_events h
    WHERE h.owner_id=m.owner_id AND h.namespace=m.namespace AND h.repository=m.repository
      AND h.integration_id=i.id AND h.task_id=i.task_id AND h.generation_id=m.generation_id
      AND h.kind='advance_observed' AND h.event_id=json_extract(m.record,'$.source_event')
      AND NOT EXISTS (SELECT 1 FROM delivery_generation_events next
        WHERE next.owner_id=h.owner_id AND next.namespace=h.namespace AND next.repository=h.repository
          AND next.integration_id=h.integration_id AND next.ordinal>h.ordinal))`;

export async function collectSentGenerationLanding({db,owner,namespace,repository,integrationId,taskId,operation_id,read,clock,pooled}) {
  if(namespace!=='live'||!id(operation_id)||typeof read!=='function')return null;
  const now=clock();
  if(!Number.isSafeInteger(now))return null;
  const {results}=await db.prepare(`SELECT i.record AS integration,m.record AS reservation,m.landed_sha,m.landed_receipt
    FROM delivery_generation_merges m
    JOIN integration_runs i ON i.owner_id=m.owner_id AND i.namespace=m.namespace AND i.id=m.integration_id
    JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
    WHERE m.owner_id=? AND m.namespace=? AND m.repository=?
      AND (i.id=? OR (i.task_id=? AND m.landed_sha IS NULL)) AND (? IS NULL OR coalesce(json_extract(i.record,'$.policy.automatic_lease_pool'),0)=?) AND ${currentObservationSubject}
      AND json_extract(m.record,'$.landed_readback_until')>?
    LIMIT 2`).bind(owner,namespace,repository,integrationId??null,taskId??null,pooled===undefined?null:Number(pooled),pooled===undefined?null:Number(pooled),now).all();
  if(results.length!==1)return null;
  const row=results[0], reservation=JSON.parse(row.reservation);
  const expires=reservation.landed_readback_until;
  if(!Number.isSafeInteger(reservation.reserved_at)||reservation.reserved_at>now||
    expires!==reservation.reserved_at+landedObservationWindow)return null;
  if(row.landed_sha) {
    const receipt=JSON.parse(row.landed_receipt??'null');
    return receipt?.state==='passed'&&receipt.head===row.landed_sha&&receipt.tree===reservation.tree_sha
      ? {state:'passed',replayed:true}:null;
  }
  const run=JSON.parse(row.integration);
  try {
    const reader=await read();
    if(!reader?.inspect||!reader.inspectLanded)return {state:'pending',reason:'authenticated_reader_unavailable'};
    const {inspect,inspectLanded}=reader;
    const outcome=await reconcileGenerationLanding({db,owner,namespace,run,github:{inspect,inspectLanded},now,operation_id,
      observation:{expires,clock}});
    if(outcome?.state==='merged')return {state:'passed'};
    return {state:'pending',reason:outcome?.state??'exact_observation_changed',
      ...(outcome?.provider_state?{provider_state:outcome.provider_state}:{})};
  } catch {
    return {state:'pending',reason:'authenticated_reader_unavailable'};
  }
}

export async function reserveLatestGenerationMerge({db,owner,namespace,run,grant,github,active,now,operation_id,observeLanded=false}) {
  if(!id(operation_id)||typeof active!=='function'||!await active())return null;
  const valid=await assessGenerationForMerge({db,owner,namespace,run,grant,github,now});
  if(!valid||!await active())return null;
  const observed=run.delivery_generation_advance;
  const record={...valid,reservation_id:operation_id,pr_number:run.pr_number,source_event:observed.event_id,
    integration_version:run.version,checks:valid.checks.map(({context,app})=>({context,app:app??null})),reserved_at:now,
    ...(observeLanded ? {landed_readback_until:now+landedObservationWindow}:{})};
  return await db.prepare(`INSERT INTO delivery_generation_merges(owner_id,namespace,repository,integration_id,generation_id,reservation_id,record)
    SELECT i.owner_id,i.namespace,h.repository,i.id,h.generation_id,?,?
    FROM integration_runs i JOIN delivery_generation_events h ON h.owner_id=i.owner_id AND h.namespace=i.namespace AND h.integration_id=i.id
    JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
    JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.repository=h.repository
      AND v.task_id=p.task_id AND v.task_version=p.version
    JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id
    WHERE i.owner_id=? AND i.namespace=? AND h.repository=? AND i.id=? AND h.generation_id=?
      AND h.event_id=? AND h.kind='advance_observed' AND i.version=? AND i.head_sha=? AND i.pr_number=?
      AND json_extract(i.record,'$.delivery_generation_advance.event_id')=h.event_id
      AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
      AND COALESCE(json_type(i.record,'$.merge_attempt'),'null')<>'object'
      AND v.id=? AND v.attempt_id=? AND v.revision=i.head_sha AND v.report_digest=? AND v.state='passed'
      AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL
      AND json_extract(v.snapshot,'$.purpose')='full'
      AND k.id=? AND k.expires_at>?
      AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
        AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal)
    ON CONFLICT DO NOTHING RETURNING reservation_id`).bind(operation_id,JSON.stringify(record),...scope(owner,namespace,run),
    observed.event_id,run.version,valid.head_sha,run.pr_number,valid.review_id,observed.attempt_id,observed.report_digest,observed.policy_id,now)
    .first()?record:null;
}

export async function sendLatestGenerationMerge({db,owner,namespace,run,grant,github,active,now,reservation_id,operation_id}) {
  if(!id(operation_id)||!id(reservation_id)||!github?.requestMerge||typeof active!=='function'||!await active())return null;
  const valid=await assessGenerationForMerge({db,owner,namespace,run,grant,github,now});
  if(!valid||!await active())return null;
  const scopeValues=scope(owner,namespace,run), observed=run.delivery_generation_advance;
  const begin=await db.prepare(`UPDATE delivery_generation_merges AS m SET send_event=?
    WHERE owner_id=? AND namespace=? AND repository=? AND integration_id=? AND generation_id=? AND reservation_id=? AND send_event IS NULL
      AND json_extract(record,'$.integration_version')=? AND json_extract(record,'$.head_sha')=?
      AND json_extract(record,'$.base_sha')=? AND json_extract(record,'$.review_id')=?
      AND json_extract(record,'$.queue_required')=?
      AND EXISTS(SELECT 1 FROM integration_runs i JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
        JOIN verifier_reviews v ON v.owner_id=p.owner_id AND v.namespace=p.namespace AND v.repository=m.repository
          AND v.task_id=p.task_id AND v.task_version=p.version
        JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id
      WHERE i.owner_id=m.owner_id AND i.namespace=m.namespace AND i.id=m.integration_id AND i.version=? AND i.head_sha=?
        AND COALESCE(json_extract(i.record,'$.stopped'),0)=0 AND json_extract(i.record,'$.delivery_generation_advance.event_id')=?
        AND v.id=? AND v.report_digest=? AND v.cancelled_at IS NULL AND v.state='passed' AND k.expires_at>?)
    RETURNING record`).bind(operation_id,...scopeValues,reservation_id,run.version,valid.head_sha,valid.base_sha,valid.review_id,
    Number(valid.queue_required),run.version,valid.head_sha,observed.event_id,valid.review_id,observed.report_digest,now).first();
  if(!begin)return null;
  const stored=JSON.parse(begin.record);
  const sameCurrent=async()=>{
    if(!await active())return false;
    const current=await assessGenerationForMerge({db,owner,namespace,run,grant,github,now});
    const checks=current?.checks.map(({context,app})=>({context,app:app??null}));
    return Boolean(current&&current.generation_id===stored.generation_id&&current.head_sha===stored.head_sha&&
      current.review_id===stored.review_id&&current.base_sha===stored.base_sha&&current.queue_required===stored.queue_required&&
      JSON.stringify(checks)===JSON.stringify(stored.checks));
  };
  let terminal;
  try {
    if(!await sameCurrent())terminal={state:'merge_not_sent',reason:'authorization_changed'};
    else {
      const response=await github.requestMerge(run.pr_number,stored.head_sha,'squash',stored.queue_required,stored.base_sha,sameCurrent);
      if(response?.status==='unavailable')terminal={state:'merge_not_sent',reason:'merge_unavailable'};
      else if(response?.status==='rejected') {
        if(['authorization_expired','head_or_base_drift','target_read_unavailable'].includes(response.reason))
          terminal={state:'merge_not_sent',reason:response.reason};
        else if([400,401,403,404,405,422].includes(response.http_status))
          terminal={state:'merge_rejected',reason:'github_rejected',http_status:response.http_status};
      }
    }
  }catch { /* A durable send is never retried; independently reconcile it. */ }
  if(terminal) {
    const snapshot={...terminal,generation_id:stored.generation_id,reservation_id,at:new Date(now).toISOString()};
    const written=await db.prepare(`UPDATE delivery_generation_merges SET terminal_observation=?
      WHERE owner_id=? AND namespace=? AND repository=? AND integration_id=? AND generation_id=? AND reservation_id=?
        AND send_event=? AND terminal_observation IS NULL AND landed_sha IS NULL RETURNING terminal_observation`)
      .bind(JSON.stringify(snapshot),...scopeValues,reservation_id,operation_id).first();
    if(written)return snapshot;
  }
  return {state:'awaiting_merge_readback',generation_id:stored.generation_id,reservation_id};
}

export async function reconcileGenerationLanding({db,owner,namespace,run,github,now,operation_id,observation}) {
  const observed=run?.delivery_generation_advance;
  if(namespace!=='live'||!id(operation_id)||!observed||observed.head!==run.head_sha||run.target!=='main'||
    run.pr_number!==observed.pr_number||run.repository!==observed.repository||!github?.inspect||!github.inspectLanded)return null;
  const row=await db.prepare(`SELECT * FROM delivery_generation_merges WHERE owner_id=? AND namespace=? AND repository=?
    AND integration_id=? AND generation_id=? AND send_event IS NOT NULL AND landed_sha IS NULL`).bind(...scope(owner,namespace,run)).first();
  if(!row)return null;
  const reservation=JSON.parse(row.record);
  if(reservation.source_event!==observed.event_id||reservation.head_sha!==observed.head||reservation.base_sha!==observed.base_stop||
    reservation.tree_sha!==observed.tree||reservation.review_id!==observed.review_id||reservation.pr_number!==run.pr_number||
    !Array.isArray(reservation.checks)||!reservation.checks.length)return null;
  if(row.terminal_observation)return JSON.parse(row.terminal_observation);
  const evidence=await github.inspect({...run,reviewed_source:{id:run.task.id,branch:run.published_branch,
    head_sha:observed.head,parent_sha:observed.chain?.at(-2)??observed.previous_head,tree_sha:observed.tree},expected_base:observed.base_stop});
  if(evidence?.state!=='merged'||evidence.pr_number!==run.pr_number||evidence.observed_head!==observed.head||
    evidence.tree_sha!==observed.tree||!sha(evidence.merged_sha))return {state:'awaiting_merge_readback'};
  const landed=await github.inspectLanded(evidence.merged_sha,observed.tree,reservation.checks);
  if(landed?.state!=='passed'||landed.head!==evidence.merged_sha||landed.tree!==observed.tree||
    !Array.isArray(landed.runs)||!landed.runs.length||!landed.runs.every(run=>Number.isSafeInteger(run)&&run>0))
    return {state:'awaiting_exact_landed_ci',provider_state:landed?.state??'unknown'};
  const next={...run,version:run.version+1,state:'merged',evidence,landed_ci:landed,
    merge_attempt:{id:row.reservation_id,head_sha:observed.head,base_sha:observed.base_stop,checks:reservation.checks,status:'merged',method:'squash'},
    delivery_generation_landed:{generation_id:observed.generation_id,reservation_id:row.reservation_id,send_event:row.send_event,event_id:operation_id}};
  const finished=observation ? observation.clock():now;
  if(!Number.isSafeInteger(finished)||finished<now||observation&&finished>=observation.expires)return null;
  const at=new Date(finished).toISOString();
  // Recheck the independently scoped subject after the remote reads. The
  // existing landing trigger settles the immutable send exactly once.
  const current=observation ? `AND EXISTS (SELECT 1 FROM delivery_generation_merges m
    JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
    WHERE m.owner_id=i.owner_id AND m.namespace=i.namespace AND m.integration_id=i.id AND m.repository=?
      AND m.send_event=? AND m.landed_sha IS NULL AND json_extract(m.record,'$.landed_readback_until')>?
      AND ${currentObservationSubject})`:'';
  try {
    return await db.prepare(`UPDATE integration_runs AS i SET record=?,state='merged',version=version+1,updated_at=?,event=?
      WHERE owner_id=? AND namespace=? AND id=? AND version=? AND head_sha=? AND state IN ('checking','blocked','merge_ready')
      AND json_extract(record,'$.delivery_generation_advance.event_id')=? ${current} RETURNING record`)
      .bind(JSON.stringify(next),at,JSON.stringify({operation_id,kind:'landed_ci_observed',source:'github-readback',at,
        head_sha:run.head_sha,pr_number:run.pr_number}),owner,namespace,run.id,run.version,run.head_sha,observed.event_id,
        ...(observation?[run.repository,row.send_event,finished]:[])).first()?next:null;
  }catch (error){
    if(String(error).includes('Generation landing fence changed'))return null;
    throw error;
  }
}

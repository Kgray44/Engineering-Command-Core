import { taskOperation } from './task-engine.mjs';
import { validateExecutionSettings } from '../execution-options.mjs';
import { isRevision } from './github.mjs';
import { operationId } from './proposal-controls.mjs';
import { sha256 } from './task-telemetry.mjs';

export const verifierPath = '/api/verifier/v1';
const uuid = value => typeof value === 'string' && operationId.test(value);
const sessionId = value => typeof value==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const isAttemptId = value => typeof value==='string' && value.startsWith('attempt_') && uuid(value.slice(8));
const isTaskId = value => typeof value === 'string' && value.startsWith('task_') && uuid(value.slice(5));
const outcomes = ['passed', 'repair-required', 'externally-blocked', 'rejected'];
const statuses = ['passed', 'failed', 'blocked'];
const bounded = (value, max) => typeof value === 'string' && value.length <= max && value.trim().length > 0;
const ok = body => ({ status:200, body });
const fail = (status,error) => ({ status, body:{error} });
const nowISO = n => new Date(n).toISOString();
const sourceCurrent = `EXISTS (SELECT 1 FROM proposals p
  WHERE p.owner_id=v.owner_id AND p.namespace=v.namespace AND p.task_id=v.task_id AND p.version=v.task_version)
  AND (v.policy_id IS NULL OR EXISTS (SELECT 1 FROM verifier_policies k WHERE k.owner_id=v.owner_id
    AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id))`;
const scope = 'owner_id=? AND namespace=? AND repository=?';
const whereScope = 'v.owner_id=? AND v.namespace=? AND v.repository=?';
const leaseMs = 45 * 60_000;
const maxRows = 200;

function validatedReport(report, snapshot) {
  if (!report || !outcomes.includes(report.outcome) || report.base !== snapshot.base_revision ||
      report.revision !== snapshot.revision || !isRevision(report.tree) ||
      !sessionId(report.session_id) || report.session_id===snapshot.implementation_session ||
      !Array.isArray(report.criteria) || report.criteria.length !== snapshot.criteria.length) return null;
  const remaining = new Set(snapshot.criteria.map(c=>c.id));
  const criteria = [];
  for (const item of report.criteria) {
    if (!item || !remaining.delete(item.id) || !statuses.includes(item.status) || !bounded(item.finding,1200) ||
        !Array.isArray(item.evidence) || item.evidence.length>6 ||
        (item.status==='passed' && !item.evidence.length)) return null;
    const evidence = [];
    for (const proof of item.evidence) {
      if (!proof || !['source','test','native','artifact'].includes(proof.type) || !bounded(proof.detail,700) ||
          !bounded(proof.path,300) || !/^[A-Za-z0-9_./@+:-]+$/.test(proof.path) ||
          (!(proof.type==='source'&&proof.path==='.') && !proof.path.split('/').every(s=>s.length&&s!=='.'&&s!=='..')) || proof.path.startsWith('/')) return null;
      evidence.push({type:proof.type,path:proof.path,detail:proof.detail});
    }
    if (item.repair!=null && !bounded(item.repair,1200)) return null;
    criteria.push({id:item.id,status:item.status,finding:item.finding,evidence,...(item.repair?{repair:item.repair}:{})});
  }
  if ((report.outcome==='passed' && !criteria.every(x=>x.status==='passed')) ||
      (report.outcome==='repair-required' && !criteria.some(x=>x.status==='failed'&&x.repair)) ||
      (report.outcome==='externally-blocked' && !criteria.some(x=>x.status==='blocked')) ||
      (report.outcome==='rejected' && criteria.every(x=>x.status==='passed'))) return null;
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
  return {criteria,tree:report.tree,session_id:report.session_id,outcome:report.outcome,...(telemetry?{telemetry}:{})};
}

function publicReview(row, now) {
  const snapshot=JSON.parse(row.snapshot), report=row.report ? JSON.parse(row.report) : null;
  const {task_id,attempt_id,revision,id}=row;
  return {id,task_id,attempt_id,revision,base_revision:snapshot.base_revision,spec_version:snapshot.spec_version,
    tree:report?.tree??null,criteria:report?.criteria??snapshot.criteria.map(x=>({id:x.id,status:'pending'})),
    state:!row.current?'superseded':row.state==='active'&&row.lease_until<=now?'externally-blocked':row.state,
    telemetry:report?.telemetry??null,authority:'independent_assessment_only',updated_at:nowISO(row.updated_at)};
}

// An independent assessment record is not Task acceptance or GitHub authority.
export async function verifierOperation({db,owner,namespace,repository,body,access,taskValidate,now=Date.now()}) {
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  if (!repository || !['owner','worker','scheduler'].includes(access)) return fail(403,'Verifier access required');
  const args=[owner,namespace,repository];
  const select=`SELECT v.*, ${sourceCurrent} AS current FROM verifier_reviews v`;
  switch (body?.op) {
    case 'list': {
      if (access!=='owner') return fail(403,'Verifier owner access required');
      const {results}=await q(`${select} WHERE ${whereScope} ORDER BY updated_at DESC,id LIMIT ?`,...args,maxRows).all();
      return ok({access:{enabled:true},reviews:results.map(row=>publicReview(row,now))});
    }
    case 'policy': {
      if (access!=='owner') return fail(403,'Verifier owner access required');
      if (!isTaskId(body.task_id)||!['manual','independent'].includes(body.mode)) return fail(400,'Unsupported Verifier policy');
      const row=await q('SELECT record FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?',owner,namespace,body.task_id).first();
      if (!row || JSON.parse(row.record).repository!==repository) return fail(404,'Task unavailable');
      if (body.mode==='manual') {
        await q(`DELETE FROM verifier_policies WHERE ${scope} AND task_id=?`,...args,body.task_id).run();
        return ok({policy:{mode:'manual'}});
      }
      const {model,thinking,expires_at,max_repairs=0}=body;
      if(!Number.isSafeInteger(max_repairs)||max_repairs<0||max_repairs>3) return fail(400,'Repair budget from zero to three required');
      try {validateExecutionSettings('codex',model,thinking);} catch {return fail(400,'Verifier model or thinking level unavailable');}
      if(!Number.isSafeInteger(expires_at)||expires_at<=now||expires_at>now+7*86400_000) return fail(400,'Explicit future expiry within seven days required');
      const configuration=JSON.stringify({mode:'independent',model,thinking,expires_at,max_repairs});
      await q(`INSERT INTO verifier_policies (owner_id,namespace,repository,task_id,id,configuration,expires_at)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(owner_id,namespace,repository,task_id)
        DO UPDATE SET id=excluded.id,configuration=excluded.configuration,expires_at=excluded.expires_at
        WHERE configuration<>excluded.configuration`,...args,body.task_id,crypto.randomUUID(),configuration,expires_at).run();
      return ok({policy:JSON.parse(configuration)});
    }
    case 'enroll': {
      if (access!=='owner' && access!=='scheduler') return fail(403,'Verifier owner access required');
      if (!isTaskId(body.task_id)||!isAttemptId(body.attempt_id)||!isRevision(body.revision)) return fail(400,'Exact Task candidate required');
      const taskRow=await q('SELECT * FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?',owner,namespace,body.task_id).first();
      if (!taskRow?.engine) return fail(404,'Task unavailable');
      const task=JSON.parse(taskRow.record), engine=JSON.parse(taskRow.engine), attempt=engine.attempts.at(-1);
      if (task.repository!==repository || engine.state!=='verifying' || attempt?.state!=='verifying' ||
          attempt.id!==body.attempt_id || attempt.candidate_revision!==body.revision || !isRevision(attempt.revision) ||
          attempt.revision===body.revision || !sessionId(attempt.session_id) || engine.pending_spec) return fail(409,'Current candidate with known implementation session required');
      const criteria=task.acceptance?.criteria;
      if (!Array.isArray(criteria)||!criteria.length||criteria.length>40||new Set(criteria.map(c=>c?.id)).size!==criteria.length||
          criteria.some(c=>!bounded(c?.id,100))) return fail(409,'Task has no stable acceptance criteria');
      const policy=access==='scheduler'?await q(`SELECT * FROM verifier_policies WHERE ${scope} AND task_id=? AND expires_at>?`,
        ...args,body.task_id,now).first():null;
      if(access==='scheduler'&&!policy) return fail(409,'Verifier policy expired or revoked');
      const snapshot=JSON.stringify({...(policy?{policy:JSON.parse(policy.configuration)}:{}),title:task.title,objective:task.objective,criteria,acceptance:task.acceptance,
        instructions:task.instructions,prerequisites:task.prerequisites,addenda:engine.addenda??[],
        spec_version:attempt.spec_version??engine.spec_version??1,base_revision:attempt.revision,
        implementation_session:attempt.session_id,revision:body.revision,branch:attempt.branch});
      if (snapshot.length>100_000) return fail(409,'Verifier specification is too large');
      await q(`INSERT INTO verifier_reviews (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,policy_id,state,snapshot,updated_at)
        SELECT ?,?,?,?,?,?,?,?,?,'queued',?,? FROM proposals p
        WHERE p.owner_id=? AND p.namespace=? AND p.task_id=? AND p.version=?
        ON CONFLICT DO NOTHING`,
        ...args,crypto.randomUUID(),body.task_id,taskRow.version,body.attempt_id,body.revision,policy?.id??null,snapshot,now,
        owner,namespace,body.task_id,taskRow.version).run();
      const enrolled=await q(`${select} WHERE ${whereScope} AND task_id=? AND task_version=? AND attempt_id=? AND revision=? AND policy_id IS ?`,
        ...args,body.task_id,taskRow.version,body.attempt_id,body.revision,policy?.id??null).first();
      return enrolled?.current ? ok({review:publicReview(enrolled,now)}) : fail(409,'Task advanced during enrollment');
    }
    case 'claim': {
      if (access!=='worker') return fail(403,'Independent verifier worker access required');
      if (!uuid(body.receipt)) return fail(400,'Stable claim receipt required');
      function claimBody(row) {
        return ok({claim:row?.state==='active'&&row.current&&row.lease_until>now ?
          {id:row.id,task_id:row.task_id,attempt_id:row.attempt_id,repository,lease_until:nowISO(row.lease_until),...JSON.parse(row.snapshot)}:null});
      }
      const byReceipt=()=>q(`${select} WHERE ${whereScope} AND receipt=?`,...args,body.receipt).first();
      let row=await byReceipt();
      if (row) return claimBody(row);
      if(taskValidate) {
        const {results:repairs}=await q(`${select} WHERE ${whereScope} AND state='repair-required'
          AND policy_id IS NOT NULL AND ${sourceCurrent}
          AND EXISTS (SELECT 1 FROM verifier_policies p WHERE p.owner_id=v.owner_id AND p.namespace=v.namespace
            AND p.repository=v.repository AND p.task_id=v.task_id AND p.id=v.policy_id AND p.expires_at>?
            AND json_extract(p.configuration,'$.max_repairs')>0)
          ORDER BY COALESCE(repair_checked_at,0),updated_at,id LIMIT 8`,...args,now).all();
        for(const repair of repairs) {
          const attempt=await taskOperation({db,owner,namespace,repository,access:'verifier',validate:taskValidate,
          projectAware:true,now,body:{op:'command',task_id:repair.task_id,expected_version:repair.task_version,operation_id:repair.id,
            action:{type:'continue_candidate',attempt_id:repair.attempt_id,revision:repair.revision}}});
          if(attempt.status===409) await q(`UPDATE verifier_reviews SET repair_checked_at=? WHERE ${scope} AND id=? AND report_digest=?`,
            now,...args,repair.id,repair.report_digest).run();
        }
      }
      const {results:eligible}=await q(`SELECT p.task_id,p.engine FROM verifier_policies k
        JOIN proposals p ON p.owner_id=k.owner_id AND p.namespace=k.namespace AND p.task_id=k.task_id
        WHERE k.owner_id=? AND k.namespace=? AND k.repository=? AND k.expires_at>?
          AND json_extract(p.engine,'$.state')='verifying'
          AND NOT EXISTS (SELECT 1 FROM verifier_reviews v WHERE v.owner_id=k.owner_id AND v.namespace=k.namespace
            AND v.repository=k.repository AND v.task_id=k.task_id AND v.task_version=p.version AND v.policy_id=k.id)
        ORDER BY p.created_at,p.task_id LIMIT 8`,...args,now).all();
      for(const item of eligible) {
        const attempt=JSON.parse(item.engine).attempts.at(-1);
        if (attempt?.candidate_revision) await verifierOperation({db,owner,namespace,repository,access:'scheduler',now,
          body:{op:'enroll',task_id:item.task_id,attempt_id:attempt.id,revision:attempt.candidate_revision}});
      }
      await q(`UPDATE verifier_reviews AS v SET state='active',receipt=?,
        lease_until=MIN(?,COALESCE(json_extract(snapshot,'$.policy.expires_at'),?)),updated_at=?
        WHERE ${whereScope} AND state='queued' AND ${sourceCurrent}
        AND (SELECT COUNT(*) FROM verifier_reviews r WHERE r.owner_id=v.owner_id AND r.namespace=v.namespace
          AND r.repository=v.repository AND r.state='active' AND r.lease_until>?)<2
        AND NOT EXISTS (SELECT 1 FROM verifier_reviews r WHERE r.owner_id=v.owner_id AND r.namespace=v.namespace
          AND r.repository=v.repository AND r.receipt=?)
        AND id=(SELECT q.id FROM verifier_reviews q JOIN proposals p ON p.owner_id=q.owner_id
          AND p.namespace=q.namespace AND p.task_id=q.task_id AND p.version=q.task_version
          WHERE q.owner_id=v.owner_id AND q.namespace=v.namespace AND q.repository=v.repository AND q.state='queued'
          AND (q.policy_id IS NULL OR EXISTS (SELECT 1 FROM verifier_policies k WHERE k.owner_id=q.owner_id
            AND k.namespace=q.namespace AND k.repository=q.repository AND k.task_id=q.task_id AND k.id=q.policy_id AND k.expires_at>?))
          ORDER BY q.updated_at,q.id LIMIT 1)`,body.receipt,now+leaseMs,now+leaseMs,now,...args,now,body.receipt,now).run();
      return claimBody(await byReceipt());
    }
    case 'report': {
      if (access!=='worker') return fail(403,'Independent verifier worker access required');
      if (!uuid(body.receipt)||!uuid(body.id)) return fail(400,'Exact review and claim receipt required');
      const read=()=>q(`${select} WHERE ${whereScope} AND id=? AND receipt=?`,...args,body.id,body.receipt).first();
      const row=await read();
      if (!row) return fail(404,'Verifier claim not found');
      if (!row.current) return fail(409,'Task advanced while verification was running');
      const report=validatedReport(body.report,JSON.parse(row.snapshot));
      if (!report) return fail(400,'Exact independent report with all criteria and supporting evidence required');
      const payload=JSON.stringify(report), digest=await sha256(payload);
      if (row.report_digest===digest) return ok({review:publicReview(row,now)});
      if (row.state!=='active'||row.lease_until<=now) return fail(409,'Verifier claim is expired or already resolved');
      await q(`UPDATE verifier_reviews AS v SET state=?,report=?,report_digest=?,updated_at=? WHERE ${whereScope}
        AND id=? AND receipt=? AND state='active' AND lease_until>? AND ${sourceCurrent}`,
        report.outcome,payload,digest,now,...args,body.id,body.receipt,now).run();
      const saved=await read();
      return saved?.report_digest===digest&&saved.current ? ok({review:publicReview(saved,now)}) : fail(409,'Task or verifier claim advanced');
    }
    default: return fail(400,'Unknown Verifier operation');
  }
}

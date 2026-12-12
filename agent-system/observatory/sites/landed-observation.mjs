import {observedAdvanceParent} from './landed-check-lineage.mjs';
import {isRevision} from './github.mjs';
import {githubAppRepositoryReader} from './github-app-reader.mjs';
import {githubIntegration} from './github-integration.mjs';
import {collectSentGenerationLanding} from './delivery-generation-merge.mjs';

const id = x => typeof x==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const taskId = x => typeof x==='string' && x.startsWith('task_') && id(x.slice(5));
const attemptId = x => typeof x==='string' && x.startsWith('attempt_') && id(x.slice(8));
const number = x => Number.isSafeInteger(x) && x>0;
const scopeRepo = x => ['Kgray44/Aetherwake','Kgray44/treasurehuntSoT'].includes(x);
const maxAge = 24*60*60_000;
const exact = (x,y) => JSON.stringify(x)===JSON.stringify(y);

// Only the server's protected merge observation path may mint this lease.
export function mintLandedObservation({run,repository,taskVersion,now}) {
  const file=run?.reviewed_source??run?.task, merge=run?.merge_attempt, pr=run?.evidence;
  const advance=run?.same_pull_advance;
  if(!scopeRepo(repository)||run?.repository!==repository||!id(run.id)||run.state!=='merged'||run.target!=='main'||
    run.policy?.approval!=='verified_delivery_defaults'||run.stopped||run.delivery_generation_advance||
    !number(taskVersion)||!Number.isSafeInteger(now)||
    !taskId(file?.id)||file.id!==run.task?.id||!attemptId(file?.attempt_id)||
    ![file.parent_sha,file.head_sha,file.tree_sha,merge?.base_sha,pr?.merged_sha].every(isRevision)||
    file.head_sha!==run.head_sha||merge.head_sha!==file.head_sha||!id(merge.id)||
    ['rejected','unavailable','failed'].includes(merge.status)||
    !number(run.pr_number)||pr.state!=='merged'||pr.pr_number!==run.pr_number||
    pr.observed_head!==file.head_sha||pr.tree_sha!==file.tree_sha||
    !Array.isArray(merge.checks)||merge.checks.length<1||merge.checks.length>100||
    merge.checks.some(x=>typeof x?.context!=='string'||!x.context||x.context.length>500||
      (x.app!==null&&x.app!==undefined&&!number(x.app))))return null;
  if(run.reviewed_source||advance) {
    if(advance?.status!=='observed'||advance.task_id!==file.id||advance.attempt_id!==file.attempt_id||
      advance.pr_number!==run.pr_number||advance.branch!==run.published_branch||
      advance.branch!=='aads/repair-pr/'+run.id||advance.lane_ruleset_id!==run.same_pull_lane?.ruleset_id||
      !number(advance.lane_ruleset_id)||!id(file.review_id)||file.review_id!==advance.review_id||
      observedAdvanceParent(advance)!==file.parent_sha||advance.prior!==run.task.head_sha||advance.base!==merge.base_sha||
      advance.candidate!==file.head_sha||advance.tree!==file.tree_sha)return null;
  } else if(!run.published_branch && typeof run.task.branch!=='string')return null;
  return {repository,integration_id:run.id,task_id:file.id,task_version:taskVersion,attempt_id:file.attempt_id,
    head:file.head_sha,tree:file.tree_sha,parent:file.parent_sha,pr:run.pr_number,landed:pr.merged_sha,
    merge_id:merge.id,branch:run.published_branch??run.task.branch,
    checks:merge.checks.map(({context,app})=>({context,app:app??null})),issued_at:now,expires_at:now+maxAge};
}

export async function landedObservationReader({env,repository,fetcher}) {
  const token=await githubAppRepositoryReader({issuer:env.ECC_GITHUB_CHECKS_APP_ID,
    installation:env.ECC_GITHUB_CHECKS_INSTALLATION_ID,secret:env.ECC_GITHUB_CHECKS_APP_PEM,repository,fetcher})();
  if(!token)return null;
  const {inspect,inspectLanded}=githubIntegration(fetcher,token,null,null,repository);
  return {inspect,inspectLanded};
}

export async function collectLandedObservation({db,owner,namespace,repository,body,read,clock=Date.now,enabled}) {
  const result=(status,data)=>({status,body:data});
  if(!enabled||!owner||namespace!=='live'||!scopeRepo(repository))return result(403,{error:'Landed observation unavailable'});
  if(!body||Object.keys(body).some(k=>!['integration_id','operation_id'].includes(k))||
    !id(body.integration_id)||!id(body.operation_id))return result(400,{error:'Exact integration and operation required'});
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  const row=await query(`SELECT r.record,r.version,p.version AS task_version
    FROM integration_runs r JOIN proposals p ON p.owner_id=r.owner_id AND p.namespace=r.namespace AND p.task_id=r.task_id
    WHERE r.owner_id=? AND r.namespace=? AND r.id=? AND r.state='merged'
      AND json_extract(r.record,'$.repository')=? AND json_extract(p.record,'$.repository')=?
      AND json_extract(r.record,'$.landed_observation.task_version')=p.version
      AND json_extract(r.record,'$.landed_observation.attempt_id')=json_extract(p.engine,'$.attempts[#-1].id')
      AND r.head_sha=json_extract(p.engine,'$.attempts[#-1].candidate_revision')
      AND json_extract(r.record,'$.landed_observation.head')=r.head_sha
      AND json_extract(r.record,'$.landed_observation.pr')=r.pr_number`,
    owner,namespace,body.integration_id,repository,repository).first();
  if (!row) {
    const generation=await collectSentGenerationLanding({db,owner,namespace,repository,
      integrationId:body.integration_id,operation_id:body.operation_id,read,clock});
    return generation?result(200,generation):result(404,{error:'No current prospective landed observation'});
  }
  const run=JSON.parse(row.record), grant=run.landed_observation, now=clock();
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(grant.issued_at)||grant.issued_at>now||grant.expires_at<=now||
    !exact(grant,mintLandedObservation({run,repository,now:grant.issued_at,taskVersion:row.task_version})))
    return result(409,{error:'Landed observation expired or no longer exact'});
  if(run.landed_ci&&run.landed_ci.state!=='pending')return result(200,{state:run.landed_ci.state,replayed:true});
  let native, proof;
  try {
    const reader=await read();
    if(!reader)return result(503,{state:'pending',reason:'authenticated_reader_unavailable'});
    native=await reader.inspect({...run,expected_base:run.merge_attempt.base_sha});
    if(native?.state==='merged'&&native.pr_number===grant.pr&&native.observed_head===grant.head&&
      native.tree_sha===grant.tree&&native.merged_sha===grant.landed)
      proof=await reader.inspectLanded(grant.landed,grant.tree,grant.checks);
  } catch {return result(503,{state:'pending',reason:'authenticated_reader_unavailable'});}
  if(!['passed','failed'].includes(proof?.state)||proof.head!==grant.landed||proof.tree!==grant.tree||
    !Array.isArray(proof.runs)||!proof.runs.length||proof.runs.length>100||!proof.runs.every(number))
    return result(200,{state:'pending',reason:'exact_landed_evidence_unavailable'});
  const finished=clock();
  if(!Number.isSafeInteger(finished)||finished<now||finished>=grant.expires_at)
    return result(409,{error:'Observation expired during provider read'});
  const checks={state:proof.state,head:proof.head,tree:proof.tree,runs:[...new Set(proof.runs)]};
  const at=new Date(finished).toISOString();
  const event={operation_id:body.operation_id,kind:'landed_ci_observed',source:'github-readback',
    head_sha:grant.head,pr_number:grant.pr,at};
  try {
    const updated=await query(`UPDATE integration_runs AS r SET version=version+1,updated_at=?,
        record=json_set(record,'$.landed_ci',json(?),'$.version',version+1),event=?
      WHERE r.owner_id=? AND r.namespace=? AND r.id=? AND r.state='merged' AND r.version=?
        AND r.task_id=? AND r.head_sha=? AND r.pr_number=?
        AND json_extract(r.record,'$.repository')=? AND json_extract(r.record,'$.landed_observation.expires_at')>?
        AND COALESCE(json_extract(r.record,'$.landed_ci.state'),'pending')='pending'
        AND EXISTS (SELECT 1 FROM proposals p WHERE p.owner_id=r.owner_id AND p.namespace=r.namespace AND p.task_id=r.task_id
          AND p.version=? AND json_extract(p.record,'$.repository')=?
          AND json_extract(p.engine,'$.attempts[#-1].id')=?
          AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=?) RETURNING version`,
      at,JSON.stringify(checks),JSON.stringify(event),owner,namespace,body.integration_id,row.version,
      grant.task_id,grant.head,grant.pr,repository,finished,grant.task_version,repository,grant.attempt_id,grant.head).first();
    return updated?result(200,{state:checks.state}):result(409,{error:'Exact observation changed before write'});
  } catch(error) {
    if(!/unique constraint/i.test(String(error)))throw error;
    return result(409,{error:'Observation operation already used'});
  }
}

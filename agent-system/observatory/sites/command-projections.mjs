import { projectOperation } from './projects.mjs';
import { activeWorkerAssignments, readTaskRows, storedTaskDispatch } from './task-engine.mjs';
import { readObservedTurnUsage } from '../src/engineering-token-accounting.mjs';
import { peekGitHub } from './github-cache.mjs';
import { activityHref } from '../src/github-activity.mjs';
import { planningRepository } from '../src/planning-source.mjs';
import { AUTH_REASON, capture, githubReader, isRevision, runItems } from './github.mjs';
import { redactText } from './intelligence/security.mjs';
import { verifierQuery } from './verifier-queries.mjs';
import { executionText } from './execution-ci-evidence.mjs';
import { activeRepair } from './source-repair.mjs';
import { taskHref } from '../src/task-workspace.mjs';
import { verifierRunHref } from '../src/verifier-routes.mjs';
import { briefingWindow,groupAttention,phaseNumber,projectRecommendations,singlePhaseMention,summarizeEvents } from './command-facts.mjs';

const readLimit=80;
const eventLimit=600;
const MAX_RECORDS=12;
const bounded=(value,length=180)=>typeof value==='string'?value.slice(0,length):null;
const safeTime=value=>Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const projectHref=id=>'#projects/'+id;
const mergeHref=id=>id?'#merge?task='+encodeURIComponent(id):'#merge';
const visibleGitHub=group=>['available','stale'].includes(group?.status)?group.items??[]:[];
const currentKinds=new Set(['blocked','failed','owner','repairing','security','authorization','policy']);
const wideList=(list,count=MAX_RECORDS)=>list.slice(0,count);
const safeJson=value=>JSON.parse(value??'null');
const recurringEvidenceText=value=>{
  if (typeof value!=='string' || value.length>4000) return '';
  const text=executionText(value,4000).replace(/\s+/g,' ').trim();
  return /\[(?:redacted|[^\]]*withheld[^\]]*)\]/i.test(text)?'':text;
};
const projectWords=value=>' '+String(value??'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' ';
const taskPriority={blocked:5,verifying:4,running:3,failed:2,ready:1};

function matchingProject(catalog,question) {
  const words=projectWords(question);
  const matches=catalog.flatMap(project=>{
    const name=projectWords(project.name);
    const alias=name.replace(/^ project /,' ');
    const match=[name,alias].find(candidate=>candidate.trim().length>=3&&words.includes(candidate));
    return match?[{id:project.id,match}]:[];
  });
  const exact=matches.filter(candidate=>!matches.some(other=>other.id!==candidate.id&&other.match!==candidate.match&&other.match.includes(candidate.match)));
  return exact.length===1?exact[0].id:null;
}

function namedPhase(milestones,question) {
  const requested=projectWords(question);
  const matches=new Set();
  for(const {name} of milestones) {
    const phase=phaseNumber(name);
    if(!phase) continue;
    const label=name.replace(/^.*?\bphase[\s_-]+[\p{L}\d]+[\s:–—-]*/iu,'').trim();
    if(label.length>=5&&requested.includes(projectWords(label))) matches.add(phase);
  }
  return matches.size===1?[...matches][0]:null;
}

function planningPullReferences(rows,projectId,taskId,repository,phase) {
  if(!phase||(!projectId&&!taskId)) return [];
  const found=new Map();
  for(const row of rows) {
    if(projectId?row.project_id!==projectId:row.task_id!==taskId) continue;
    const task=safeJson(row.record);
    if(phaseNumber(task.title)!==String(phase)) continue;
    for(const ref of task.requirements??[]) {
      if(ref.kind!=='pull_request'||!isRevision(ref.revision)) continue;
      const prefix='https://github.com/'+repository.toLowerCase()+'/pull/';
      const uri=typeof ref.uri==='string'?ref.uri.toLowerCase():'';
      const number=uri.startsWith(prefix)?uri.slice(prefix.length):'';
      if(/^[1-9]\d{0,14}$/.test(number)) found.set(number+':'+ref.revision,{number:Number(number),revision:ref.revision});
    }
  }
  return [...found.values()].slice(0,2);
}

function activeDeliverySteps(run,now) {
  if(run.stopped||['merged','deployed'].includes(run.state)) return [];
  const reserved=(operation,at)=>operation?.status==='reserved'&&Date.parse(at)>now-45000;
  const steps=[];
  if(reserved(run.publication,run.publication?.at)) steps.push('Opening a pull request');
  if(reserved(run.merge_attempt,run.merge_attempt?.requested_at)) steps.push('Submitting a merge');
  if(run.transfer?.status==='sending'&&Date.parse(run.transfer.expires_at)>now) steps.push('Publishing candidate changes');
  const repair=activeRepair(run);
  if(repair?.status==='running'&&Date.parse(repair.expires_at)>now) steps.push('Repairing candidate changes');
  const rerun=run.repair_attempts?.at(-1);
  if(reserved(rerun,rerun?.at)) steps.push('Requesting a CI rerun');
  return steps;
}

function scopedProjectTasks(groups) {
  const labels=new Map(groups.flatMap(group=>group.tasks.map(task=>[task.id,task.title])));
  return groups.flatMap(group=>{
    const gates=new Map(group.dependencies.map(gate=>[gate.milestone_id,gate]));
    return group.tasks.map(task=>({...task,projectName:group.name,blockers:task.blockers.map(blocker=>{
      const gate=blocker.type==='milestone'?gates.get(blocker.id):null;
      return gate?{...blocker,name:gate.name,href:projectHref(gate.project_id)}:
        blocker.type==='task'&&labels.has(blocker.id)?{...blocker,name:labels.get(blocker.id)}:blocker;
    })}));
  });
}

export function commandReads({db,scope,changes,fetcher,readToken,signal,memorySearch,now=Date.now()}) {
  const {owner,namespace,repository,applicationId}=scope;
  const application={id:applicationId,repository};
  const q=(sql,...args)=>db.prepare(sql).bind(owner,namespace,...args);
  const all=async(sql,...args)=>(await q(sql,...args).all()).results;
  const queries={};
  const readOnce=(key,fn)=>queries[key]??=fn();
  const timestamp=new Date(Math.floor(now/60_000)*60_000).toISOString();

  const taskRows=()=>readOnce('task-rows',()=>readTaskRows({db,owner,namespace,now,reconcileExpired:false}));
  const listTasks=()=>readOnce('tasks',async()=>{
    const rows=await taskRows();
    const rowMap=new Map(rows.map(row=>[row.task_id,row]));
    return rows.map(row=>{
      const task=safeJson(row.record), lifecycle=safeJson(row.engine);
      const dispatch=storedTaskDispatch(row,rowMap,now);
      return {
        id:row.task_id,title:bounded(task.title),objective:bounded(task.objective,280),
        projectId:row.project_id, category:task.primary_category??task.category??null, state:dispatch.state, acceptance:task.owner_acceptance, version:row.version,
        blockers:dispatch.blockers??[], href:taskHref(row.task_id),
        attempts:wideList((lifecycle?.attempts??[]).slice().reverse().map(item=>({
          id:item.id,state:item.state,revision:item.candidate_revision??item.revision??null,failureKind:item.failure_kind??null,
          startedAt:item.started_at??null,finishedAt:item.finished_at??null,
        })),6),
      };
    });
  });
  const failureDetails=(task,row)=>{
    const attempt=safeJson(row?.engine)?.attempts?.at(-1);
    return {...task, failureReason:typeof attempt?.failure==='string'?redactText(attempt.failure).slice(0,320):null};
  };
  const githubCache=()=>readOnce('github-cache',async()=>{
    if (namespace!=='live') return null;
    const {snapshot}=await peekGitHub(db,readToken,now,repository);
    return snapshot;
  });
  const readGitHub=async()=>{
    const snapshot=await githubCache();
    if(!snapshot) return null;
    if (['rejected','missing','unverified'].includes(snapshot.api?.authentication)) return null;
    return snapshot;
  };
  const activeGitHubCi=async()=>{
    const snapshot=await githubCache();
    const cached=(await readGitHub())?.ci;
    const available=cached?.status==='available';
    const queued=available?visibleGitHub(cached).filter(run=>['queued','requested','waiting','pending'].includes(run.status??run.state)).length:null;
    if(snapshot&&fetcher&&readToken&&snapshot.api?.authentication!=='rejected'&&!(snapshot.retry_at>now)) {
      const timeout=AbortSignal.timeout(4500);
      const reader=githubReader(fetcher,signal?AbortSignal.any([signal,timeout]):timeout,readToken,()=>now,snapshot.api,0,repository);
      const live=await capture(async()=>{
        const {data}=await reader.get('/actions/runs?status=in_progress&per_page=6',192*1024);
        const items=runItems(data.workflow_runs,repository);
        if(!Number.isSafeInteger(data.total_count)||items.length!==Math.min(data.total_count,6)||items.length!==data.workflow_runs.length||
          items.some(run=>run.status!=='in_progress')) throw new Error('Invalid active workflow response');
        return {items,count:data.total_count};
      });
      if(live.status==='available') return {...live,queued,observedAt:timestamp,source:'Filtered GitHub Actions list'};
      if(live.reason===AUTH_REASON||live.reason==='GitHub HTTP 404') {
        return {items:[],count:null,queued:null,status:'unavailable',observedAt:null,source:'GitHub Actions access unavailable'};
      }
    }
    const items=available?visibleGitHub(cached).filter(run=>(run.status??run.state)==='in_progress'):[];
    return {items,queued,count:available?items.length:null,status:cached?.status??'unavailable',observedAt:cached?.observed_at??null,
      source:'Recent GitHub CI snapshot'};
  };
  const projectCatalog=()=>readOnce('project-catalog',()=>all(
    "SELECT id, json_extract(metadata, '$.name') AS name FROM projects WHERE owner_id=? AND namespace=? ORDER BY id"));
  async function namedProject(question) {
    return matchingProject(await projectCatalog(),question);
  }
  async function resolveProject(selector) {
    const catalog=await projectCatalog();
    return catalog.find(project=>project.id===selector)?.id??matchingProject(catalog,selector);
  }
  function listProjects(id,includeSubtree=false) {
    return readOnce('project:'+String(id??'')+':'+includeSubtree,async()=>{
      const response=await projectOperation({db,owner,namespace,application,body:id?{op:'get',id}:{op:'list'},includeSubtree});
      return response.status===200?response.body:null;
    });
  }
  const verification=async task=>all(
    "SELECT id,task_id,attempt_id,revision,state,updated_at,report_digest FROM verifier_reviews WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND COALESCE(json_extract(snapshot,'$.purpose'),'full')='full' ORDER BY updated_at DESC LIMIT 12",repository,task);
  const verifierRead=params=>verifierQuery({db,owner,namespace,repository,params:new URLSearchParams(params),dispatch:false,now});
  const verifierOperations=()=>readOnce('verifier-operations',()=>verifierRead({view:'operations'}));
  const verifierSummary=()=>readOnce('verifier-overview',async()=>{
    const [dashboard,operations,history]=await Promise.all([verifierRead({view:'dashboard'}),verifierOperations(),verifierRead({view:'history'})]);
    if(dashboard.status!==200||operations.status!==200||history.status!==200) return null;
    const {metrics,definitions}=dashboard.body;
    const {active,queue,workers}=operations.body;
    const liveRuns=[...active,...queue.slice(0,3)];
    const liveIds=new Set(liveRuns.map(run=>run.id));
    const recent=history.body.reviews.slice(0,5).filter(run=>!liveIds.has(run.id));
    return {summary:{title:'Verifier dashboard',total:metrics.total,running:metrics.running,queued:metrics.queued,
      passed:metrics.passed,failed:metrics.failed,blocked:metrics.blocked,interrupted:metrics.interrupted,
      pass_rate:metrics.pass_rate,pass_sample:metrics.pass_sample,pass_rate_definition:definitions.pass_rate,
      average_duration_ms:metrics.average_duration_ms,duration_sample:metrics.duration_sample,
      verifier_workers_with_recent_heartbeat:workers.filter(worker=>now-worker.last_seen_at<=120000).length,
      coverage:'All retained Verifier runs in this repository. Active, queued, and recent rows are a bounded sample.'},
    runs:[...liveRuns,...recent].slice(0,8).map(run=>({id:run.id,task_id:run.task_id,revision:run.revision,
      title:bounded(run.title),state:run.state,outcome:run.outcome,objectives:run.objectives}))};
  });
  const runningWork=()=>readOnce('running-work',async()=>{
    const [tasks,rows,verifier,deliveries,ci]=await Promise.all([
      listTasks(),taskRows(),verifierOperations(),
      all(`SELECT id,task_id,pr_number,version,record FROM integration_runs WHERE owner_id=? AND namespace=?
        AND json_extract(record,'$.repository')=? AND state NOT IN ('merged','deployed')
        AND (json_extract(record,'$.publication.status')='reserved' OR json_extract(record,'$.merge_attempt.status')='reserved'
          OR json_extract(record,'$.transfer.status')='sending' OR json_extract(record,'$.source_repairs[#-1].status')='running'
          OR json_extract(record,'$.repair_attempts[#-1].status')='reserved') ORDER BY updated_at DESC,id LIMIT 81`,repository),
      activeGitHubCi(),
    ]);
    const titles=new Map(tasks.map(task=>[task.id,task.title]));
    const leases=new Map(rows.map(row=>[row.task_id,safeJson(row.engine)?.attempts?.at(-1)?.lease_until]));
    const reported=tasks.filter(task=>['running','pausing','cancelling'].includes(task.state));
    const active=reported.filter(task=>!Number.isFinite(leases.get(task.id))||leases.get(task.id)>now);
    const reviews=verifier.status===200?verifier.body.active:null;
    const operations=deliveries.slice(0,80).flatMap(row=>{
      const steps=activeDeliverySteps(safeJson(row.record),now);
      return steps.length?[{id:row.id,task_id:row.task_id,version:row.version,title:titles.get(row.task_id)??'Delivery operation',
        pr_number:row.pr_number,steps}]:[];
    });
    return {summary:{title:'Current workspace activity',tasks:active.length,expired_task_executions:reported.length-active.length,
      verifier_runs:verifier.status===200?verifier.body.active_count:null,
      verifier_queued:verifier.status===200?verifier.body.queue_count:null,
      delivery_operations:operations.reduce((sum,row)=>sum+row.steps.length,0),delivery_truncated:deliveries.length>80,
      github_ci:ci.count,github_ci_queued:ci.queued,
      github_ci_last_observed:ci.observedAt,github_ci_coverage:ci.status,github_ci_source:ci.source,
      coverage:'Current application and repository only. The filtered GitHub Actions list covers all reported in-progress runs and includes up to six examples. A fallback CI snapshot covers only its recent sample. Delivery counts reflect recorded active operations. Categories can overlap.'},
    tasks:active.slice(0,6),verifierRuns:(reviews??[]).slice(0,6).map(run=>({id:run.id,task_id:run.task_id,revision:run.revision,
      title:bounded(run.title),state:run.state,objectives:run.objectives})),delivery:operations.slice(0,6),
    ci:ci.items.slice(0,6).map(run=>({id:run.id,title:bounded(run.workflow??run.label),revision:run.revision,attempt:run.attempt,
      pull_requests:run.pull_requests??[],state:'in_progress',coverage:ci.status}))};
  });
  const delivery=async task=>(await all(
    'SELECT id,task_id,head_sha,pr_number,state,version,updated_at,record FROM integration_runs WHERE owner_id=? AND namespace=? AND task_id=? ORDER BY updated_at DESC LIMIT 12',task))
    .map(({record,...row})=>{
      const item=safeJson(record);
      return {...row,reason:bounded(item?.evidence?.reason,80), mergedSha:item?.evidence?.merged_sha??null,
        checks:wideList(item?.evidence?.checks??[],8).map(check=>({name:bounded(check.name),state:check.conclusion??check.state})),
        logFacts:wideList(item?.log_diagnostics?.facts??[],8).map(fact=>({kind:bounded(fact.kind,40),code:typeof fact.code==='number'?fact.code:bounded(fact.code,80)})),
        href:mergeHref(task)};
    });
  const projectSummary=async (id,includeSubtree)=>{
    const data=await listProjects(id,includeSubtree);
    if(!data) return null;
    const {project,tasks:linkedTasks,milestones,integrations,progress,aggregate_progress,history,telemetry,dependencies}=data;
    const tasks=scopedProjectTasks(data.subtree??[{name:project.name,tasks:linkedTasks,dependencies}]);
    const dependencyCounts=new Map();
    for (const task of tasks) for (const blocker of task.blockers) {
      const key=blocker.type+':'+blocker.id;
      const prior=dependencyCounts.get(key);
      dependencyCounts.set(key,{...blocker,count:(prior?.count??0)+1});
    }
    const sharedDependencies=[...dependencyCounts.values()].filter(item=>item.count>1)
      .sort((a,b)=>b.count-a.count).slice(0,6);
    return {sharedDependencies,project:{id,name:project.name,version:project.version,updatedAt:project.updated_at,
      state:project.status,objective:bounded(project.objective,450),technicalState:bounded(project.technical_state),
      ownerReview:bounded(project.owner_review),href:projectHref(id)},
      progress,aggregateProgress:aggregate_progress,telemetry,
      tasks:wideList(tasks.slice().sort((a,b)=>(taskPriority[b.state]??0)-(taskPriority[a.state]??0))),
      milestones:wideList(milestones).map(({id,name,status,version,acceptance})=>({id,name,status,version,
        ...(includeSubtree&&acceptance?{acceptance:bounded(acceptance,480)}:{})})),
      integrations:wideList(integrations).map(item=>({...item,href:mergeHref(item.task_id)})),
      history:wideList(history.slice().reverse(),6),
      recommendations:projectRecommendations({project,tasks,milestones}),
      coverage:includeSubtree?'Project and subproject records. Detailed Task rows prioritize blocked and verifying work.':
        'Direct records and canonical subtree totals. Detailed Task rows describe direct Project membership.',
    };
  };
  async function blockers(projectId) {
    const detail=projectId?await listProjects(projectId,true):null;
    if(projectId&&!detail) return null;
    const tasks=detail?scopedProjectTasks(detail.subtree):await listTasks();
    const names=new Map(tasks.map(task=>[task.id,task.title]));
    const blocked=tasks.filter(task=>task.state==='blocked'||task.blockers.length>0);
    return {project:detail?{id:detail.project.id,name:detail.project.name,version:detail.project.version}:null,
      taskCount:tasks.length,subprojectCount:detail?detail.subtree.length-1:0,
      unacceptedIntegrated:detail?.subtree.flatMap(group=>group.milestones).filter(milestone=>milestone.status==='integrated').length??0,
      total:blocked.length,tasks:wideList(blocked,8).map(task=>({
        id:task.id,title:bounded(task.title),...(task.projectName?{projectName:task.projectName}:{}),state:task.state,version:task.version,
        blockers:wideList(task.blockers,5).map(blocker=>({...blocker,
          name:bounded(blocker.name??(blocker.type==='task'?names.get(blocker.id):null))})),
      }))};
  }
  const recentInterval=()=>({start:new Date(Date.parse(timestamp)-86_400_000).toISOString(),end:timestamp,timezone:'UTC'});
  async function usageFor(interval) {
    const rows=await all("SELECT t.task_id,t.received_at,CASE WHEN LENGTH(t.payload)<=262144 THEN t.payload END AS payload FROM task_telemetry t JOIN proposals p USING (owner_id,namespace,task_id) WHERE t.owner_id=? AND t.namespace=? AND t.received_at>=? ORDER BY t.received_at DESC LIMIT 21",interval.start);
    const totals={input:0,cached:0,output:0,reportedTurns:0};
    const seen=new Set();
    for (const row of rows.slice(0,20)) {
      for (const event of safeJson(row.payload)?.events??[]) {
        if (event.repository!==repository||event.task_id!==row.task_id||event.occurred_at<interval.start||event.occurred_at>=interval.end||event.kind!=='measurement') continue;
        const key=event.task_id+':'+event.attempt_id+':'+event.event_id;
        if(seen.has(key))continue;
        const {inputTokens:input,cachedInputTokens:cached,outputTokens:output}=readObservedTurnUsage(event);
        if (![input,cached,output].every(item=>Number.isSafeInteger(item)&&item>=0)||cached>input) continue;
        seen.add(key);
        totals.input+=input;totals.cached+=cached;totals.output+=output;totals.reportedTurns++;
      }
    }
    return {observed:totals.reportedTurns?totals:null,sourceRows:Math.min(rows.length,20),truncated:rows.length>20||rows.some(row=>row.payload===null),cost:null};
  }
  async function overview(interval) {
    const [tasks,github,workers,taskEvents,verifierEvents,integrationEvents,usage,currentIntegrations]=await Promise.all([
      listTasks(),readGitHub(),
      all('SELECT worker_id,seen_at,state FROM task_worker_liveness WHERE owner_id=? AND namespace=? AND seen_at>=? ORDER BY seen_at DESC LIMIT 81',now-86_400_000),
      all("SELECT task_id,version,json_extract(event,'$.kind') AS kind,json_extract(event,'$.state') AS state,json_extract(event,'$.attempt_id') AS attempt_id,json_extract(event,'$.at') AS at FROM task_engine_events WHERE owner_id=? AND namespace=? AND json_extract(event,'$.at')>=? AND json_extract(event,'$.at')<? ORDER BY at DESC,task_id,version DESC LIMIT 601",interval.start,interval.end),
      all("SELECT r.id,r.task_id,r.revision,r.state,e.kind,e.recorded_at FROM verifier_run_events e JOIN verifier_reviews r ON r.owner_id=e.owner_id AND r.namespace=e.namespace AND r.repository=e.repository AND r.id=e.review_id WHERE e.owner_id=? AND e.namespace=? AND e.repository=? AND e.kind IN ('finalized','execution_interrupted') AND COALESCE(json_extract(r.snapshot,'$.purpose'),'full')='full' AND e.recorded_at>=? AND e.recorded_at<? ORDER BY e.recorded_at DESC,r.id LIMIT 601",repository,Date.parse(interval.start),Date.parse(interval.end)),
      all("SELECT r.id,r.task_id,r.pr_number,e.version,json_extract(e.event,'$.state') AS state,json_extract(e.event,'$.kind') AS kind,json_extract(e.event,'$.at') AS at,(SELECT json_extract(prior.event,'$.state') FROM integration_events prior WHERE prior.owner_id=e.owner_id AND prior.namespace=e.namespace AND prior.integration_id=e.integration_id AND prior.version=e.version-1) AS previous_state FROM integration_events e JOIN integration_runs r ON r.owner_id=e.owner_id AND r.namespace=e.namespace AND r.id=e.integration_id WHERE e.owner_id=? AND e.namespace=? AND json_extract(e.event,'$.at')>=? AND json_extract(e.event,'$.at')<? ORDER BY at DESC,r.id,e.version DESC LIMIT 601",interval.start,interval.end),
      usageFor(interval),
      all("SELECT id,task_id,pr_number,state,updated_at,record FROM integration_runs WHERE owner_id=? AND namespace=? AND state IN ('blocked','repairing') ORDER BY updated_at DESC,id LIMIT 601"),
    ]);
    const events=[];
    const titles=new Map(tasks.map(task=>[task.id,task.title]));
    const taskVersions=new Map(tasks.map(task=>[task.id,task.version]));
    const assignments=activeWorkerAssignments(await taskRows(),now);
    const executingTasks=[...assignments].flatMap(([workerId,taskIds])=>taskIds.map(id=>({
      id,title:titles.get(id),version:taskVersions.get(id),workerId,
    }))).sort((a,b)=>a.id.localeCompare(b.id));
    function add(id,kind,subject,at,href,title) {
      if (kind&&at) events.push({id,kind,subject,at,href,title});
    }
    for (const item of taskEvents.slice(0,eventLimit)) {
      const kind=['lease_expired','attempt_time_limit_reached'].includes(item.kind)?'interrupted':
        item.state==='completed'||item.state==='accepted'?'completed':item.state==='failed'?'failed':null;
      add('task:'+item.task_id+':'+item.version,kind,item.task_id,item.at,taskHref(item.task_id),titles.get(item.task_id));
    }
    for (const item of verifierEvents.slice(0,eventLimit)) {
      const kind=item.kind==='execution_interrupted'?'interrupted':item.state==='passed'?'verified':['repair-required','rejected'].includes(item.state)?'failed':null;
      add('verify:'+item.id+':'+item.kind,kind,item.id,new Date(item.recorded_at).toISOString(),verifierRunHref(item.id,item.task_id),titles.get(item.task_id));
    }
    const arrived=new Set();
    for (const item of visibleGitHub(github?.pulls)) {
      if(!item.merged_at||!Number.isSafeInteger(item.number)) continue;
      const key='pr:'+item.number;
      add(key,'merged',key,safeTime(item.merged_at),activityHref('pulls',item.number),bounded(item.title??item.label));
      arrived.add(key);
    }
    for (const item of integrationEvents.slice(0,eventLimit)) {
      const key=item.pr_number?'pr:'+item.pr_number:item.id;
      if (item.state==='merged'&&arrived.has(key)) continue;
      const kind=item.state==='merged'?'merged':item.state==='repairing'?'repairing':
        item.previous_state==='repairing'&&item.state==='merge_ready'?'recovered':null;
      add('integration:'+item.id+':'+item.version,kind,key,item.at,mergeHref(item.task_id),titles.get(item.task_id));
    }
    const current=tasks.filter(task=>['running','pausing','cancelling','verifying','blocked','failed','completed'].includes(task.state)||
      task.blockers.length>0).map(task=>({id:task.id,title:task.title,state:task.state,blockers:task.blockers,href:task.href}));
    const liveDelivery=currentIntegrations.slice(0,eventLimit).map(row=>{
      const run=safeJson(row.record), reason=run.evidence?.reason;
      const review=run.source_repairs?.at(-1)?.status==='awaiting_review';
      const kind=['identity','repository_or_credential'].includes(reason)?'security':
        reason==='permission'?'authorization':reason==='policy'?'policy':review?'owner':row.state;
      return {id:'current-delivery:'+row.id,subject:row.id,kind,href:mergeHref(row.task_id),at:row.updated_at,
        title:titles.get(row.task_id)??(row.pr_number?'Pull request #'+row.pr_number:'Delivery record')};
    });
    const attention=groupAttention([
      ...events.filter(item=>currentKinds.has(item.kind)),
      ...liveDelivery,
      ...current.filter(item=>item.state==='verifying'||item.state==='blocked'||item.blockers.length).map(item=>({
        id:'current:'+item.id,subject:item.id,title:item.title,href:item.href,at:timestamp,
        kind:item.blockers.length||item.state==='blocked'?'blocked':'owner',
      })),
    ]);
    return {interval,usage,...summarizeEvents(events,interval),attention:attention.filter(item=>item.mandatory).concat(
      attention.filter(item=>!item.mandatory).slice(0,16)),asOf:timestamp,
      active:current.filter(item=>['running','pausing','cancelling'].includes(item.state)).length,
      blocked:current.filter(item=>item.state==='blocked'||item.blockers.length).length,
      workers:workers.slice(0,readLimit).map(worker=>({id:worker.worker_id,state:worker.state,
        heartbeat:new Date(worker.seen_at).toISOString(),fresh:now-worker.seen_at<=60_000})),
      workerAssignments:{assignedWorkers:assignments.size-Number(assignments.has(null)),
        unidentifiedTasks:assignments.get(null)?.length??0,tasks:executingTasks.slice(0,6)},
      coverage:{application:applicationId, repository,taskRegistry:tasks.length,
        github:github?.pulls?.status??'unavailable',githubAt:github?.pulls?.observed_at??null,
        truncated:[taskEvents,verifierEvents,integrationEvents,currentIntegrations].some(items=>items.length>eventLimit),
        notes:['GitHub coverage is the recent repository snapshot. ECC merge events refer to recorded merge evidence.',
          'Verifier rows reflect their last recorded outcome. Late evidence appears the next time this interval is read.',
          'Usage covers reported token observations from recent synchronized traces. Cost is unavailable in this projection.']},
    };
  }
  async function repositoryOverview() {
    const github=await readGitHub();
    if(!github) return null;
    const runs=wideList(visibleGitHub(github.ci)).map(item=>({
      id:item.id,name:bounded(item.workflow??item.label),state:item.state,revision:item.revision,attempt:item.attempt,
      elapsedMs:item.created_at&&item.updated_at&&item.status==='completed'?Math.max(0,Date.parse(item.updated_at)-Date.parse(item.created_at)):null,
      href:activityHref('runs',item.id),
    }));
    const longestRuns=runs.filter(run=>run.elapsedMs!=null).sort((a,b)=>b.elapsedMs-a.elapsedMs).slice(0,4);
    return {main:github.main?.revision??null,observedAt:github.checked_at,longestRuns,
      pullRequests:wideList(visibleGitHub(github.pulls)).map(item=>({id:item.number,title:bounded(item.title??item.label),state:item.state,href:activityHref('pulls',item.number)})),
      runs,coverage:'Recent cached GitHub activity. Run elapsed time includes queue and execution.'};
  }
  const lookup={
    overview:()=>overview(recentInterval()),
    attention:async({problemsOnly})=>{
      const data=await overview(recentInterval());
      return {items:problemsOnly?data.attention.filter(({kind})=>kind!=='owner'):data.attention,
        truncated:data.coverage.truncated,problemsOnly};
    },
    blockers:({projectId})=>blockers(projectId),
    briefing:subject=>overview(briefingWindow(subject)),
    projects:async()=>{
      const data=await listProjects();
      return {projects:wideList(data.projects).map(item=>({id:item.id,name:item.name,state:item.status,version:item.version,
        parent:item.parent_project_id,progress:item.progress,aggregateProgress:item.aggregate_progress,href:projectHref(item.id)})),
        roots:data.projects.filter(item=>!item.parent_project_id).length,unassigned:data.unassigned_tasks,
        coverage:'Current application only. Subproject totals are shown with their parent, and do not represent additional work.'};
    },
    project:({id,question})=>projectSummary(id,Boolean(question)),
    task:async({id})=>{
      const task=(await listTasks()).find(item=>item.id===id);
      return task?failureDetails(task,(await taskRows()).find(row=>row.task_id===id)):null;
    },
    'task-failures':async({taskIds=[],projectId})=>{
      const tasks=(await listTasks()).filter(task=>task.state==='failed'&&(!projectId||task.projectId===projectId)&&
        (!taskIds.length||taskIds.includes(task.id)));
      const rows=new Map((await taskRows()).map(row=>[row.task_id,row]));
      return {total:tasks.length,fromConversation:taskIds.length>0,
        tasks:tasks.slice(0,6).map(task=>failureDetails(task,rows.get(task.id)))};
    },
    'task-search':async({question,taskId,projectId})=>{
      const tasks=await listTasks();
      const target=tasks.find(task=>task.id===taskId);
      const terms=[question,target?.title,target?.objective].filter(Boolean).join(' ').toLowerCase();
      const common=new Set(['what','which','task','tasks','show','work','with','this','that','when','related','should','currently','happened','details','detail','tell','everything','about']);
      const words=[...new Set(terms.match(/[a-z0-9_-]{4,}/g)??[])].filter(word=>!common.has(word)).slice(0,24);
      return wideList(tasks.filter(task=>task.id!==target?.id).map(task=>{
        const search=[task.title,task.objective,task.state,task.id].join(' ').toLowerCase();
        const project=(target?.projectId??projectId)===task.projectId&&Boolean(task.projectId);
        const category=Boolean(target?.category&&target.category===task.category);
        const matched=words.filter(word=>search.includes(word)).slice(0,8);
        const score=matched.length+Number(project)*2+Number(category);
        return {task:{...task,relatedEvidence:{sharedProject:project,sharedCategory:category,matchedTerms:matched}},score};
      }).filter(entry=>entry.score).sort((a,b)=>b.score-a.score).map(entry=>entry.task),8);
    },
    'verification-patterns':async()=>{
      const rows=await all(`SELECT id,task_id,revision,COALESCE(completed_at,updated_at) AS observed_at,
        json_extract(report,'$.criteria') AS outcomes,json_extract(snapshot,'$.criteria') AS criteria
        FROM verifier_reviews WHERE owner_id=? AND namespace=? AND repository=?
          AND state IN ('repair-required','rejected') AND cancelled_at IS NULL AND diagnostic_request_id IS NULL
          AND COALESCE(json_extract(snapshot,'$.purpose'),'full')='full'
        ORDER BY observed_at DESC,id LIMIT 40`,repository);
      const groups=new Map();
      for (const row of rows) {
        const outcomes=safeJson(row.outcomes);
        const criteria=safeJson(row.criteria);
        if (!Array.isArray(outcomes) || !Array.isArray(criteria) || !Number.isSafeInteger(row.observed_at) || !isRevision(row.revision)) continue;
        const observedDate=new Date(row.observed_at);
        if (!Number.isFinite(+observedDate)) continue;
        const observedAt=observedDate.toISOString();
        for (const outcome of outcomes.filter(item=>item?.status==='failed')) {
          const description=criteria.find(item=>item?.id===outcome.id)?.description;
          const criterion=recurringEvidenceText(description);
          const finding=recurringEvidenceText(outcome.finding);
          if (!criterion || !finding) continue;
          const key=JSON.stringify([criterion,finding]);
          const group=groups.get(key)??{criterion,finding,candidates:new Map()};
          // Keep the earliest receipt in the sample for each unique candidate revision.
          group.candidates.set(row.revision,{
            id:row.id,task_id:row.task_id,revision:row.revision,criterion_id:outcome.id,observedAt,
          });
          groups.set(key,group);
        }
      }
      return [...groups.values()].filter(group=>group.candidates.size>1).map(group=>{
        const reviews=[...group.candidates.values()].sort((a,b)=>b.observedAt.localeCompare(a.observedAt)||a.id.localeCompare(b.id));
        const distinctTasks=new Set(reviews.map(review=>review.task_id)).size;
        return {criterion:bounded(group.criterion,220),finding:bounded(group.finding,300),
          reviews:reviews.slice(0,3),outcomes:reviews.length,distinctTasks,
          firstObservedAt:reviews.at(-1).observedAt,lastObservedAt:reviews[0].observedAt,
          coverage:'Matching requirement and reported finding on distinct candidates among up to 40 recent independent reviews. A common cause has not been established.'};
      }).sort((a,b)=>b.distinctTasks-a.distinctTasks||b.outcomes-a.outcomes||b.lastObservedAt.localeCompare(a.lastObservedAt)).slice(0,4);
    },
    verification:async({id})=>(await verification(id)).map(row=>({...row,href:verifierRunHref(row.id,row.task_id)})),
    'verifier-overview':verifierSummary,
    'running-work':runningWork,
    'verifier-run':async({id})=>{
      const result=await verifierRead({view:'run',run_id:id});
      if(result.status!==200) return null;
      const review=result.body.review;
      return {id:review.id,task_id:review.task_id,revision:review.revision,title:bounded(review.title),state:review.state,
        outcome:review.outcome,current:review.current,authority:review.authority,objectives:review.objectives,
        interruption:bounded(review.interruption_reason),
        findings:review.findings.slice(0,8).map(item=>({title:bounded(item.title),status:item.status,summary:bounded(item.summary,520)})),
        href:verifierRunHref(review.id,review.task_id)};
    },
    delivery:({id})=>delivery(id),
    repository:()=>repositoryOverview(),
    'planning-docs':async({question,priorPlanningQuestion,projectId,taskId,phase,phaseQuestion,planned})=>{
      if(repository.toLowerCase()!==planningRepository.toLowerCase()||!changes) return null;
      const [project,task,milestones]=await Promise.all([
        projectId?projectCatalog().then(projects=>projects.find(item=>item.id===projectId)):null,
        taskId?listTasks().then(tasks=>tasks.find(item=>item.id===taskId)):null,
        planned&&projectId?readOnce('phase-names:'+projectId,()=>all(
          'SELECT name FROM milestones WHERE owner_id=? AND namespace=? AND project_id=? ORDER BY updated_at,id LIMIT 80',projectId)):[],
      ]);
      const latestName=namedPhase(milestones,phaseQuestion);
      const latestNumber=singlePhaseMention(phaseQuestion);
      const queryName=namedPhase(milestones,question);
      const conflictingCues=latestName&&latestNumber&&latestName!==latestNumber;
      const phaseTarget=conflictingCues?phase??queryName:latestName??latestNumber??queryName??phase??phaseNumber(question);
      if(conflictingCues&&!phaseTarget) return null;
      const linkedPulls=phaseTarget&&(project||task)
        ?planningPullReferences(await taskRows(),project?.id,task?.id,repository,phaseTarget):[];
      return changes.read('planning-docs',{question,priorPlanningQuestion,phase:phaseTarget,planned,labels:[project?.name,task?.title],linkedPulls});
    },
    'recent-pulls':async({question,withChecks,planned,mergedOnly=undefined})=>{
      const github=await readGitHub();
      const onlyMerged=planned?mergedOnly:/\b(?:latest|recent|recently|last)\s+merged\b|\bwhat\s+(?:was\s+)?merged\b/i.test(question);
      const runs=withChecks?visibleGitHub(github?.ci):[];
      return visibleGitHub(github?.pulls).filter(item=>Number.isSafeInteger(item.number)&&(!onlyMerged||item.merged))
        .sort((a,b)=>(onlyMerged?Date.parse(b.merged_at??0)-Date.parse(a.merged_at??0):0)||b.number-a.number)
        .slice(0,5).map(item=>({
          id:item.number, title:bounded(item.title??item.label),
          state:item.merged?'merged':item.draft&&item.state==='open'?'draft':item.state,
          head:item.revision, mergedAt:item.merged_at, href:activityHref('pulls',item.number),
          ...(withChecks?{recordedRuns:runs.filter(run=>item.revision&&run.revision===item.revision&&
            run.pull_requests?.includes(item.number)).slice(0,3).map(run=>({
              id:run.id, name:bounded(run.workflow??run.label), state:run.state, attempt:run.attempt,
            }))}:{}),
        }));
    },
    run:async({id})=>(await changes?.read('run',{id}))??(await repositoryOverview())?.runs.find(run=>String(run.id)===id)??null,
    pull:subject=>changes?.read('pull',subject)??null,
    commit:subject=>changes?.read('commit',subject)??null,
    range:subject=>changes?.read('range',subject)??null,
    memory:async({question,taskId,projectId})=>{
      if (!memorySearch) return null;
      const target=taskId?(await listTasks()).find(task=>task.id===taskId):null;
      const query=[question,target?.title,target?.attempts[0]?.failureKind].filter(Boolean).join(' ').slice(0,240);
      const args={db,scope:{...scope,application_id:applicationId},query,match:{project_id:target?.projectId??projectId},limit:6,now};
      const result=await memorySearch(args);
      const historical=!result.lessons.length&&await memorySearch({...args,browse:true,status:'corroborated'});
      return (historical?historical.lessons:result.lessons).map(item=>({id:item.id,version:item.version,signature:bounded(item.signature),
        symptoms:(item.symptoms??[]).slice(0,3).map(symptom=>bounded(symptom,150)),resolution:bounded(item.resolution,240),
        applicability:historical?'Historical evidence. Confirm applicability against the current environment.':item.applicability_note,
        confidence:item.confidence,href:'#memory/'+encodeURIComponent(item.id)}));
    },
  };
  return {namedProject,resolveProject,read:(kind,subject={})=>Object.hasOwn(lookup,kind)?lookup[kind](subject):null};
}

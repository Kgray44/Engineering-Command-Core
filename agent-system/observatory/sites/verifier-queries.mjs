import { currentVerifierCandidate } from './verifier-candidate.mjs';
import { projectVerifierReview, workerFreshMs } from './verifier-projection.mjs';
import { verifierAnalytics } from './verifier-analytics.mjs';
import { operationId } from './proposal-controls.mjs';

const accessEnabled = dispatch => ({enabled:true,dispatch_enabled:dispatch});
const ok = body => ({status:200,body});
const problem = (status,error) => ({status,body:{error}});
const decode = value => value ? JSON.parse(value) : null;
const pageSize = 25;
const eventPageSize = 80;
const knownStates = ['queued','active','passed','repair-required','externally-blocked','rejected','interrupted','superseded','cancelled','inconclusive','failed','blocked','completed'];
const taskPattern = /^task_[a-f0-9-]{36}$/;
const clean = (value, max = 160) => typeof value === 'string' && value.length <= max ? value.trim() : '';
const parseIntParam = (params, key, fallback) => {
  const value = params.get(key);
  if (value === null || value === '') return fallback;
  return /^\d{1,15}$/.test(value) ? Number(value) : NaN;
};

function readFilters(params) {
  const view = params.get('view') ?? (params.has('run_id') ? 'run' : '');
  const task = params.get('task_id');
  const run = params.get('run_id');
  const page = parseIntParam(params,'page',1);
  const from = parseIntParam(params,'from',0);
  const to = parseIntParam(params,'to',Number.MAX_SAFE_INTEGER);
  const after = parseIntParam(params,'after',0);
  if (!['dashboard','operations','history','candidates','run','task'].includes(view) ||
      (task && !taskPattern.test(task)) || (view === 'run' && !operationId.test(run ?? '')) ||
      ![page,from,to,after].every(Number.isSafeInteger) || page < 1 || from > to) return null;
  return {view,task,run,page,from,to,after,hasDate:params.has('from') || params.has('to'),
    project:clean(params.get('project_id')),subproject:clean(params.get('subproject_id')),
    q:clean(params.get('q')),state:clean(params.get('state')),trigger:clean(params.get('trigger')),
    severity:clean(params.get('severity')),worker:clean(params.get('worker')),sort:clean(params.get('sort'))};
}

const projectTree = `project_tree(id,name,parent_id,root_id,root_name) AS (
  SELECT id,json_extract(metadata,'$.name'),NULL,id,json_extract(metadata,'$.name')
  FROM projects WHERE owner_id=? AND namespace=? AND json_extract(metadata,'$.parent_project_id') IS NULL
  UNION ALL
  SELECT child.id,json_extract(child.metadata,'$.name'),parent.id,parent.root_id,parent.root_name
  FROM projects child JOIN project_tree parent ON json_extract(child.metadata,'$.parent_project_id')=parent.id
  WHERE child.owner_id=? AND child.namespace=?
)`;
const projectFields = `pr.root_id AS root_project_id,pr.root_name AS project_name,
  CASE WHEN pr.parent_id IS NOT NULL THEN pr.id END AS subproject_id,
  CASE WHEN pr.parent_id IS NOT NULL THEN pr.name END AS subproject_name`;
const projectJoin = field => `LEFT JOIN project_tree pr ON pr.id=${field}`;

function addScope(filters, where, bindings, options = {}) {
  if (filters.task) { where.push('task_id=?'); bindings.push(filters.task); }
  if (filters.project) { where.push('root_project_id=?'); bindings.push(filters.project); }
  if (filters.subproject) { where.push('subproject_id=?'); bindings.push(filters.subproject); }
  if (options.dates && filters.hasDate) { where.push('observed_at BETWEEN ? AND ?'); bindings.push(filters.from,filters.to); }
}

function historyWhere(filters, options) {
  const where = [];
  const bindings = [];
  addScope(filters,where,bindings,{dates:true});
  if (options === 'history') {
    if (filters.q) {
      where.push("instr(lower(COALESCE(json_extract(snapshot,'$.title'),task_title,task_id) || ' ' || task_id || ' ' || id || ' ' || revision || ' ' || COALESCE(project_name,'') || ' ' || COALESCE(subproject_name,'')),lower(?)) > 0");
      bindings.push(filters.q);
    }
    if (filters.state === 'failed') where.push("state IN ('repair-required','rejected')");
    else if (filters.state === 'blocked') where.push("display_state='externally-blocked'");
    else if (filters.state === 'completed') where.push("(state NOT IN ('queued','active') OR display_state IN ('interrupted','cancelled'))");
    else if (knownStates.includes(filters.state)) {
      where.push(['queued','active','interrupted','superseded','cancelled'].includes(filters.state) ? 'display_state=?' : 'state=?');
      bindings.push(filters.state);
    }
    if (['manual','automatic','reverification','diagnostic'].includes(filters.trigger)) {
      where.push('trigger=?'); bindings.push(filters.trigger);
    }
    if (filters.worker) {
      where.push('instr(lower(worker_id),lower(?))>0'); bindings.push(filters.worker);
    }
    if (filters.severity === 'blocking') where.push("EXISTS (SELECT 1 FROM json_each(report,'$.criteria') c WHERE json_extract(c.value,'$.status')='failed')");
    if (filters.severity === 'blocked') where.push("EXISTS (SELECT 1 FROM json_each(report,'$.criteria') c WHERE json_extract(c.value,'$.status')='blocked')");
    if (filters.severity === 'nonblocking') where.push("json_array_length(report,'$.nonblocking_findings')>0");
    if (['critical','high','medium','low','info'].includes(filters.severity)) {
      where.push(`EXISTS (SELECT 1 FROM json_each(report,'$.criteria') c WHERE json_extract(c.value,'$.severity')=?)
        OR EXISTS (SELECT 1 FROM json_each(report,'$.nonblocking_findings') f WHERE json_extract(f.value,'$.severity')=?)`.replace(/^([\s\S]+)$/,'($1)'));
      bindings.push(filters.severity,filters.severity);
    }
  }
  return {clause:where.length ? 'WHERE '+where.join(' AND ') : '',bindings};
}

const latestEvent = `(SELECT json_object('kind',e.kind,'recorded_at',e.recorded_at,'payload',json(e.payload))
  FROM verifier_run_events e WHERE e.owner_id=v.owner_id AND e.namespace=v.namespace AND e.repository=v.repository
  AND e.review_id=v.id AND e.kind IN ('assigned','worker_started','workspace_unavailable','candidate_validated','investigation_started','report_prepared','execution_interrupted')
  ORDER BY e.sequence DESC LIMIT 1)`;

const baseRows = `WITH RECURSIVE ${projectTree}, scoped AS (
  SELECT v.*, json_extract(p.record,'$.title') AS task_title, ${projectFields},
  p.version=v.task_version AND (v.policy_id IS NULL OR k.id IS NOT NULL) AS current,
  (v.policy_id IS NULL OR k.expires_at>?) AS queue_eligible,
  COALESCE(v.requested_at,v.updated_at) AS observed_at, ${latestEvent} AS latest_event,
  COALESCE(json_extract(v.snapshot,'$.trigger'),
    CASE WHEN v.policy_id IS NULL THEN 'manual' ELSE 'automatic' END) AS trigger
  FROM verifier_reviews v
  JOIN proposals p ON p.owner_id=v.owner_id AND p.namespace=v.namespace AND p.task_id=v.task_id
  LEFT JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository
    AND k.task_id=v.task_id AND k.id=v.policy_id
  ${projectJoin("CASE WHEN json_type(v.snapshot,'$.project_id') IS NOT NULL THEN json_extract(v.snapshot,'$.project_id') ELSE p.project_id END")}
  WHERE v.owner_id=? AND v.namespace=? AND v.repository=?
), freshness AS (
  /* Claim leases grant operational authority; they are not evidence of worker liveness.
     Project stale claims without mutating the lease or authorizing another attempt. */
  SELECT scoped.*, state='active' AND report IS NULL AND NULLIF(MAX(COALESCE(heartbeat_at,0),COALESCE(assigned_at,0),
    COALESCE(started_at,0),COALESCE(json_extract(latest_event,'$.recorded_at'),0)),0) < ? AS worker_stale
  FROM scoped
), runs AS (
  SELECT freshness.*, CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' WHEN NOT current THEN 'superseded'
    WHEN state='active' AND storage_wait_bytes IS NOT NULL THEN 'externally-blocked'
    WHEN state='active' AND (interrupted_at IS NOT NULL OR worker_stale OR typeof(lease_until)<>'integer' OR lease_until<=?) THEN 'interrupted'
    ELSE state END AS display_state
  FROM freshness
)`;

const sortOrders = {
  oldest:'observed_at ASC,id ASC', newest:'observed_at DESC,id DESC',
  duration:'(completed_at-started_at) DESC,observed_at DESC,id DESC',
  longest:'(completed_at-started_at) DESC,observed_at DESC,id DESC',
  shortest:'(completed_at-started_at) IS NULL,(completed_at-started_at) ASC,observed_at DESC,id DESC',
  status:'display_state ASC,observed_at DESC,id DESC',
};

export async function verifierQuery({db,owner,namespace,repository,params,dispatch,now=Date.now()}) {
  const filters = readFilters(params);
  if (!filters) return problem(400,'Invalid verification query');
  const access = accessEnabled(dispatch);
  const q = (sql,...args) => db.prepare(sql).bind(...args);
  const run = (sql,...args) => q(baseRows + ' ' + sql,owner,namespace,owner,namespace,now,owner,namespace,repository,now-workerFreshMs,now,...args);
  const scope = [owner,namespace,repository];
  const offset = Math.min(Number.MAX_SAFE_INTEGER,(filters.page-1)*pageSize);
  const take = rows => rows.results;
  const present = rows => rows.map(row => projectVerifierReview(row));

  if (filters.view === 'dashboard') {
    const {clause,bindings} = historyWhere(filters);
    const [analytical,projects] = await Promise.all([
      verifierAnalytics(run,clause,bindings,filters,now),
      q(`SELECT id,json_extract(metadata,'$.name') AS name,json_extract(metadata,'$.parent_project_id') AS parent_project_id
        FROM projects WHERE owner_id=? AND namespace=? ORDER BY name,id`,owner,namespace).all().then(take),
    ]);
    return ok({access,projects,...analytical});
  }

  if (filters.view === 'history') {
    const {clause,bindings}=historyWhere(filters,'history');
    const order=Object.hasOwn(sortOrders,filters.sort) ? sortOrders[filters.sort] : sortOrders.newest;
    const [count,reviews]=await Promise.all([
      run(`SELECT COUNT(*) AS total FROM runs ${clause}`,...bindings).first(),
      run(`SELECT * FROM runs ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`,...bindings,pageSize,offset).all().then(take),
    ]);
    return ok({access,total:count.total,page:filters.page,page_size:pageSize,reviews:present(reviews)});
  }

  if (filters.view === 'operations') {
    const where = ["display_state IN ('queued','active')"];
    const bindings = [];
    addScope(filters,where,bindings);
    const condition = where.join(' AND ');
    const [counts,active,queue,workers,policies] = await Promise.all([
      run(`SELECT display_state,COUNT(*) AS n FROM runs WHERE ${condition} GROUP BY display_state`,...bindings).all().then(take),
      run(`SELECT * FROM runs WHERE ${condition} AND display_state='active' ORDER BY assigned_at,id LIMIT 10`,...bindings).all().then(take),
      run(`SELECT * FROM runs WHERE ${condition} AND display_state='queued' ORDER BY updated_at,id LIMIT ? OFFSET ?`,
        ...bindings,pageSize,offset).all().then(take),
      run(`SELECT w.*, (SELECT id FROM runs r WHERE r.worker_id=w.worker_id
        AND r.display_state='active' ORDER BY r.updated_at DESC LIMIT 1) AS active_review_id,
        (SELECT COUNT(*) FROM verifier_reviews r WHERE r.owner_id=w.owner_id AND r.namespace=w.namespace
        AND r.repository=w.repository AND r.worker_id=w.worker_id AND r.report_digest IS NOT NULL) AS completed
        FROM verifier_workers w WHERE w.owner_id=? AND w.namespace=? AND w.repository=? ORDER BY last_seen_at DESC LIMIT 128`,...scope).all().then(take),
      q(`WITH RECURSIVE ${projectTree}
        SELECT COUNT(*) AS n FROM verifier_policies k
        JOIN proposals p ON p.owner_id=k.owner_id AND p.namespace=k.namespace AND p.task_id=k.task_id
        ${projectJoin('p.project_id')}
        WHERE k.owner_id=? AND k.namespace=? AND k.repository=? AND k.expires_at>?
        AND (? IS NULL OR k.task_id=?) AND (?='' OR pr.root_id=?) AND (?='' OR pr.id=?)`,
        owner,namespace,owner,namespace,...scope,now,filters.task,filters.task,
        filters.project,filters.project,filters.subproject,filters.subproject).first(),
    ]);
    const activeIds = active.map(row=>row.id);
    const activeEvents = activeIds.length ? await q(`SELECT review_id,sequence,kind,category,recorded_at,payload FROM verifier_run_events
      WHERE owner_id=? AND namespace=? AND repository=? AND category IN ('objective','lifecycle','command')
      AND review_id IN (${activeIds.map(()=>'?').join(',')}) ORDER BY sequence`,...scope,...activeIds).all().then(take) : [];
    return ok({access,automatic:policies.n>0,active_count:counts.find(row=>row.display_state==='active')?.n??0,
      queue_count:counts.find(row=>row.display_state==='queued')?.n??0,page:filters.page,page_size:pageSize,
      active:active.map(row=>projectVerifierReview(row,activeEvents.filter(event=>event.review_id===row.id).map(publicEvent))),
      queue:present(queue).map(item=>({...item,queue_reason:item.eligible&&(!dispatch||!workers.some(row=>now-row.last_seen_at<=workerFreshMs))
        ? 'Verifier worker unavailable' : item.queue_reason})),
      workers:workers.map(row=>({worker_id:row.worker_id,last_seen_at:row.last_seen_at,version:row.version,
        capabilities:decode(row.capabilities)??[],active_review_id:row.active_review_id,completed:row.completed,
        status:!dispatch||now-row.last_seen_at>workerFreshMs?'unavailable':row.active_review_id?'occupied':'available'}))});
  }

  if (filters.view === 'candidates') return queryCandidates(q,filters,access,scope,offset);
  if (filters.view === 'task') {
    if (!filters.task) return problem(400,'Task identity required');
    const [reviews,candidates,current] = await Promise.all([
      run("SELECT * FROM runs WHERE task_id=? ORDER BY current DESC, observed_at DESC,id DESC LIMIT 8",filters.task).all().then(take),
      queryCandidates(q,filters,access,scope,0),
      run(`SELECT r.* FROM runs r WHERE task_id=? AND current=1
        AND COALESCE(json_extract(snapshot,'$.purpose'),'full')<>'custody'
        AND EXISTS (SELECT 1 FROM proposals p WHERE p.owner_id=r.owner_id AND p.namespace=r.namespace
          AND p.task_id=r.task_id AND json_extract(p.record,'$.repository')=r.repository
          AND json_extract(p.engine,'$.attempts[#-1].id')=r.attempt_id
          AND json_extract(p.engine,'$.attempts[#-1].candidate_revision')=r.revision)
        ORDER BY (display_state IN ('active','queued')) DESC, (display_state='cancelled') ASC, observed_at DESC,id DESC LIMIT 1`,
        filters.task).first(),
    ]);
    const summaryEvents=current ? await q(`SELECT sequence,kind,category,recorded_at,payload FROM verifier_run_events
      WHERE owner_id=? AND namespace=? AND repository=? AND review_id=? AND category IN ('lifecycle','objective')
      ORDER BY sequence`,...scope,current.id).all().then(take) : [];
    const checklist=current ? projectVerifierReview(current,summaryEvents.map(publicEvent),true).checklist : null;
    return ok({access,reviews:present(reviews),candidate:candidates.body.candidates[0]??null,checklist});
  }

  const row = await run('SELECT * FROM runs WHERE id=?',filters.run).first();
  if (!row) return problem(404,'Verification run unavailable');
  const [eventRows,summaryEvents,related,task,deliveries] = await Promise.all([
    q(`SELECT sequence,kind,category,recorded_at,payload FROM verifier_run_events
      WHERE owner_id=? AND namespace=? AND repository=? AND review_id=? AND sequence>? ORDER BY sequence LIMIT ?`,
      ...scope,row.id,filters.after,eventPageSize+1).all().then(take),
    q(`SELECT sequence,kind,category,recorded_at,payload FROM verifier_run_events
      WHERE owner_id=? AND namespace=? AND repository=? AND review_id=? AND category IN ('lifecycle','objective','command','evidence')
      ORDER BY sequence`,...scope,row.id).all().then(take),
    run('SELECT * FROM runs WHERE task_id=? AND id<>? ORDER BY observed_at DESC,id DESC LIMIT 25',row.task_id,row.id).all().then(take),
    q('SELECT engine FROM proposals WHERE owner_id=? AND namespace=? AND task_id=?',owner,namespace,row.task_id).first(),
    q(`SELECT id,task_attempt_id,state,pr_number,updated_at,COALESCE(json_extract(record,'$.task.head_sha'),head_sha) AS candidate
      FROM integration_runs WHERE owner_id=? AND namespace=? AND task_id=? ORDER BY updated_at DESC LIMIT 25`,owner,namespace,row.task_id).all().then(take),
  ]);
  const events=eventRows.slice(0,eventPageSize).map(publicEvent);
  const candidate=await queryCandidates(q,{...filters,task:row.task_id},access,scope,0);
  const choice=candidate.body.candidates[0];
  const review=projectVerifierReview({...row,can_reverify:choice?.can_reverify&&choice.review_id===row.id},summaryEvents.map(publicEvent),true);
  const related_runs=present(related);
  const confirmed=related.filter(item=>item.state==='passed'&&item.diagnostic_request_id==null&&
    decode(item.snapshot)?.previous_review_id===row.id);
  for (const finding of review.findings) {
    if (finding.blocking!==true) continue;
    const successor=confirmed.find(item=>decode(item.report)?.criteria?.some(check=>
      check.id===finding.objective_id&&check.status==='passed'));
    if (successor) finding.resolved_by={run_id:successor.id,revision:successor.revision};
  }
  return ok({access,review,related_runs,lineage:lineage(decode(task?.engine),review,related_runs,deliveries),
    events,next_event_cursor:eventRows.length>eventPageSize?events.at(-1).sequence:null});
}

function publicEvent(row) {
  return {sequence:row.sequence,kind:row.kind,category:row.category,recorded_at:row.recorded_at,payload:decode(row.payload)};
}

async function queryCandidates(q,filters,access,scope,offset) {
  const where=[];
  const bindings=[];
  addScope(filters,where,bindings);
  if (filters.q) {
    where.push("instr(lower(COALESCE(title,'') || ' ' || task_id || ' ' || COALESCE(project_name,'') || ' ' || COALESCE(subproject_name,'')),lower(?))>0");
    bindings.push(filters.q);
  }
  const condition=where.length?'WHERE '+where.join(' AND '):'';
  const source=`WITH RECURSIVE ${projectTree}, candidates AS (SELECT p.task_id,p.version,p.record,p.engine,p.created_at,
    json_extract(p.record,'$.title') AS title,${projectFields}
    FROM proposals p ${projectJoin('p.project_id')}
    WHERE p.owner_id=? AND p.namespace=? AND json_extract(p.record,'$.repository')=?)
  `;
  const projectScope=[...scope.slice(0,2),...scope.slice(0,2)];
  const [count,rows]=await Promise.all([
    q(source+`SELECT COUNT(*) AS total FROM candidates ${condition}`,...projectScope,...scope,...bindings).first(),
    q(source+`SELECT c.*, (SELECT json_object('id',v.id,'state',CASE WHEN v.cancelled_at IS NOT NULL THEN 'cancelled' WHEN v.storage_wait_bytes IS NOT NULL AND json_extract(v.snapshot,'$.policy.expires_at')>unixepoch('now')*1000 THEN 'storage-wait' WHEN v.state='active' AND v.lease_until<=unixepoch('now')*1000 THEN 'interrupted' ELSE v.state END)
      FROM verifier_reviews v WHERE v.owner_id=? AND v.namespace=? AND v.repository=? AND v.task_id=c.task_id AND
      v.task_version=c.version AND v.revision=json_extract(c.engine,'$.attempts[#-1].candidate_revision')
      AND (v.policy_id IS NULL OR EXISTS (SELECT 1 FROM verifier_policies k WHERE k.owner_id=v.owner_id AND
        k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id))
      ORDER BY (v.cancelled_at IS NULL AND (v.state='queued' OR (v.state='active' AND (v.lease_until>unixepoch('now')*1000 OR (v.storage_wait_bytes IS NOT NULL AND json_extract(v.snapshot,'$.policy.expires_at')>unixepoch('now')*1000))))) DESC,v.updated_at DESC,v.id LIMIT 1) AS existing
      FROM candidates c ${condition} ORDER BY (json_extract(c.engine,'$.state') IS 'verifying') DESC,c.created_at DESC,c.task_id
      LIMIT ? OFFSET ?`,...projectScope,...scope,...scope,...bindings,pageSize,offset).all(),
  ]);
  const candidates=rows.results.map(row=>{
    const task=decode(row.record);
    const engine=decode(row.engine);
    const {attempt,blocker}=currentVerifierCandidate(task,engine,scope[2]);
    const existing=decode(row.existing);
    return {
      task_id:row.task_id,title:row.title,state:engine?.state??task?.state??null,project_id:row.root_project_id,
      project_name:row.project_name,subproject_id:row.subproject_id,subproject_name:row.subproject_name,
      attempt_id:attempt?.id??null,revision:attempt?.candidate_revision??null,base_revision:attempt?.revision??null,
      tree:attempt?.candidate_tree??null,repository:scope[2],policy_mode:'manual',
      review_id:existing?.id??null,review_state:existing?.state??null,eligible:!blocker,blocker,can_reverify:access.dispatch_enabled&&!blocker&&Boolean(existing&& !['queued','active','storage-wait'].includes(existing.state)),
    };
  });
  return ok({access,candidates,total:count.total,page:filters.page,page_size:pageSize});
}

function lineage(engine, review, related, deliveries) {
  const receipts = new Map((engine?.verifier_repairs??[]).map(item=>[item.review_id,item]));
  const reviews = [review,...related];
  const steps = [];
  for (const attempt of engine?.attempts??[]) {
    const repaired = [...receipts.values()].some(item=>item.revision===attempt.revision);
    steps.push({kind:repaired?'repair':'implementation',id:attempt.id,attempt_id:attempt.id,task_id:review.task_id,
      title:repaired?'Repair attempt':'Implementation attempt',revision:attempt.candidate_revision??attempt.revision,
      state:attempt.state,occurred_at:attempt.started_at??attempt.created_at??null});
    for (const run of reviews.filter(item=>item.attempt_id===attempt.id).sort((a,b)=>(a.requested_at??a.updated_at)-(b.requested_at??b.updated_at))) {
      steps.push({kind:'verification',id:run.id,run_id:run.id,title:run.purpose==='completion'?'Pre-PR completion check':'Independent verification',revision:run.revision,
        state:run.outcome??run.state,occurred_at:run.requested_at??null});
      if (receipts.has(run.id)) steps.push({kind:'repair_requested',id:run.id+'-repair',run_id:run.id,
        title:'Verifier repair authorized',revision:run.revision,occurred_at:null});
    }
    for (const delivery of deliveries.filter(item=>item.task_attempt_id===attempt.id&&item.candidate===attempt.candidate_revision)) {
      steps.push({kind:'delivery',id:delivery.id,title:'Delivery and integration',revision:delivery.candidate,state:delivery.state,
        pr_number:delivery.pr_number,occurred_at:delivery.updated_at});
    }
  }
  return steps;
}

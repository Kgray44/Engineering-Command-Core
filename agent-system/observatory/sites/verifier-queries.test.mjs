import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMigrations, openPartition } from './sqlite-runtime.mjs';
import { startStage } from './staging-fixture.mjs';

const taskId = 'task_10000000-0000-4000-8000-000000000001';
const attempt = 'attempt_10000000-0000-4000-8000-000000000002';
const runId = '10000000-0000-4000-8000-000000000003';
const repository = 'synthetic/observatory';
const head = 'a'.repeat(40), base = 'b'.repeat(40);
const now = Date.now();

async function fixture(t) {
  const part = openPartition(':memory:');
  t.after(() => part.sqlite.close());
  applyMigrations(part.sqlite);
  part.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)').run('aetherwake',repository,'engineering');
  const criteria = [{id:'check-1', description:'Review schema persistence'}];
  const record = {id:taskId,repository,title:'Schema persistence',acceptance:{criteria}};
  const engine = {state:'verifying',event:{operation_id:crypto.randomUUID()},attempts:[{id:attempt,state:'verifying',revision:base,candidate_revision:head,
    session_id:'10000000-0000-4000-8000-000000000004'}]};
  part.sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,engine,version) VALUES(?,?,?,?,?,?,2)')
    .run('synthetic-staging-owner','live',taskId,new Date(now).toISOString(),JSON.stringify(record),JSON.stringify(engine));
  const insert = part.sqlite.prepare(`INSERT INTO verifier_reviews
    (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,report,updated_at)
    VALUES ('synthetic-staging-owner','live',?,?,?,?,?,?,?, ?,?,?)`);
  const snapshot = {criteria,title:record.title,base_revision:base,revision:head,spec_version:1};
  const report = {outcome:'repair-required',tree:'c'.repeat(40),criteria:[{id:'check-1',status:'failed',finding:'Persistence check failed',evidence:[]}]};
  insert.run(repository,runId,taskId,1,attempt,head,'repair-required',JSON.stringify(snapshot),JSON.stringify(report),now);
  insert.run('other/repository',crypto.randomUUID(),taskId,1,attempt,head,'repair-required',JSON.stringify(snapshot),JSON.stringify(report),now);
  const stage = await startStage(part);
  t.after(() => stage.close());
  return {stage,sqlite:part.sqlite};
}

test('authorized historical review retains its failure when worker is unavailable and candidate advanced', async t => {
  const {stage} = await fixture(t);
  const endpoint = '/api/verifier/v1';
  const listing = await stage.run(endpoint+'?view=history&q=persistence');
  assert.equal(listing.status,200);
  assert.equal(listing.body.access.dispatch_enabled,false);
  assert.equal(listing.body.total,1);
  assert.equal(listing.body.reviews[0].state,'superseded');
  assert.equal(listing.body.reviews[0].outcome,'repair-required');
  assert.equal(listing.body.reviews[0].execution_ms,null);
  const detail = await stage.run(endpoint+'?run_id='+runId);
  assert.equal(detail.status,200);
  assert.equal(detail.body.review.current,false);
  assert.equal(detail.body.review.criteria[0].description,'Review schema persistence');
  assert.equal(detail.body.review.findings[0].finding,'Persistence check failed');
  assert.deepEqual(detail.body.events,[]);
  assert.equal((await stage.run(endpoint+'?run_id='+runId,null,false)).status,401);
  assert.equal((await stage.run(endpoint+'?run_id=other')).status,400);
  assert.equal((await stage.run(endpoint+'?run_id='+crypto.randomUUID())).status,404);
});

test('analytics count actual outcomes and leave missing timings unknown', async t => {
  const {stage,sqlite} = await fixture(t);
  for(const purpose of ['custody','completion']) {
    const id=crypto.randomUUID();
    const snapshot={purpose,criteria:[],revision:head,base_revision:base,title:'Pre-publication fixture'};
    const report={outcome:purpose==='custody'?'custody-sealed':'passed',tree:head,criteria:[]};
    sqlite.prepare(`INSERT INTO verifier_reviews (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,report,updated_at)
      VALUES ('synthetic-staging-owner','live',?,?,?,?,?,?,'passed',?,?,?)`).run(repository,id,taskId,2,attempt,head,JSON.stringify(snapshot),JSON.stringify(report),now);
    const detail=await stage.run('/api/verifier/v1?run_id='+id);
    assert.equal(detail.body.review.purpose,purpose);
  }
  const {body} = await stage.run('/api/verifier/v1?view=dashboard');
  assert.equal(body.metrics.total,1);
  assert.equal(body.metrics.failed,1);
  assert.equal(body.metrics.pass_sample,1);
  assert.equal(body.metrics.pass_rate,0);
  assert.equal(body.metrics.blocking_findings,1);
  assert.equal(body.metrics.average_duration_ms,null);
  assert.equal(body.metrics.duration_sample,0);
  assert.equal(body.charts.activity[0].failed,1);
  const outside = await stage.run('/api/verifier/v1?view=dashboard&to='+String(now-1000));
  assert.equal(outside.body.metrics.total,0);
  assert.equal(outside.body.metrics.pass_rate,null);
});

test('candidate query uses exact current eligible candidate and respects missing dispatch configuration', async t => {
  const {stage} = await fixture(t);
  const {body} = await stage.run('/api/verifier/v1?view=candidates&task_id='+taskId);
  assert.equal(body.total,1);
  assert.equal(body.candidates[0].attempt_id,attempt);
  assert.equal(body.candidates[0].revision,head);
  assert.equal(body.candidates[0].eligible,true);
  assert.equal(body.access.dispatch_enabled,false);
});
test('large histories remain paged and honor full Project ancestry and severity', async t => {
  const {stage,sqlite}=await fixture(t);
  const date=new Date(now).toISOString();
  const addProject=sqlite.prepare("INSERT INTO projects(owner_id,namespace,id,status,metadata,created_at,updated_at) VALUES('synthetic-staging-owner','live',?,'active',?,?,?)");
  addProject.run('root',JSON.stringify({name:'Project'}),date,date);
  addProject.run('child',JSON.stringify({name:'Child',parent_project_id:'root'}),date,date);
  addProject.run('leaf',JSON.stringify({name:'Leaf',parent_project_id:'child'}),date,date);
  sqlite.prepare('UPDATE proposals SET project_id=? WHERE task_id=?').run('leaf',taskId);
  const insert=sqlite.prepare(`INSERT INTO verifier_reviews
    (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,report,updated_at)
    VALUES('synthetic-staging-owner','live',?,?,?,?,?,?, 'passed',?,?,?)`);
  const snapshot={criteria:[{id:'check-1',description:'Review schema persistence'}],title:'Schema persistence',
    project_id:'leaf',base_revision:base,revision:head,spec_version:1};
  const report={outcome:'passed',tree:'c'.repeat(40),criteria:[{id:'check-1',status:'passed',finding:'Checked',evidence:[]}],
    nonblocking_findings:[{id:'advice',criterion_id:'check-1',summary:'Improve the test description',severity:'low',
      category:'scope-violation',evidence:[{type:'test',path:'test.mjs',detail:'Description can be clearer'}]}]};
  for(let i=0;i<251;i++) {
    insert.run(repository,crypto.randomUUID(),taskId,i+3,attempt,head,JSON.stringify(snapshot),JSON.stringify(report),now+i+1);
  }
  const prefix='/api/verifier/v1?view=history&project_id=root&subproject_id=leaf&severity=low&sort=oldest';
  const first=(await stage.run(prefix)).body;
  const last=(await stage.run(prefix+'&page=11')).body;
  assert.equal(first.total,251);
  assert.equal(first.reviews.length,25);
  assert.equal(last.reviews.length,1);
  assert.equal(first.reviews[0].project_name,'Project');
  assert.equal(first.reviews[0].subproject_name,'Leaf');
  assert.notEqual(first.reviews[0].id,last.reviews[0].id);
  const persisted=(await stage.run('/api/verifier/v1?run_id='+last.reviews[0].id)).body.review;
  assert.equal(persisted.findings[0].id,'advisory/advice');
  assert.equal(persisted.findings[0].blocking,false);
  const {body}=await stage.run('/api/verifier/v1?view=dashboard&project_id=root&subproject_id=leaf');
  assert.equal(body.metrics.nonblocking_findings,251);
  assert.equal(body.metrics.advisory_sample,251);
  assert.ok(body.charts.severity.some(item=>item.label==='low'&&item.count===251));
});

test('a Task checklist is current, shows only the most recent check in progress, and never invents an unsaved verdict', async t => {
  const {stage,sqlite}=await fixture(t);
  const current=crypto.randomUUID(), report={outcome:'repair-required',tree:'c'.repeat(40),
    criteria:[{id:'precision',status:'failed',finding:'Sub-millisecond reversal was reported as zero.',repair:'Compare precise endpoints.',evidence:[]},
      {id:'scope',status:'passed',finding:'Only scoped files changed.',evidence:[]},
      {id:'output',status:'passed',finding:'The output identifies both bottlenecks.',evidence:[]}]};
  const criteria=[{id:'scope',description:'Stay in the allowed files'},
    {id:'precision',description:'Preserve timing precision'},
    {id:'output',description:'Report queue and runner time'}];
  const snapshot={criteria,title:'Accurate CI timing',base_revision:base,revision:head,spec_version:1};
  sqlite.prepare(`INSERT INTO verifier_reviews
    (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,updated_at,lease_until)
    VALUES('synthetic-staging-owner','live',?,?,?,2,?,?,'active',?,?,?)`)
    .run(repository,current,taskId,attempt,head,JSON.stringify(snapshot),now,now+60_000);
  const addEvent=sqlite.prepare(`INSERT INTO verifier_run_events
    (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
    VALUES('synthetic-staging-owner','live',?,?,?,?,?,?,?)`);
  addEvent.run(repository,current,'start-1','objective_started','objective',now,JSON.stringify({criterion_id:'scope'}));
  addEvent.run(repository,current,'start-2','objective_started','objective',now+1,JSON.stringify({criterion_id:'precision'}));
  const taskURL='/api/verifier/v1?view=task&task_id='+taskId;
  const read=async()=> (await stage.run(taskURL)).body.checklist;
  let checklist=await read();
  assert.equal(checklist.run_id,current);
  assert.equal(checklist.criterion_in_progress,'precision');
  assert.equal(checklist.report_state,'pending');
  assert.deepEqual(checklist.criteria.map(x=>x.status),['awaiting-result','running','pending']);
  assert.equal((await stage.run(taskURL,null,false)).status,401);
  addEvent.run(repository,current,'prepared','report_prepared','lifecycle',now+2,'{}');
  sqlite.prepare('UPDATE verifier_reviews SET lease_until=? WHERE id=?').run(now-1,current);
  checklist=await read();
  assert.equal(checklist.report_state,'not-recorded');
  assert.equal(checklist.criterion_in_progress,null);
  assert.ok(checklist.criteria.every(x=>x.status==='unverified'&&!x.finding));
  const run=(await stage.run('/api/verifier/v1?run_id='+current)).body.review;
  assert.deepEqual(run.checklist,checklist);
  sqlite.prepare("UPDATE verifier_reviews SET state='repair-required',report=? WHERE id=?").run(JSON.stringify(report),current);
  checklist=await read();
  assert.equal(checklist.report_state,'recorded');
  assert.deepEqual(checklist.criteria.map(x=>x.status),['passed','failed','passed']);
  assert.equal(checklist.criteria[1].finding,'Sub-millisecond reversal was reported as zero.');
  assert.equal(checklist.criteria[1].repair,'Compare precise endpoints.');
  sqlite.prepare('UPDATE proposals SET version=3 WHERE task_id=?').run(taskId);
  assert.equal(await read(),null,'historical results do not masquerade as a current checklist');
});

test('a stale Verifier claim stops showing Running before its lease expires; a live report handoff stays pending', async t => {
  const {stage,sqlite}=await fixture(t);
  const id=crypto.randomUUID(), worker=crypto.randomUUID(), at=Date.now();
  const snapshot={criteria:[{id:'check-1',description:'Review schema persistence'}],revision:head,spec_version:1};
  sqlite.prepare(`INSERT INTO verifier_reviews
    (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,updated_at,lease_until,worker_id,assigned_at,heartbeat_at)
    VALUES('synthetic-staging-owner','live',?,?,?,2,?,?,'active',?,?,?,?,?,?)`)
    .run(repository,id,taskId,attempt,head,JSON.stringify(snapshot),at,at+1_800_000,worker,at-180_000,null);
  const beat=sqlite.prepare('UPDATE verifier_reviews SET heartbeat_at=? WHERE id=?');
  const addEvent=sqlite.prepare(`INSERT INTO verifier_run_events
    (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
    VALUES('synthetic-staging-owner','live',?,?,?,?, 'lifecycle',?,'{}')`);
  const endpoint='/api/verifier/v1?';
  const detail=async()=> (await stage.run(endpoint+'run_id='+id)).body.review;
  const ops=async()=> (await stage.run(endpoint+'view=operations')).body;
  assert.equal((await detail()).state,'interrupted','stale assignment without heartbeat is not a live worker');
  beat.run(at,id);
  assert.equal((await detail()).state,'active');
  addEvent.run(repository,id,'prepared','report_prepared',at);
  assert.equal((await detail()).operational_status,'report-pending');
  assert.equal((await ops()).active[0].operational_status,'report-pending');
  beat.run(at-180_000,id);
  assert.equal((await detail()).operational_status,'report-pending','newer lifecycle observation is valid liveness evidence');
  sqlite.prepare("UPDATE verifier_run_events SET recorded_at=? WHERE review_id=? AND kind='report_prepared'").run(at-180_000,id);
  const stopped=await detail();
  assert.equal(stopped.state,'interrupted');
  assert.equal(stopped.operational_status,'worker-stopped-reporting');
  assert.equal(stopped.outcome,null);
  assert.equal(stopped.completed_at,null);
  assert.equal(stopped.can_cancel,false);
  assert.equal(stopped.can_reverify,false);
  assert.equal(stopped.checklist.report_state,'not-recorded');
  assert.deepEqual(stopped.findings,[]);
  assert.equal((await ops()).active_count,0);
  assert.equal((await stage.run(endpoint+'view=history&state=interrupted')).body.reviews[0].id,id);
  assert.equal((await stage.run(endpoint+'view=task&task_id='+taskId)).body.checklist.operational_status,'worker-stopped-reporting');
  beat.run(at,id);
  sqlite.prepare('UPDATE verifier_reviews SET interrupted_at=? WHERE id=?').run(at,id);
  assert.equal((await detail()).state,'interrupted','explicit interruption outranks fresh telemetry');
  sqlite.prepare("UPDATE verifier_reviews SET state='passed',report=? WHERE id=?").run(JSON.stringify({outcome:'passed',criteria:[{id:'check-1',status:'passed'}]}),id);
  beat.run(at-180_000,id);
  assert.equal((await detail()).outcome,'passed','a real report does not regress to a no-verdict status');
});

test('storage wait is visible without counting as running, interrupted, or a completed verdict',async t=>{
  const {stage,sqlite}=await fixture(t);
  const id=crypto.randomUUID(),policyId=crypto.randomUUID(),now=Date.now(),expiry=now+60000;
  const bytes=28361383536;
  const policy=JSON.stringify({expires_at:expiry,mode:'independent'});
  sqlite.prepare(`INSERT INTO verifier_policies
    (owner_id,namespace,repository,task_id,id,configuration,expires_at)
    VALUES ('synthetic-staging-owner','live',?,?,?,?,?)`).run(repository,taskId,policyId,policy,expiry);
  sqlite.prepare(`INSERT INTO verifier_reviews
    (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,updated_at,
      requested_at,assigned_at,lease_until,policy_id,storage_wait_bytes,storage_wait_profile,storage_wait_operation)
    VALUES ('synthetic-staging-owner','live',?,?,?,?,?,?,'active',?,?,?,?,0,?,?,?,?)`).run(repository,id,taskId,2,attempt,head,
      JSON.stringify({title:'Capacity fixture',policy:JSON.parse(policy),revision:head,base_revision:base,
        criteria:[{id:'check-1',description:'Review schema persistence'}]}),now,now-180000,now-160000,policyId,bytes,'d'.repeat(64),crypto.randomUUID());
  const route='/api/verifier/v1?';
  const {body:{review}}=await stage.run(route+'run_id='+id);
  assert.equal(review.state,'externally-blocked');
  assert.equal(review.operational_status,'waiting-for-storage');
  assert.equal(review.storage_wait.required_bytes,bytes);
  assert.equal(review.checklist.report_state,'pending');
  assert.equal(review.checklist.criteria[0].status,'pending');
  assert.equal(review.worker_stale,false);
  assert.equal(review.can_reverify,false);
  assert.deepEqual((await stage.run(route+'view=history&state=blocked')).body.reviews.map(item=>item.id),[id]);
  const metrics=(await stage.run(route+'view=dashboard')).body.metrics;
  assert.equal(metrics.running,0);
  assert.equal(metrics.interrupted,0);
});

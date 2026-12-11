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

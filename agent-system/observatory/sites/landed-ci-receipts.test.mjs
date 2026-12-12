import assert from 'node:assert/strict';
import test from 'node:test';
import { applyMigrations, openPartition } from './sqlite-runtime.mjs';
import { projectOperation } from './projects.mjs';
import { taskOperation } from './task-engine.mjs';

const owner = 'receipt-owner', namespace = 'live', repository = 'synthetic/receipt';
const application = { id:'aetherwake', repository };
const base = 'a'.repeat(40), candidate = 'b'.repeat(40), landed = 'c'.repeat(40), tree = 'd'.repeat(40);
const at = '2026-12-10T21:31:00.000Z';
const task = 'task_' + crypto.randomUUID(), attempt = 'attempt_' + crypto.randomUUID();
const project = crypto.randomUUID(), otherProject = crypto.randomUUID();
const taskRecord = { schema_version:1, record_type:'task', id:task, created_at:at, revision:base, repository,
  classification:{primary:'backend',secondary:[]}, artifacts:[], title:'Receipt scope task', objective:'Keep native CI distinct from owner review',
  state:'verifying', owner_acceptance:'not_reviewed', prerequisites:{ task_ids:[], capabilities:[] },
  acceptance:{profile_id:'backend',criteria:[]} };
const currentAttempt = { id:attempt, attempt_number:2, state:'verifying', candidate_revision:candidate, revision:base,
  started_at:at, finished_at:at, executor:'codex' };

async function fixture(t, ownerId = owner) {
  const owner = ownerId;
  const { sqlite, DB:db } = openPartition(':memory:');
  t.after(() => sqlite.close());
  applyMigrations(sqlite);
  sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)').run(application.id,repository,'engineering');
  const props = { db, owner, namespace };
  const readProject = id => projectOperation({ ...props, application, body:{op:'get',id} });
  for (const [id,name] of [[project,'Associated Project'],[otherProject,'Unrelated Project']]) {
    assert.equal((await projectOperation({ ...props, application, body:{op:'create',id,fields:{name,objective:'Receipt scope fixture'}} })).status,201);
  }
  sqlite.prepare('INSERT INTO proposals (owner_id, namespace, task_id, created_at, record, version, engine, project_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(owner,namespace,task,at,JSON.stringify(taskRecord),4,
      JSON.stringify({ state:'verifying', attempts:[currentAttempt], prerequisites:[], evidence:[], event:{operation_id:crypto.randomUUID()} }),project);
  function save({ state = 'passed', run = {}, receipt = {}, ownerId = owner, scope = namespace, attemptId = attempt, withEvent = true } = {}) {
    const id = crypto.randomUUID();
    const record = {
      id, repository, target:'main', state:'merged', pr_number:13, head_sha:candidate,
      task:{id:task,attempt_id:attemptId,head_sha:candidate,tree_sha:tree},
      merge_attempt:{head_sha:candidate,base_sha:base,checks:[{context:'verification',app:15368}]},
      evidence:{state:'merged',merged_sha:landed,observed_head:candidate},
      ...(state ? {landed_ci:{state,head:landed,tree,runs:[42],...receipt}} : {}),
      ...run,
    };
    sqlite.prepare("INSERT INTO integration_runs (owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES (?,?,?,?,?,?,?,?,1,?,?,?)")
      .run(ownerId,scope,id,task,attemptId,candidate,13,record.state,at,JSON.stringify(record),
        JSON.stringify({operation_id:crypto.randomUUID(),kind:withEvent?'landed_ci_observed':'other',at,head_sha:candidate,pr_number:13}));
    return id;
  }
  const readTask = () => taskOperation({ ...props, repository, projectAware:true, access:'owner', body:{op:'get',task_id:task} });
  return { save, readTask, readProject, sqlite, DB:db };
}

test('Task and its current Project expose exact native landed evidence without advancing acceptance', async t => {
  const { save, readTask, readProject } = await fixture(t);
  const integration_id = save();
  const result = await readTask();
  assert.equal(result.status,200);
  assert.equal(result.body.task.owner_acceptance,'not_reviewed');
  assert.equal(result.body.lifecycle.state,'verifying');
  const expected = { state:'passed', integration_id, task_id:task, attempt_id:attempt, repository, pr_number:13,
    head:landed, tree, runs:[42], observed_at:at };
  assert.deepEqual(result.body.landed_ci, expected);
  const linked = await readProject(project);
  assert.equal(linked.status,200);
  assert.deepEqual(linked.body.landed_ci_receipts,[expected]);
  assert.equal(linked.body.tasks[0].owner_acceptance,'not_reviewed');
  assert.equal(linked.body.progress.tasks.accepted,0);
  assert.deepEqual((await readProject(otherProject)).body.landed_ci_receipts,[]);
});

test('Task and Project expose a same-PR receipt for the reviewed repair, not the original attempt', async t => {
  const { save, readTask, readProject, sqlite } = await fixture(t);
  const prior = 'e'.repeat(40), original = 'attempt_' + crypto.randomUUID(), review = crypto.randomUUID();
  const repair = attempt.slice(8);
  const repaired = {
    id:task, attempt_id:attempt, review_id:review, repair_id:repair,
    head_sha:candidate, parent_sha:prior, tree_sha:tree,
  };
  const advance = {
    status:'observed', task_id:task, attempt_id:attempt, review_id:review, repair_id:repair,
    prior, base, candidate, tree, pr_number:13, lane_ruleset_id:77,
  };
  const id = save({attemptId:original, run:{
    task:{id:task,attempt_id:original,head_sha:prior,tree_sha:'f'.repeat(40)},
    reviewed_source:repaired, same_pull_advance:advance, same_pull_lane:{ruleset_id:77},
  }});
  const stored=JSON.parse(sqlite.prepare('SELECT record FROM integration_runs WHERE id=?').get(id).record);
  stored.published_branch=stored.same_pull_advance.branch='aads/repair-pr/'+id;
  const persist = value => sqlite.prepare('UPDATE integration_runs SET record=?,version=version+1,event=? WHERE id=?').run(JSON.stringify(value),JSON.stringify({operation_id:crypto.randomUUID(),kind:'fixture'}),id);
  persist(stored);
  assert.equal((await readTask()).body.landed_ci?.attempt_id,attempt);
  assert.equal((await readProject(project)).body.landed_ci_receipts[0]?.attempt_id,attempt);
  const intermediate='8'.repeat(40);
  const multi={...stored,reviewed_source:{...repaired,parent_sha:intermediate},
    same_pull_advance:{...stored.same_pull_advance,chain:[intermediate,candidate]}};
  persist(multi);
  assert.equal((await readTask()).body.landed_ci?.attempt_id,attempt);
  assert.equal((await readProject(project)).body.landed_ci_receipts[0]?.attempt_id,attempt);
  for(const chain of [[prior,candidate],[intermediate,prior],[intermediate,intermediate,candidate]]) {
    persist({...multi,same_pull_advance:{...multi.same_pull_advance,chain}});
    assert.equal((await readTask()).body.landed_ci,null);
  }
  for (const corrupt of [
    {same_pull_advance:{...stored.same_pull_advance,status:'reserved'}},
    {same_pull_advance:{...stored.same_pull_advance,tree:'f'.repeat(40)}},
    {same_pull_advance:{...stored.same_pull_advance,pr_number:99}},
    {reviewed_source:{...repaired,review_id:crypto.randomUUID()}},
    {merge_attempt:{...stored.merge_attempt,base_sha:'f'.repeat(40)}},
    {published_branch:'aads/repair-pr/'+crypto.randomUUID()},
  ]) {
    persist({...stored,...corrupt});
    assert.equal((await readTask()).body.landed_ci,null);
    assert.deepEqual((await readProject(project)).body.landed_ci_receipts,[]);
  }
});
for (const state of ['pending','failed','blocked',null]) test('native landed state is never inferred: '+state, async t => {
  const { save, readTask } = await fixture(t);
  save({state, receipt:state === 'pending' || state === 'blocked' ? {tree:undefined,runs:undefined} : {}});
  assert.equal((await readTask()).body.landed_ci?.state ?? null,state);
});

for (const [name, record] of [
  ['different owner',{ownerId:'irrelevant-owner'}],
  ['different namespace',{scope:'verification:'+crypto.randomUUID()}],
  ['different repository',{run:{repository:'synthetic/wrong'}}],
  ['previous attempt',{attemptId:'attempt_'+crypto.randomUUID()}],
  ['stale candidate',{run:{task:{id:task,attempt_id:attempt,head_sha:'e'.repeat(40),tree_sha:tree}}}],
  ['unrelated landed commit',{receipt:{head:'e'.repeat(40)}}],
  ['mismatched tree',{receipt:{tree:'e'.repeat(40)}}],
  ['no native workflow',{receipt:{runs:[]}}],
  ['no persisted observation',{withEvent:false}],
  ['not merged',{run:{state:'checking'}}],
]) test('does not expose receipt from '+name,async t=>{
  const { save, readTask, readProject } = await fixture(t);
  save(record);
  assert.equal((await readTask()).body.landed_ci,null);
  assert.deepEqual((await readProject(project)).body.landed_ci_receipts,[]);
});

test('browser shows saved native receipts in the real Task and Project, not as human acceptance', {
  skip: !process.env.OBSERVATORY_LANDED_CI_E2E, timeout:40_000,
}, async t => {
  const { readdir, readFile } = await import('node:fs/promises');
  const { chromium } = await import('playwright');
  const { startStage } = await import('./staging-fixture.mjs');
  const part = await fixture(t,'synthetic-staging-owner');
  const integration = part.save({state:'pending',receipt:{tree:undefined,runs:undefined}});
  const dist = new URL('../dist/',import.meta.url);
  const assets = { '/':{type:'text/html',content:await readFile(new URL('index.html',dist),'utf8')} };
  for (const file of await readdir(new URL('assets/',dist))) {
    assets['/assets/'+file] = {type:file.endsWith('.css')?'text/css':'text/javascript',
      content:await readFile(new URL('assets/'+file,dist),'utf8')};
  }
  const stage = await startStage(part,{assets,applicationRepository:repository});
  t.after(() => stage.close());
  const browser = await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion:'reduce', viewport:{width:1250,height:1050},
    extraHTTPHeaders:{authorization:'Bearer '+stage.proof} });
  page.setDefaultTimeout(7_000);
  await page.goto(stage.origin + '/#tasks/' + task);
  assert.equal((await stage.run('/api/task-engine/v1',{op:'get',task_id:task})).body.landed_ci?.state,'pending');
  const evidence = page.getByRole('region',{name:'Execution and delivery evidence'});
  await evidence.getByText('Native post-merge CI: Pending',{exact:true}).waitFor();
  await evidence.getByText('No owner review evidence recorded.',{exact:true}).waitFor();
  const version = (await part.readTask()).body.version;
  const prior = JSON.parse(part.sqlite.prepare('SELECT record FROM integration_runs WHERE id = ?').get(integration).record);
  part.sqlite.prepare('UPDATE integration_runs SET version = 2, record = ?, event = ? WHERE id = ?')
    .run(JSON.stringify({...prior,landed_ci:{state:'passed',head:landed,tree,runs:[42]}}),
      JSON.stringify({operation_id:crypto.randomUUID(),kind:'landed_ci_observed',at,head_sha:candidate,pr_number:13}),integration);
  assert.equal((await part.readTask()).body.version,version,'The native receipt does not amend the Task');
  await page.getByRole('button',{name:'Refresh records'}).click();
  await evidence.getByText('Native post-merge CI: Passed',{exact:true}).waitFor();
  assert.equal(await evidence.getByRole('link',{name:'GitHub Actions run #42'}).getAttribute('href'),
    'https://github.com/' + repository + '/actions/runs/42');
  await page.goto(stage.origin + '/#projects/' + project);
  const panel = page.locator('#project-verification');
  await panel.getByText('Native post-merge CI: Passed',{exact:true}).waitFor();
  assert.equal(await panel.getByRole('link',{name:taskRecord.title,exact:true}).getAttribute('href'),'#tasks/'+task);
  await page.goto(stage.origin + '/#projects/' + otherProject);
  await panel.getByText('No native post-merge CI receipt recorded.',{exact:true}).waitFor();
});

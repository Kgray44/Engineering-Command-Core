import {mintLandedObservation} from './landed-observation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { createCommandCore } from './command-core.mjs';
import { openCommandCoreStageConnector } from '../../../scripts/agent/command-core-stage-connector.mjs';

const fixture = [
  { id: 'aetherwake', name: 'Aetherwake', repository: 'synthetic/one', binding: 'ONE', origin: 'https://one.fixture.test' },
  { id: 'voyagewright', name: 'Voyagewright', repository: 'synthetic/two', binding: 'TWO', origin: 'https://two.fixture.test' },
];
const actualRepos=fixture.map((app,index)=>({...app,repository:index?'Kgray44/treasurehuntSoT':'Kgray44/Aetherwake'}));
const journal = JSON.parse(readFileSync(new URL('./drizzle/meta/_journal.json', import.meta.url)));

function partition(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const { tag } of journal.entries) {
    sqlite.exec(readFileSync(new URL('./drizzle/' + tag + '.sql', import.meta.url), 'utf8'));
  }
  const DB = { prepare(sql) {
    const statement = sqlite.prepare(sql);
    return { bind: (...args) => ({
      first: async () => statement.get(...args) ?? null,
      all: async () => ({ results: statement.all(...args) }),
      run: async () => ({ meta: statement.run(...args) }),
    }) };
  } };
  return { sqlite, DB };
}

function setup(t,{deliveryIngress=false,provider}={}) {
  const applications=deliveryIngress?actualRepos:fixture;
  const one = partition(t);
  const two = partition(t);
  for (const [part, app] of [[one, applications[0]], [two, applications[1]]]) {
    part.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)').run(app.id, app.repository, 'engineering');
  }
  const owner = 'synthetic-owner';
  const env = {
    ONE: { DB: one.DB, OBSERVATORY_TASK_ENGINE_OWNER_ID: owner, OBSERVATORY_TASK_WORKER_KEY: 'a'.repeat(64), GITHUB_READ_TOKEN: 'one-fixture' },
    TWO: { DB: two.DB, OBSERVATORY_TASK_ENGINE_OWNER_ID: owner, OBSERVATORY_TASK_WORKER_KEY: 'b'.repeat(64), GITHUB_READ_TOKEN: 'two-fixture' },
  };
  if(deliveryIngress) Object.assign(env,{ECC_GITHUB_CHECKS_APP_ID:'123',ECC_GITHUB_CHECKS_INSTALLATION_ID:'321',
    ECC_GITHUB_CHECKS_APP_PEM:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'})});
  const requests = [];
  const engine = createCommandCore({
    applications, assets: {}, trustedIdentity: request => request.headers.get('oai-authenticated-user-id'),
    ...(deliveryIngress?{trustedWorkerIngress:request=>request.headers.get('x-test-site-ingress')==='trusted'}:{}),
    validate: () => true, validateEvent: () => true, sourceRevision: 'd'.repeat(40),
    fetcher: async (url, init) => {
      requests.push({ url, credential: new Headers(init?.headers).get('authorization'), method: init?.method, body: init?.body });
      if(deliveryIngress && String(url).endsWith('/access_tokens')){
        const {repositories}=JSON.parse(init.body);
        return Response.json({token:'ghs_'+'g'.repeat(40),permissions:{checks:'read'},
          expires_at:new Date(Date.now()+3600_000).toISOString(),repositories:repositories.map(name=>({full_name:'Kgray44/'+name}))},
          {status:201});
      }
      if(provider)return provider(String(url),init);
      if (init?.method === 'PUT') return Response.json({}, { status: 201 });
      return Response.json(String(url).endsWith('/git/ref/heads/main')
        ? { ref: 'refs/heads/main', object: { sha: 'a'.repeat(40) } }
        : { message: 'Synthetic provider response' }, { status: String(url).endsWith('/git/ref/heads/main') ? 200 : 404 });
    },
  });
  const call = async (app, path, body, identity = owner, extraHeaders = {}) => {
    const origin = fixture[app].origin;
    const response = await engine.fetch(new Request(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'oai-authenticated-user-id': identity, 'content-type': 'application/json', origin, ...extraHeaders },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), env);
    return { status: response.status, body: await response.json() };
  };
  const task = (app, body) => call(app, '/api/task-engine/v1', body);
  const rpc = (app, name, args) => call(app, '/mcp', {
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  });
  const workerRPC = async (app, name, args, key, extraHeaders={}) => {
    const response=await engine.fetch(new Request(fixture[app].origin+'/worker/mcp',{method:'POST',
      headers:{'content-type':'application/json','x-test-site-ingress':'trusted',authorization:'Bearer '+key,...extraHeaders},
      body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}})}),env);
    return {status:response.status,body:await response.json()};
  };
  return { call, task, rpc, workerRPC, requests, one, two, env };
}
const taskFields = { title: 'Synthetic task', objective: 'Write a synthetic evidence file', primary: 'backend',
  profile_id: 'backend', criteria: ['Evidence is readable'] };

test('staging routes verifier telemetry only to the scoped independent worker',async t=>{
  const {workerRPC,call,one,two,env}=setup(t,{deliveryIngress:true});
  env.ONE.OBSERVATORY_VERIFIER_WORKER_KEY='c'.repeat(64);
  env.TWO.OBSERVATORY_VERIFIER_WORKER_KEY='d'.repeat(64);
  const worker_id=crypto.randomUUID();
  const request={op:'heartbeat',worker_id,version:'fixture'};
  const tick=(app,application_id,key)=>workerRPC(app,'verifier_v1',{application_id,request},key.repeat(64));
  assert.equal((await tick(0,'aetherwake','a')).status,403);
  assert.equal((await tick(0,'voyagewright','c')).status,403);
  assert.equal((await tick(1,'voyagewright','c')).status,403);
  assert.ok((await call(0,'/api/verifier/v1',request)).status>=400);
  const reply=await tick(0,'aetherwake','c');
  assert.equal(reply.status,200);
  assert.equal(reply.body.result.structuredContent.accepted,true);
  assert.equal(one.sqlite.prepare('SELECT worker_id FROM verifier_workers').get().worker_id,worker_id);
  assert.equal(two.sqlite.prepare('SELECT COUNT(*) AS n FROM verifier_workers').get().n,0);
  for(const op of ['storage_wait','storage_resume','claim_task']){
    const request={op}; // Authorized transport reaches the normal fail-closed receipt validator.
    const call=(key,application_id='aetherwake')=>workerRPC(0,'verifier_v1',{application_id,request},key.repeat(64));
    assert.equal((await call('a')).status,403);
    assert.equal((await call('c','voyagewright')).status,403);
    assert.equal((await call('c')).body.result.structuredContent.status,400);
  }
});

test('scoped worker ingress delivers a preauthorized independently reviewed Task only in its application',async t=>{
  const {workerRPC,one,two,env}=setup(t,{deliveryIngress:true});
  const task='task_'+crypto.randomUUID(), attempt='attempt_'+crypto.randomUUID(), session=crypto.randomUUID();
  const candidate='e'.repeat(40), base='a'.repeat(40), tree='f'.repeat(40);
  const now=Date.now(), owner=env.ONE.OBSERVATORY_TASK_ENGINE_OWNER_ID;
  for (const [part,scope,app,digit] of [[one,env.ONE,actualRepos[0],'7'],[two,env.TWO,actualRepos[1],'8']]) {
    Object.assign(scope,{OBSERVATORY_DELIVERY_WORKER_KEY:digit.repeat(64),OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID:owner,
      GITHUB_INTEGRATION_PUBLISH_TOKEN:'github_pat_'+digit.repeat(40),OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID:owner,
      OBSERVATORY_AUTOMATIC_DELIVERY_SINCE:new Date(now-60_000).toISOString(),
      OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE:JSON.stringify([task])});
    part.sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
      .run(owner,'live',task,new Date(now).toISOString(),JSON.stringify({id:task,repository:app.repository,owner_acceptance:'not_reviewed'}),5,
        JSON.stringify({state:'verifying',event:{operation_id:crypto.randomUUID()},attempts:[{id:attempt,executor:'codex',state:'verifying',branch:'codex/fixture',
          session_id:session,revision:base,candidate_revision:candidate,finished_at:new Date(now).toISOString()}]}));
    part.sqlite.prepare(`INSERT INTO verifier_reviews
      (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,report,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'passed',?,?,?)`).run(owner,'live',app.repository,crypto.randomUUID(),task,5,attempt,candidate,
      JSON.stringify({revision:candidate,base_revision:base,spec_version:1,implementation_session:session}),
      JSON.stringify({outcome:'passed',tree,session_id:crypto.randomUUID()}),now);
  }
  const tick=(app,key)=>workerRPC(app,'delivery_v1',{application_id:fixture[app].id,
    request:{op:'delivery_tick',operation_id:crypto.randomUUID()}},key.repeat(64));
  const initial=(await tick(0,'7')).body.result.structuredContent;
  assert.equal(initial.step,null,JSON.stringify(initial));
  const grant={task_id:task,repository:actualRepos[0].repository,spec_version:1,expires_at:now+60_000};
  env.ONE.OBSERVATORY_AUTOMATIC_DELIVERY_VERIFIER_GRANT=JSON.stringify(grant);
  env.TWO.OBSERVATORY_AUTOMATIC_DELIVERY_VERIFIER_GRANT=JSON.stringify(grant);
  assert.equal((await tick(0,'a')).status,403,'implementation cannot use the separate delivery role');
  assert.equal((await tick(1,'8')).body.result.structuredContent.step,null,'same ID under another repository is not granted');
  const observed=(await tick(0,'7')).body.result.structuredContent;
  assert.equal(observed.step,'start');
  assert.equal(observed.run.task.tree_sha,tree);
});

test('the shared Site forwards each application’s staged policy and only its dedicated generation operations',async t=>{
  const {workerRPC,task,call,rpc,env,one,two,requests}=setup(t,{deliveryIngress:true});
  const now=Date.now(), operation_id=crypto.randomUUID(), attempt_id='attempt_'+crypto.randomUUID(), revision='e'.repeat(40);
  for(const [index,part,scope,deliveryKey,verifierKey,actionsKey] of [
    [0,one,env.ONE,'7','c','i'],[1,two,env.TWO,'8','d','j'],
  ]) {
    const {repository,id:application_id}=actualRepos[index];
    const owner=scope.OBSERVATORY_TASK_ENGINE_OWNER_ID;
    const registered=await task(index,{op:'register',fields:taskFields,operation_id});
    assert.equal(registered.status,201);
    const {id:task_id}=registered.body.task;
    const engine={state:'verifying',executor:'codex',event:{operation_id:crypto.randomUUID()},attempts:[{
      id:attempt_id,state:'verifying',executor:'codex',revision:'a'.repeat(40),candidate_revision:revision,
      session_id:crypto.randomUUID(),branch:'codex/aads-task-'+task_id.slice(5),finished_at:new Date(now).toISOString(),
    }]};
    part.sqlite.prepare('UPDATE proposals SET engine=?,version=2 WHERE task_id=?').run(JSON.stringify(engine),task_id);
    Object.assign(scope,{
      OBSERVATORY_DELIVERY_WORKER_KEY:deliveryKey.repeat(64),OBSERVATORY_VERIFIER_WORKER_KEY:verifierKey.repeat(64),
      OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID:owner,GITHUB_INTEGRATION_PUBLISH_TOKEN:'github_pat_'+deliveryKey.repeat(40),
      OBSERVATORY_CI_OWNER_ID:owner,GITHUB_ACTIONS_TOKEN:'github_pat_'+actionsKey.repeat(40),
      OBSERVATORY_INTEGRATION_TRANSFER_ENABLED:'true',OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID:owner,
      OBSERVATORY_AUTOMATIC_DELIVERY_SINCE:new Date(now-60_000).toISOString(),
      OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE:JSON.stringify([task_id]),
      OBSERVATORY_AUTOMATIC_DELIVERY_VERIFIER_GRANT:JSON.stringify({
        task_id,repository,spec_version:1,lane_ruleset_id:77,expires_at:now+60_000,initial_publication_paths:['src/fixture.mjs'],
      }),
    });
    const complete=index===0;
    if(complete) scope.OBSERVATORY_DELIVERY_GENERATIONS_ENABLED='true';
    const policyRoute='/api/integrations/v1';
    const policy=await call(index,policyRoute+'?delivery_policy=1');
    assert.deepEqual(policy.body.capabilities,{ci:true,pr:true,merge:false});
    assert.equal((await call(index,policyRoute)).body.access.publish_enabled,false,'policy metadata grants no owner write');
    assert.equal((await call(index,policyRoute,{op:'publish',id:crypto.randomUUID(),expected_version:1,
      operation_id:crypto.randomUUID(),head_sha:revision})).status,403);
    if(complete) assert.equal((await call(index,policyRoute,{op:'save_delivery_policy',expected_version:0,
      settings:{...policy.body.settings,pre_pr_completion_check:true}})).status,200);
    const verifier=await call(index,'/api/verifier/v1',{op:'policy',task_id,mode:'independent',expires_at:now+60_000});
    assert.equal(verifier.body.policy.delivery_sequence,complete?'completion_first':'pr_first');
    const claim=await workerRPC(index,'verifier_v1',{application_id,request:{op:'claim',receipt:crypto.randomUUID(),
      worker_id:crypto.randomUUID(),supports_custody:true,supports_completion_review:true}},verifierKey.repeat(64));
    assert.equal(claim.body.result.structuredContent.claim.purpose,complete?'completion':'custody');
    const request={op:'generation_pending_readback',task_ids:[task_id],operation_id:crypto.randomUUID(),
      worker_id:crypto.randomUUID(),supports_delivery_generations:true};
    assert.equal((await workerRPC(index,'delivery_v1',{application_id,request},verifierKey.repeat(64))).status,403);
    assert.equal((await rpc(index,'delivery_v1',{application_id,request})).status,403);
    const before=requests.length;
    const namespace=crypto.randomUUID();
    assert.equal((await workerRPC(index,'delivery_v1',{application_id,request,verification:namespace},deliveryKey.repeat(64))).status,403);
    assert.equal((await workerRPC(index,'delivery_v1',{application_id,request},deliveryKey.repeat(64),
      {'x-observatory-verification':namespace})).status,403);
    assert.equal(requests.length,before,'verification requests never reach the live GitHub reader');
    const generation=await workerRPC(index,'delivery_v1',{application_id,request},deliveryKey.repeat(64));
    assert.equal(generation.body.result.structuredContent.status,complete?200:403);
    if(!complete) assert.equal(requests.length,before,'disabled application makes no GitHub request');
  }
  env.ONE.GITHUB_PROPOSAL_TOKEN=env.ONE.GITHUB_INTEGRATION_PUBLISH_TOKEN;
  const before=requests.length;
  const denied=await workerRPC(0,'delivery_v1',{application_id:actualRepos[0].id,
    request:{op:'delivery_tick',operation_id:crypto.randomUUID()}},env.ONE.OBSERVATORY_DELIVERY_WORKER_KEY);
  assert.equal(denied.body.result.structuredContent.status,403,'a proposal token cannot act as the dedicated publisher');
  assert.equal(requests.length,before,'a rejected credential never reaches GitHub');
  delete env.ONE.GITHUB_PROPOSAL_TOKEN;
  env.TWO.GITHUB_INTEGRATION_PUBLISH_TOKEN=env.ONE.GITHUB_INTEGRATION_PUBLISH_TOKEN;
  assert.equal((await call(0,'/api/integrations/v1?delivery_policy=1')).status,503,
    'a shared mutation credential fails the partition check even when the browser receives no credential');
});

test('one engine keeps equal task IDs, credentials, and queues independent across applications', async t => {
  const { task, rpc, requests } = setup(t);
  const operation_id = crypto.randomUUID();
  const tasks = await Promise.all([0, 1].map(app => task(app, { op: 'register', operation_id, fields: taskFields })));
  assert.deepEqual(tasks.map(result => result.status), [201, 201]);
  assert.equal(tasks[0].body.task.id, tasks[1].body.task.id);
  assert.deepEqual(tasks.map(result => result.body.task.repository), ['synthetic/one', 'synthetic/two']);
  for (const {url, credential} of requests.filter(request => request.url.includes('/repos/'))) {
    assert.match(url, credential === 'Bearer one-fixture' ? /\/repos\/synthetic\/one\// : /\/repos\/synthetic\/two\//);
  }
  for (const [index, result] of tasks.entries()) {
    assert.equal((await task(index, { op: 'command', task_id: result.body.task.id, expected_version: result.body.version,
      operation_id: crypto.randomUUID(), action: { type: 'admit', executor: 'codex' } })).status, 200);
  }
  const claim = { op: 'claim', operation_id: crypto.randomUUID(), worker_id: crypto.randomUUID() };
  const worker = (id, key, request = claim) => rpc(0, 'task_engine_v1', {
    application_id: fixture[id].id, request, worker_key: key.repeat(64),
  });
  const denied = await worker(1, 'a');
  assert.equal(denied.body.result.structuredContent.status, 403);
  const results = await Promise.all([worker(0, 'a'), worker(1, 'b')]);
  const claims = results.map(result => result.body.result.structuredContent.claim);
  assert.ok(claims.every(Boolean));
  assert.notEqual(claims[0].attempt.id, claims[1].attempt.id);
  const report = (app, claim, key) => worker(app, key, { op: 'report', operation_id: crypto.randomUUID(),
    task_id: claim.task.id, attempt_id: claim.attempt.id, lease: claim.lease, report: { type: 'failed', failure: 'Synthetic worker interruption' } });
  assert.ok((await report(1, claims[0], 'b')).body.result.structuredContent.status >= 400);
  assert.equal((await report(0, claims[0], 'a')).body.result.structuredContent.status, 200);
  const independent = await task(1, { op: 'get', task_id: claims[1].task.id });
  assert.equal(independent.body.lifecycle.state, 'running');
});

test('project records are application-scoped and enforce optimistic updates', async t => {
  const { call, rpc } = setup(t);
  const id = crypto.randomUUID();
  const created = await call(0, '/api/projects', { op: 'create', id, fields: { name: 'Synthetic project', objective: 'Prove scoped storage' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.project.application_id, 'aetherwake');
  assert.equal((await call(1, '/api/projects/' + id)).status, 404);
  assert.equal((await call(0, '/api/projects/' + id, undefined, 'unassigned')).status, 403);
  assert.equal((await call(0, '/api/projects', { op: 'update', id, expected_version: 0, fields: { name: 'Stale' } })).status, 409);
  assert.equal((await rpc(0, 'projects_v1', { request: { op: 'get', id } })).body.error.code, -32602);
  const result = await rpc(0, 'projects_v1', { application_id: 'aetherwake', request: { op: 'get', id } });
  assert.equal(result.body.result.structuredContent.project.name, 'Synthetic project');
});

test('a Project milestone gate blocks claims until the dependency is accepted', async t => {
  const { call, task, rpc } = setup(t);
  const project = (body) => call(0, '/api/projects', body);
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  for (const id of [first, second]) {
    assert.equal((await project({ op: 'create', id, fields: { name: 'Synthetic project', objective: 'Prove acceptance gate' } })).status, 201);
    assert.equal((await project({ op: 'update', id, expected_version: 1, status: 'active' })).status, 200);
  }
  const milestone_id = crypto.randomUUID();
  const milestone = { op: 'milestone', id: second, milestone_id, name: 'Synthetic acceptance', acceptance: 'Confirm a reviewed receipt' };
  assert.equal((await project({ ...milestone, status: 'integrated' })).status, 201);
  const created = await project({ op: 'register_task', id: first, operation_id: crypto.randomUUID(), fields: taskFields });
  assert.equal(created.status, 201);
  assert.equal(created.body.project_id, first);
  const task_id = created.body.task.id;
  assert.equal((await project({ op: 'milestone_gate', id: first, task_id, milestone_id })).status, 200);
  assert.equal((await task(0, { op: 'command', task_id, operation_id: crypto.randomUUID(), expected_version: created.body.version,
    action: { type: 'admit', executor: 'codex' } })).status, 200);
  const claim = async () => (await rpc(0, 'task_engine_v1', { application_id: 'aetherwake', worker_key: 'a'.repeat(64),
    request: { op: 'claim', operation_id: crypto.randomUUID(), worker_id: crypto.randomUUID() } })).body.result.structuredContent.claim;
  assert.equal(await claim(), null);
  assert.equal((await project({ ...milestone, status: 'accepted', expected_version: 1 })).status, 200);
  assert.equal((await claim()).task.id, task_id);
});
test('workspace scope lists only authorized application origins', async t => {
  const { call, env } = setup(t);
  const both = await call(0, '/api/applications');
  assert.equal(both.status, 200);
  assert.deepEqual(both.body.applications.map(({ id, origin }) => ({ id, origin })),
    fixture.map(({ id, origin }) => ({ id, origin })));
  env.TWO.OBSERVATORY_TASK_ENGINE_OWNER_ID = 'other-owner';
  const scoped = await call(0, '/api/applications');
  assert.equal(scoped.status, 200);
  assert.deepEqual(scoped.body.applications.map(item => item.repository), [fixture[0].repository]);
  const stranger = await call(0, '/api/applications', undefined, 'other-owner');
  assert.equal(stranger.status, 403);
});

test('application authorization and storage identity fail closed', async t => {
  const { call, env, rpc } = setup(t);
  env.TWO.OBSERVATORY_TASK_ENGINE_OWNER_ID = 'different-owner';
  assert.equal((await call(1, '/api/projects')).status, 403);
  const applications = await rpc(0, 'list_applications', {});
  assert.deepEqual(applications.body.result.structuredContent.applications.map(app => app.id), ['aetherwake']);
  assert.equal((await rpc(0, 'task_engine_v1', { application_id: ['aetherwake', 'voyagewright'], request: { op: 'list' } })).body.error.code, -32602);
  assert.equal((await rpc(0, 'task_engine_v1', { application_id: 'voyagewright', request: { op: 'list' } })).status, 403);
  env.TWO.OBSERVATORY_TASK_ENGINE_OWNER_ID = env.ONE.OBSERVATORY_TASK_ENGINE_OWNER_ID;
  const original = env.TWO.DB;
  env.TWO.DB = env.ONE.DB;
  assert.equal((await call(1, '/api/projects')).status, 503);
  env.TWO.DB = original;
  env.TWO.GITHUB_READ_TOKEN = env.ONE.GITHUB_READ_TOKEN;
  assert.equal((await call(0, '/api/projects')).status, 503);
});

test('application Task dependencies and telemetry reject a request for the other repository', async t => {
  const { task, rpc, requests } = setup(t);
  const scoped = (app, name, params) => rpc(0, name, { application_id: fixture[app].id, ...params });
  const body = { op: 'register', operation_id: crypto.randomUUID(), fields: taskFields };
  const remote = await task(1, body);
  const mismatch = await task(0, { ...body, fields: { ...taskFields, repository: fixture[1].repository } });
  assert.equal(mismatch.status, 400);
  assert.equal(requests.some(({url}) => url.includes('/repos/synthetic/one/')), false);
  const denied = await task(0, { ...body, fields: { ...taskFields, dependencies: [remote.body.task.id] } });
  assert.equal(denied.status, 400);
  const local = await task(0, body);
  assert.equal(local.status, 201);
  const telemetry = record => ({ task_id: record.id, change: { base: null, generated_at: new Date().toISOString(),
    records: [record], events: [] } });
  const reject = await scoped(0, 'sync_task_telemetry', telemetry(remote.body.task));
  assert.equal(JSON.parse(reject.body.result.content[0].text).status, 400);
  const write = await scoped(0, 'sync_task_telemetry', telemetry(local.body.task));
  assert.match(JSON.parse(write.body.result.content[0].text).digest, /^[a-f0-9]{64}$/);
  const other = await scoped(1, 'sync_task_telemetry', { task_id: local.body.task.id });
  const baseline = JSON.parse(other.body.result.content[0].text).baseline;
  assert.equal(baseline, null);
});

test('concurrent claim retries keep one Attempt and archive only affects the owning Project', async t => {
  const { call, task, rpc } = setup(t);
  const id = crypto.randomUUID();
  const fields = { name: 'Synthetic same identity', objective: 'Verify archive and claim scope' };
  for (const app of [0, 1]) assert.equal((await call(app, '/api/projects', { op: 'create', id, fields })).status, 201);
  const linked = await call(0, '/api/projects', { op: 'register_task', id, operation_id: crypto.randomUUID(), fields: taskFields });
  const task_id = linked.body.task.id;
  assert.equal((await task(0, { op: 'command', task_id, operation_id: crypto.randomUUID(), expected_version: 1,
    action: { type: 'admit', executor: 'codex' } })).status, 200);
  const claim = async operation_id => (await rpc(0, 'task_engine_v1', { application_id: 'aetherwake', worker_key: 'a'.repeat(64),
    request: { op: 'claim', operation_id, task_ids: [task_id] } })).body.result.structuredContent;
  const operations = [crypto.randomUUID(), crypto.randomUUID()];
  const results = await Promise.all(operations.map(claim));
  assert.equal(results.filter(result => result.claim).length, 1);
  const winner = results.findIndex(result => result.claim);
  assert.equal((await claim(operations[winner])).claim.attempt.id, results[winner].claim.attempt.id);
  assert.equal((await task(0, { op: 'get', task_id })).body.attempts.length, 1);
  assert.equal((await call(0, '/api/projects', { op: 'update', id, status: 'archived', expected_version: 1 })).status, 200);
  assert.equal((await call(1, '/api/projects/' + id)).body.project.status, 'planned');
});

test('Project progress reports actual scoped execution, milestone gates and owner review', async t => {
  const { call, task, one } = setup(t);
  const project = request => call(0, '/api/projects', request);
  const id = crypto.randomUUID();
  const dependencyId = crypto.randomUUID();
  for (const projectId of [id, dependencyId]) {
    assert.equal((await project({ op: 'create', id: projectId, fields: {
      name: 'Fixture', objective: 'Verify reported progress', owner_review: projectId === id ? 'pending' : '',
    } })).status, 201);
  }
  const milestone_id = crypto.randomUUID();
  const milestone = { op: 'milestone', id: dependencyId, milestone_id, name: 'Foundation', acceptance: 'Evidence', status: 'planned' };
  assert.equal((await project(milestone)).status, 201);
  const registration = await project({ op: 'register_task', id, operation_id: crypto.randomUUID(), fields: taskFields });
  const task_id = registration.body.task.id;
  assert.equal((await project({ op: 'milestone_gate', id, task_id, milestone_id })).status, 200);
  assert.equal((await task(0, { op: 'command', task_id, expected_version: registration.body.version,
    operation_id: crypto.randomUUID(), action: { type: 'admit', executor: 'codex' } })).status, 200);
  const integrationId = crypto.randomUUID();
  one.sqlite.prepare("INSERT INTO integration_runs VALUES (?, 'live', ?, ?, ?, ?, 42, 'merged', 1, ?, '{}', ?)")
    .run('synthetic-owner', integrationId, task_id, crypto.randomUUID(), 'a'.repeat(40),
      new Date().toISOString(), JSON.stringify({ operation_id: crypto.randomUUID() }));
  const read = async () => (await call(0, '/api/projects/' + id)).body;
  const detail = await read();
  assert.equal(detail.progress.tasks.blocked, 1);
  assert.equal(detail.progress.tasks.completed, 0);
  assert.equal(detail.progress.owner_review, 'pending');
  assert.deepEqual(detail.progress.integrations, { tracked: 1, merged: 1, deployed: 0 });
  assert.equal(detail.integrations[0].repository, fixture[0].repository);
  assert.deepEqual(detail.tasks[0].blockers, [{ type: 'milestone', id: milestone_id, state: 'planned' }]);
  const portfolio = (await call(0, '/api/projects')).body;
  assert.deepEqual(portfolio.projects.find(item => item.id === id).progress, detail.progress);
  assert.equal((await call(1, '/api/projects')).body.projects.length, 0);
  assert.equal((await project({ ...milestone, expected_version: 1, status: 'accepted' })).status, 200);
  assert.equal((await read()).progress.tasks.ready, 1);
});

test('explicit proposal writes carry only the owning repository and its publication credential', async t => {
  const { call, env, requests } = setup(t);
  env.ONE.GITHUB_PROPOSAL_TOKEN = 'one-publish-fixture';
  env.TWO.GITHUB_PROPOSAL_TOKEN = 'two-publish-fixture';
  const headers = { 'x-observatory-publish': 'github', 'x-observatory-request-id': crypto.randomUUID() };
  const write = (app, repository, owner = 'synthetic-owner') => call(app, '/api/tasks', { ...taskFields, repository }, owner, headers);
  assert.equal((await write(0, fixture[1].repository)).status, 400);
  assert.equal((await write(1, fixture[1].repository, 'unassigned')).status, 403);
  assert.equal(requests.some(entry => entry.method === 'PUT'), false);
  for (const app of [0, 1]) {
    const result = await write(app, fixture[app].repository);
    assert.equal(result.status, 201);
    assert.equal(result.body.github.state, 'published');
    assert.match(result.body.github.url, new RegExp('github.com/' + fixture[app].repository + '/'));
  }
  const mutations = requests.filter(entry => entry.method === 'PUT');
  assert.equal(mutations.length, 2);
  for (const [index, mutation] of mutations.entries()) {
    assert.equal(mutation.credential, 'Bearer ' + [env.ONE, env.TWO][index].GITHUB_PROPOSAL_TOKEN);
    assert.ok(mutation.url.startsWith('https://api.github.com/repos/' + fixture[index].repository + '/contents/'));
    const payload = JSON.parse(mutation.body);
    assert.equal(payload.branch, 'observatory-proposed-tasks');
    assert.equal(JSON.parse(Buffer.from(payload.content, 'base64').toString()).repository, fixture[index].repository);
  }
});

test('staging worker transport claims only in its own partition with both ingress and executor credentials', async t => {
  const { task, env } = setup(t);
  const applications = fixture;
  const engine = createCommandCore({ applications, validate: () => true, trustedIdentity: () => null,
    trustedWorkerIngress: (request, _env, context) => context?.origin === new URL(request.url).origin });
  const { body: registered } = await task(0, { op: 'register', operation_id: crypto.randomUUID(), fields: taskFields });
  const taskId = registered.task.id;
  assert.equal((await task(0, { op: 'command', task_id: taskId, expected_version: registered.version,
    operation_id: crypto.randomUUID(), action: { type: 'admit', executor: 'codex' } })).status, 200);
  const connect = (originIndex, { appIndex = originIndex, accessIndex = originIndex, keyIndex = originIndex } = {}) =>
    openCommandCoreStageConnector({
      endpoint: applications[originIndex].origin + '/worker/mcp', application: applications[appIndex].id,
      workerKey: env[applications[keyIndex].binding].OBSERVATORY_TASK_WORKER_KEY, siteServiceToken: 'fixture-secret',
      fetcher: (url, init) => {
        const headers = new Headers(init.headers);
        assert.equal(headers.get('OAI-Sites-Authorization'), 'Bearer fixture-secret');
        assert.equal(init.redirect, 'error');
        assert.equal(Object.hasOwn(JSON.parse(init.body).params.arguments ?? {}, 'worker_key'), false);
        return engine.fetch(new Request(url, init), env, { origin: applications[accessIndex].origin });
      },
    });
  const claim = { op: 'claim', worker_id: crypto.randomUUID(), operation_id: crypto.randomUUID(), task_ids: [taskId] };
  const tool = 'staging.task_engine_v1';
  const worker = connect(0);
  await worker.ready();
  await assert.rejects(connect(1, { accessIndex: 0 }).ready(), { status: 401 });
  await assert.rejects(connect(1, { keyIndex: 0 }).ready(), { status: 403 });
  await assert.rejects(connect(0, { appIndex: 1 }).call({ request: claim }, tool), { status: 403 });
  await assert.rejects(worker.call({ request: { op: 'list' } }, tool), { status: 403 });
  await assert.rejects(worker.call({ request: { op: 'command' } }, tool), { status: 403 });
  await assert.rejects(connect(1).call({ task_id: taskId }, 'staging.sync_task_telemetry'), { status: 404 });
  assert.equal((await worker.call({ task_id: taskId }, 'staging.sync_task_telemetry')).baseline, null);
  const claimed = await worker.call({ request: claim, worker_key: 'never-sent-in-the-body' }, tool);
  assert.equal(claimed.claim.task.id, taskId);
});

const projectFixture = { name: 'Synthetic project', objective: 'Keep work organized' };
const categoryFixture = { name: 'Device Integration', description: 'Sensors and on-device systems', icon: '🧭', color: '#7bd4d6' };
const sortedIds = rows => rows.map(row => row.id).sort();

function projectClient(t) {
  const { call, rpc } = setup(t);
  const write = (request, app = 0) => call(app, '/api/projects', request);
  const get = (id, app = 0) => call(app, '/api/projects/' + id);
  const list = (app = 0) => call(app, '/api/projects');
  const external = async (request, app = 0, verification) => (await rpc(0, 'projects_v1', {
    application_id: fixture[app].id, request, ...(verification && { verification }),
  })).body.result.structuredContent;
  const category = async (fields = {}, app = 0) => {
    const id = crypto.randomUUID();
    assert.equal((await write({ op: 'category_create', id, fields: { ...categoryFixture, ...fields } }, app)).status, 201);
    return id;
  };
  const create = async (fields = {}, app = 0) => {
    const id = crypto.randomUUID();
    assert.equal((await write({ op: 'create', id, fields: { ...projectFixture, ...fields } }, app)).status, 201);
    return id;
  };
  return { call, write, get, list, external, category, create };
}

test('Project categories round-trip through HTTP and MCP without crossing application or verification scope', async t => {
  const { call, write, list, create, external, category } = projectClient(t);
  const unassigned = await create();
  const id = crypto.randomUUID();
  assert.equal((await external({ op: 'category_create', id, fields: categoryFixture })).status, 201);
  let item = (await list()).body.categories.find(row => row.id === id);
  assert.deepEqual(Object.fromEntries(Object.keys(categoryFixture).map(key => [key, item[key]])), categoryFixture);
  assert.equal(item.version, 1);
  const categorized = await create({ category_id: id });
  const nested = await create({ parent_project_id: categorized });
  const nestedUnassigned = await create({ parent_project_id: unassigned });
  const peerCategory = await category({ name: 'Peer category' }, 1);
  assert.deepEqual(sortedIds((await external({ op: 'list', category_id: id })).projects), [categorized, nested].sort());
  assert.deepEqual(sortedIds((await call(0, '/api/projects?category_id=' + id)).body.projects), [categorized, nested].sort());
  assert.deepEqual(sortedIds((await external({ op: 'list', category_id: null })).projects), [unassigned, nestedUnassigned].sort());
  assert.deepEqual(sortedIds((await external({ op: 'list' }, 1)).categories), [peerCategory]);
  assert.deepEqual((await external({ op: 'list' }, 0, crypto.randomUUID())).categories, []);
  const bad = await write({ op: 'create', id: crypto.randomUUID(), fields: { ...projectFixture, category_id: peerCategory } });
  assert.ok(bad.status >= 400 && bad.status < 500);
  assert.equal((await write({ op: 'category_update', id, expected_version: 1, fields: { name: 'Denied' } }, 1)).status, 404);
  assert.equal((await call(0, '/api/projects', { op: 'category_update', id, expected_version: 1, fields: { name: 'Denied' } }, 'unassigned')).status, 403);
  assert.equal((await external({ op: 'category_update', id, expected_version: 1, fields: { name: 'Device Intelligence' } })).status, 200);
  assert.equal((await external({ op: 'category_update', id, expected_version: 1, fields: { name: 'Stale' } })).status, 409);
  item = (await list()).body.categories.find(row => row.id === id);
  assert.equal(item.name, 'Device Intelligence');
  assert.equal(item.color, categoryFixture.color);
  const discovery = await call(0, '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const schema = discovery.body.result.tools.find(tool => tool.name === 'projects_v1').inputSchema.properties.request.properties;
  for (const op of ['category_create', 'category_update', 'category_reorder', 'project_reorder']) assert.ok(schema.op.enum.includes(op));
  for (const key of ['category_id', 'parent_project_id', 'category_ids', 'project_ids']) assert.ok(schema[key], key);
});

test('Reparenting preserves Project records and rejects cycles and foreign references', async t => {
  const { write, get, create, external, category } = projectClient(t);
  const category_id = await category();
  const parent = await create({ name: 'Client Capture', category_id });
  const child = await create({ name: 'Capture Lens', parent_project_id: parent });
  const grandchild = await create({ name: 'Nested program', parent_project_id: child });
  const peer = await create({ name: 'Foreign parent' }, 1);
  const milestone_id = crypto.randomUUID();
  assert.equal((await write({ op: 'milestone', id: child, milestone_id, name: 'CAP-01',
    acceptance: 'Evidence is independently reviewed', status: 'planned' })).status, 201);
  const registered = await write({ op: 'register_task', id: child, operation_id: crypto.randomUUID(), fields: taskFields });
  assert.equal(registered.status, 201);
  const task = registered.body.task.id;
  const grandchildDetail = (await get(grandchild)).body;
  assert.deepEqual(grandchildDetail.breadcrumbs.map(item => item.id), [parent, child]);
  const away = await write({ op: 'update', id: parent, expected_version: 1, fields: { parent_project_id: grandchild } });
  assert.ok(away.status >= 400 && away.status < 500);
  for (const parent_project_id of [child, peer]) {
    const invalid = await write({ op: 'update', id: child, expected_version: 1, fields: { parent_project_id } });
    assert.ok(invalid.status >= 400 && invalid.status < 500);
  }
  const childDetail = (await get(child)).body;
  const moved = await external({ op: 'update', id: child, expected_version: childDetail.project.version,
    fields: { parent_project_id: null, category_id } });
  assert.equal(moved.status, 200);
  const after = (await get(child)).body;
  assert.equal(after.project.id, child);
  assert.equal(after.project.parent_project_id, null);
  assert.equal(after.project.category_id, category_id);
  assert.deepEqual(after.breadcrumbs, []);
  assert.deepEqual(after.tasks.map(item => item.id), [task]);
  assert.deepEqual(after.milestones.map(item => item.id), [milestone_id]);
  assert.ok(childDetail.history.every(item => after.history.some(event =>
    event.kind === item.kind && event.version === item.version && event.occurred_at === item.occurred_at)));
  assert.equal((await get(parent)).body.project.parent_project_id, null);
  assert.equal((await get(grandchild)).body.project.parent_project_id, child);
  const joined = await external({ op: 'update', id: child, expected_version: after.project.version,
    fields: { parent_project_id: parent } });
  assert.equal(joined.status, 200);
  assert.equal((await get(child)).body.project.category_id, null, 'A child inherits the parent category');
});

test('Project and category rollups count each nested Project task once', async t => {
  const { write, list, get, create, category } = projectClient(t);
  const cat = await category();
  const root = await create({ name: 'Root', category_id: cat });
  const child = await create({ name: 'Child', parent_project_id: root });
  const leaf = await create({ name: 'Leaf', parent_project_id: child });
  const independent = await create({ name: 'Independent', category_id: cat });
  const outside = await create({ name: 'Outside' });
  for (const id of [root, child, leaf, leaf, independent, outside]) {
    assert.equal((await write({ op: 'register_task', id, operation_id: crypto.randomUUID(), fields: taskFields })).status, 201);
  }
  const snapshot = (await list()).body;
  const byId = new Map(snapshot.projects.map(project => [project.id, project]));
  assert.equal(byId.get(root).progress.tasks.total, 1);
  assert.equal(byId.get(root).aggregate_progress.tasks.total, 4);
  assert.equal(byId.get(child).aggregate_progress.tasks.total, 3);
  assert.equal(byId.get(leaf).aggregate_progress.tasks.total, 2);
  assert.equal((await get(root)).body.aggregate_progress.tasks.total, 4);
  assert.equal(snapshot.categories.find(item => item.id === cat).progress.tasks.total, 5);
});

test('Category and sibling ordering can be set by MCP and reject incomplete or wrong-scope moves', async t => {
  const { write, list, create, external, category } = projectClient(t);
  const first = await category({ name: 'First' });
  const second = await category({ name: 'Second' });
  const root1 = await create({ name: 'One', category_id: first });
  const root2 = await create({ name: 'Two', category_id: first });
  const peer = await create({ name: 'Not a sibling', category_id: second });
  const sibling1 = await create({ name: 'Child one', parent_project_id: root1 });
  const sibling2 = await create({ name: 'Child two', parent_project_id: root1 });
  assert.equal((await external({ op: 'category_reorder', category_ids: [second, first] })).status, 200);
  assert.equal((await external({ op: 'project_reorder', category_id: first, parent_project_id: null, project_ids: [root2, root1] })).status, 200);
  assert.equal((await external({ op: 'project_reorder', category_id: null, parent_project_id: root1, project_ids: [sibling2, sibling1] })).status, 200);
  const state = async () => {
    const snapshot = (await list()).body;
    const ordered = rows => rows.map(({ id, position, version }) => [id, position, version]).sort();
    return [ordered(snapshot.categories), ordered(snapshot.projects)];
  };
  const beforeInvalidReorder = await state();
  for (const request of [
    { op: 'category_reorder', category_ids: [first] },
    { op: 'category_reorder', category_ids: [first, first] },
    { op: 'project_reorder', category_id: first, parent_project_id: null, project_ids: [root1, peer] },
    { op: 'project_reorder', category_id: null, parent_project_id: root1, project_ids: [sibling1] },
  ]) {
    const result = await write(request);
    assert.ok(result.status >= 400 && result.status < 500);
    assert.deepEqual(await state(), beforeInvalidReorder);
  }
  const { categories, projects } = (await list()).body;
  const index = new Map(projects.map(project => [project.id, project.position]));
  assert.ok(index.get(root2) < index.get(root1));
  assert.ok(index.get(sibling2) < index.get(sibling1));
  assert.ok(categories.find(item => item.id === second).position < categories.find(item => item.id === first).position);
});

test('Concurrent sibling reparenting cannot commit a mutual cycle', async t => {
  const { write, get, create } = projectClient(t);
  const a = await create({ name: 'A' });
  const b = await create({ name: 'B' });
  const results = await Promise.all([[a, b], [b, a]].map(([id, parent_project_id]) =>
    write({ op: 'update', id, expected_version: 1, fields: { parent_project_id } })));
  assert.equal(results.filter(result => result.status === 200).length, 1);
  assert.ok(results.some(result => result.status >= 400 && result.status < 500));
  const projects = await Promise.all([a, b].map(id => get(id)));
  assert.equal(projects.filter(result => result.body.project.parent_project_id === null).length, 1);
});

test('The hierarchy migration leaves old Project metadata, milestones and versioned history unchanged', t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const migration = '0021_project_hierarchy';
  for (const { tag } of journal.entries) {
    if (tag === migration) break;
    sqlite.exec(readFileSync(new URL('./drizzle/' + tag + '.sql', import.meta.url), 'utf8'));
  }
  const id = crypto.randomUUID();
  const scope = ['synthetic-owner', 'live'];
  const at = '2026-12-01T00:00:00.000Z';
  const metadata = JSON.stringify({ ...projectFixture, priority: 'normal', repositories: ['synthetic/one'] });
  sqlite.prepare("INSERT INTO projects (owner_id, namespace, id, status, metadata, created_at, updated_at) VALUES (?, ?, ?, 'planned', ?, ?, ?)")
    .run(...scope, id, metadata, at, at);
  sqlite.prepare("INSERT INTO milestones (owner_id, namespace, id, project_id, name, acceptance, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'planned', ?)")
    .run(...scope, crypto.randomUUID(), id, 'Old milestone', 'Existing evidence requirements', at);
  const rows = table => sqlite.prepare('SELECT * FROM ' + table).all();
  const tables = ['projects', 'project_events', 'milestones', 'project_milestone_events', 'proposals'];
  const before = tables.map(rows);
  sqlite.exec(readFileSync(new URL('./drizzle/' + migration + '.sql', import.meta.url), 'utf8'));
  assert.deepEqual(tables.map(rows), before);
  assert.deepEqual(rows('project_categories'), []);
});

test('Project and Category icon choices round-trip with independent color and legacy text', async t => {
  const { write, list, create, category, get } = projectClient(t);
  const icon = 'category-glyph:\u{1f9ed}';
  const cat=await category({ name:'Compass', icon:'legacy-project-icon:git-branch', color:'#123456' });
  const project=await create({ name:'Voyage', icon, category_id:cat });
  assert.equal((await get(project)).body.project.icon,icon);
  assert.equal((await write({ op:'update', id:project, expected_version:1, fields:{ description:'Edited without touching its icon' } })).status,200);
  assert.equal((await get(project)).body.project.icon,icon);
  assert.equal((await list()).body.categories.find(entry=>entry.id===cat).color,'#123456');
  assert.equal((await list()).body.categories.find(entry=>entry.id===cat).icon,'legacy-project-icon:git-branch');
  const literal=await category({ name:'Literal', icon:'git-branch' });
  assert.equal((await list()).body.categories.find(entry=>entry.id===literal).icon,'git-branch');
  const legacy=await create({ name:'Legacy', icon:'git-branch' });
  assert.equal((await get(legacy)).body.project.icon,'git-branch');
  for(const value of ['unregistered-id','category-glyph:'+String.fromCodePoint(0x1f9ed).repeat(9),'category-glyph:\u0001']) {
    assert.equal((await write({op:'update',id:legacy,expected_version:1,fields:{icon:value}})).status,400);
  }
});

for(const transport of ['MCP','HTTP']) test('shared private '+transport+' collector limits authority and automatically records outcome notes',async t=>{
  const now=Date.now(), at=new Date(now).toISOString();
  const [head,tree,parent,landed]=['1','2','3','4'].map(x=>x.repeat(40));
  const repository=actualRepos[0].repository;
  const urlFor='https://github.com/'+repository+'/actions/runs/123/job/555';
  const id=crypto.randomUUID(),task='task_'+crypto.randomUUID(),attempt='attempt_'+crypto.randomUUID();
  const oldId=crypto.randomUUID(),oldTask='task_'+crypto.randomUUID(),oldAttempt='attempt_'+crypto.randomUUID();
  const {env,one,requests,rpc,call,workerRPC}=setup(t,{deliveryIngress:true,provider:async(input,init)=>{
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer ghs_'+'g'.repeat(40));
    assert.ok(init.method===undefined||init.method==='GET');
    const route=new URL(input).pathname;
    const root='/repos/'+repository;
    if(route===root+'/pulls/42')return Response.json({number:42,state:'closed',merged:true,merged_at:at,merge_commit_sha:landed,
      base:{ref:'main',repo:{id:9,full_name:repository}},head:{sha:head,ref:'codex/fixture',repo:{id:9,full_name:repository}}});
    if(route===root+'/git/ref/heads/main')return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:landed}});
    if(route===root+'/commits/'+head)return Response.json({sha:head,parents:[{sha:parent}],commit:{tree:{sha:tree}}});
    if(route===root+'/commits/'+landed)return Response.json({sha:landed,commit:{tree:{sha:tree}}});
    if(route===root+'/commits/'+landed+'/check-runs')return Response.json({total_count:1,check_runs:[{head_sha:landed,
      name:'native-required',app:{id:8},status:'completed',conclusion:'success',details_url:urlFor}]});
    if(route===root+'/actions/runs')return Response.json({total_count:1,workflow_runs:[{head_sha:landed,event:'push',
      head_branch:'main',repository:{full_name:repository},head_repository:{full_name:repository},id:123}]});
    return Response.json({}, {status:404});
  }});
  const owner=env.ONE.OBSERVATORY_TASK_ENGINE_OWNER_ID;
  function seed(integration,task_id,attempt_id,prospective) {
    const source={id:task_id,attempt_id,head_sha:head,tree_sha:tree,parent_sha:parent,branch:'codex/fixture'};
    const pr=prospective?42:43, run={id:integration,repository,state:'merged',version:1,target:'main',
      policy:{approval:'verified_delivery_defaults'},head_sha:head,pr_number:pr,task:source,
      evidence:{state:'merged',pr_number:pr,merged_sha:landed,observed_head:head,tree_sha:tree},merge_attempt:{
        id:crypto.randomUUID(),head_sha:head,base_sha:parent,status:'merged',checks:[{context:'native-required',app:8}]}};
    if(prospective) run.landed_observation=mintLandedObservation({run,repository,taskVersion:1,now});
    one.sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,1)')
      .run(owner,'live',task_id,at,JSON.stringify({repository,owner_acceptance:'not_reviewed'}),
        JSON.stringify({attempts:[{id:attempt_id,candidate_revision:head}],event:{operation_id:crypto.randomUUID()}}));
    one.sqlite.prepare('INSERT INTO integration_runs(owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES (?,?,?,?,?,?,?,\'merged\',1,?,?,?)')
      .run(owner,'live',integration,task_id,attempt_id,head,pr,at,JSON.stringify(run),JSON.stringify({operation_id:crypto.randomUUID(),kind:'merge_response'}));
  }
  seed(id,task,attempt,true);
  seed(oldId,oldTask,oldAttempt,false);
  const body={application_id:'aetherwake',integration_id:id,operation_id:crypto.randomUUID()};
  const collect=(args=body)=>rpc(0,'landed_ci_v1',args);
  env.ECC_LANDED_RECEIPT_COLLECTION_ENABLED='true';
  assert.equal((await collect()).status,403,'unscoped process flag does not activate an app');
  const list=async app=>(await call(app,'/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'})).body.result.tools;
  assert.equal((await list(0)).some(tool=>tool.name==='landed_ci_v1'),false);
  env.ONE_ECC_LANDED_RECEIPT_COLLECTION_ENABLED='true';
  assert.ok((await list(0)).find(tool=>tool.name==='landed_ci_v1').inputSchema.required.includes('application_id'));
  assert.equal((await list(1)).some(tool=>tool.name==='landed_ci_v1'),false);
  assert.equal((await rpc(1,'landed_ci_v1',body)).status,403,'sibling origin cannot address the enabled app');
  assert.equal((await rpc(1,'landed_ci_v1',{...body,application_id:'voyagewright'})).status,403,'sibling app was not enabled');
  assert.equal((await collect({...body,application_id:undefined})).body.error.code,-32602);
  assert.equal((await collect({...body,application_id:'voyagewright'})).status,403);
  assert.equal((await collect({...body,verification:crypto.randomUUID()})).status,403);
  const message={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'landed_ci_v1',arguments:body}};
  assert.equal((await call(0,'/mcp',message,'unknown-owner')).status,403);
  assert.equal((await call(0,'/mcp',message,owner,{'x-observatory-verification':crypto.randomUUID()})).status,403);
  assert.equal((await workerRPC(0,'landed_ci_v1',body,env.ONE.OBSERVATORY_TASK_WORKER_KEY)).status,403);
  env.ONE.OBSERVATORY_DELIVERY_WORKER_KEY='c'.repeat(64);
  assert.equal((await workerRPC(0,'landed_ci_v1',body,env.ONE.OBSERVATORY_DELIVERY_WORKER_KEY)).status,403);
  assert.equal((await collect({...body,integration_id:oldId})).body.result.structuredContent.status,404,'no grant means no collection');
  assert.equal(requests.length,0);
  const appId=env.ECC_GITHUB_CHECKS_APP_ID;
  delete env.ECC_GITHUB_CHECKS_APP_ID;
  assert.equal((await collect()).body.result.structuredContent.status,503);
  assert.equal(requests.length,0);
  env.ECC_GITHUB_CHECKS_APP_ID=appId;
  const request=async ()=>{
    if(transport==='MCP')return (await collect()).body.result.structuredContent;
    const {integration_id,operation_id}=body;
    const result=await call(0,'/api/landed-ci/v1',{integration_id,operation_id});
    return {status:result.status,...result.body};
  };
  assert.deepEqual(await request(),{status:200,state:'passed'});
  const notePath='/api/engineering-memory/v1?task_id='+task;
  const {notes}= (await call(0,notePath)).body;
  assert.equal(notes.length,2);
  assert.equal(notes.find(note=>note.title==='Protected merge recorded')?.href,'https://github.com/'+repository+'/pull/42');
  assert.equal(notes.find(note=>note.title==='Landed CI passed')?.href,'https://github.com/'+repository+'/actions/runs/123');
  assert.ok(notes.every(note=>note.attempt_id===attempt&&note.revision===head));
  assert.deepEqual((await call(1,notePath)).body.notes,[]);
  assert.deepEqual(await request(),{status:200,state:'passed',replayed:true});
  assert.equal((await call(0,notePath)).body.notes.length,2);
  assert.ok(requests.length>=6);
  const [token,...reads]=requests;
  assert.equal(token.method,'POST');
  const requested=JSON.parse(token.body);
  assert.deepEqual(requested.repositories,['Aetherwake']);
  assert.ok(Object.values(requested.permissions).every(value=>value==='read'));
  assert.ok(reads.every(p=>!p.method||p.method==='GET'));
});

test('delivery settings connector reads exact saved live values without accepting edit or worker requests', async t=>{
  const {call,rpc,workerRPC,requests,env}=setup(t,{deliveryIngress:true});
  env.TWO.OBSERVATORY_AUTOMATIC_DELIVERY_SINCE='2099-01-01T00:00:00.000Z';
  env.TWO.OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID=env.TWO.OBSERVATORY_TASK_ENGINE_OWNER_ID;
  env.TWO.OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID=env.TWO.OBSERVATORY_TASK_ENGINE_OWNER_ID;
  env.TWO.OBSERVATORY_DELIVERY_WORKER_KEY='c'.repeat(64);
  env.TWO.GITHUB_INTEGRATION_PUBLISH_TOKEN='github_pat_'+'d'.repeat(40);
  const names=['aetherwake','voyagewright'];
  const defaults={auto_ci:true,auto_pr:true,auto_merge:true,pre_pr_completion_check:false,automatic_delivery_limit:10};
  const saved={auto_ci:false,auto_pr:true,auto_merge:false,pre_pr_completion_check:true,automatic_delivery_limit:10};
  const http='/api/integrations/v1';
  const list=await call(0,'/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'});
  assert.deepEqual(list.body.result.tools.find(row=>row.name==='delivery_policy_v1')?.inputSchema.required,['application_id']);
  assert.equal((await call(0,http,{op:'save_delivery_policy',expected_version:0,settings:saved})).status,200);
  for(const [index,application_id] of names.entries()) {
    const response=await rpc(0,'delivery_policy_v1',{application_id});
    const result=response.body.result?.structuredContent;
    const fromSite=(await call(index,http+'?delivery_policy')).body;
    assert.deepEqual(result,{status:200,application_id,repository:index?'Kgray44/treasurehuntSoT':'Kgray44/Aetherwake',
      source:index?'defaults':'saved',...fromSite});
    assert.deepEqual(result.settings,index?defaults:saved);
    assert.equal(result.readiness.reason,index?'start_time_hold':'automatic_delivery_unconfigured');
  }
  const missing='task_'+crypto.randomUUID();
  assert.equal((await rpc(0,'delivery_policy_v1',{application_id:names[0],task_id:missing})).body.result.structuredContent.status,404);
  assert.equal((await call(1,http+'?delivery_policy&task_id='+missing)).status,404);
  assert.equal((await rpc(0,'delivery_policy_v1',{})).body.error.code,-32602);
  assert.equal((await rpc(0,'delivery_policy_v1',{application_id:names[0],settings:defaults})).body.error.code,-32602);
  assert.equal((await rpc(0,'delivery_policy_v1',{application_id:names[0],verification:crypto.randomUUID()})).body.error.code,-32602);
  assert.equal((await workerRPC(0,'delivery_policy_v1',{application_id:names[0]},'a'.repeat(64))).status,403);
  assert.deepEqual((await call(0,http+'?delivery_policy')).body.settings,saved);
  assert.equal(requests.length,0);
});

test('checkout planning is read-only and worker-scoped on staged ingress',async t=>{
  const {workerRPC,rpc,one,two,env}=setup(t,{deliveryIngress:true});
  env.ONE.OBSERVATORY_VERIFIER_WORKER_KEY='c'.repeat(64);
  env.TWO.OBSERVATORY_VERIFIER_WORKER_KEY='d'.repeat(64);
  const request={op:'cleanup_eligibility',task_id:'task_'+crypto.randomUUID(),attempt_id:'attempt_'+crypto.randomUUID(),
    revision:'e'.repeat(40),tree:'f'.repeat(40)};
  const read=(app,application_id,key,extra={})=>workerRPC(app,'verifier_v1',{application_id,request,...extra},key.repeat(64));
  assert.equal((await read(0,'aetherwake','a')).status,403);
  assert.equal((await read(0,'voyagewright','c')).status,403);
  assert.equal((await read(1,'voyagewright','c')).status,403);
  assert.deepEqual((await read(0,'aetherwake','c')).body.result.structuredContent,
    {status:200,state:'held',reason:'task_not_found'});
  assert.equal((await read(0,'aetherwake','c',{verification:crypto.randomUUID()})).body.result.structuredContent.status,403);
  const ownerResponse=await rpc(0,'verifier_v1',{request});
  assert.ok(ownerResponse.status>=400||ownerResponse.body.error||ownerResponse.body.result?.structuredContent?.status===403);
  for(const partition of [one,two])
    assert.equal(partition.sqlite.prepare('SELECT COUNT(*) AS n FROM verifier_reviews').get().n,0);
});

test('Project and Subproject theme icons and optional colors round-trip through the live project API', async t => {
  const { write, list, create, category, get } = projectClient(t);
  const cat=await category({name:'Aerynth Desktop',icon:'monitor',color:'#38BDF8'});
  const parent=await create({name:'Application Shell',category_id:cat,icon:'monitor',color:'#AB12CD'});
  let saved=(await get(parent)).body.project;
  assert.equal(saved.icon,'monitor'); assert.equal(saved.color,'#AB12CD');
  const child=await create({name:'Native Shell',parent_project_id:parent,icon:'sparkles',color:'#A78BFA'});
  assert.equal((await get(child)).body.project.color,'#A78BFA');
  for(const icon of ['brain','workflow','package']) {
    const current=(await get(child)).body.project;
    assert.equal((await write({op:'update',id:child,expected_version:current.version,fields:{icon}})).status,200);
    saved=(await get(child)).body.project;
    assert.equal(saved.icon,icon); assert.equal(saved.color,'#A78BFA'); assert.equal(saved.parent_project_id,parent);
  }
  for(const color of ['red','#123','#12345678','url(x)']) {
    assert.equal((await write({op:'update',id:child,expected_version:saved.version,fields:{color}})).status,400);
  }
  assert.equal((await write({op:'update',id:child,expected_version:saved.version,fields:{color:''}})).status,200);
  assert.equal((await get(child)).body.project.color,'');
  assert.equal((await get(parent)).body.project.color,'#AB12CD');
  assert.equal((await list()).body.categories.find(entry=>entry.id===cat).color,'#38BDF8');
  assert.equal((await list()).body.categories.find(entry=>entry.id===cat).icon,'monitor');
});

test('saved execution slots rise above four, share the application queue, and never preempt active work',async t=>{
  const {workerRPC,call,task,env}=setup(t,{deliveryIngress:true});
  env.ONE.OBSERVATORY_CODEX_CLOUD='enabled';
  const rpcWorker=async(app,request)=>(await workerRPC(app,'task_engine_v1',
    {application_id:fixture[app].id,request},(app?'b':'a').repeat(64))).body.result.structuredContent;
  const register=async(app,executor='codex')=>{
    const init=await task(app,{op:'register',fields:taskFields,operation_id:crypto.randomUUID()});
    assert.equal(init.status,201);
    const task_id=init.body.task.id;
    const result=await task(app,{op:'command',task_id,expected_version:init.body.version,operation_id:crypto.randomUUID(),
      action:{type:'admit',executor}});
    assert.equal(result.status,200,JSON.stringify(result));
    return task_id;
  };
  const claim=(app,task_id,operation_id=crypto.randomUUID(),executor='codex')=>
    rpcWorker(app,{op:'claim',operation_id,task_ids:[task_id],executor});
  const pulse=app=>rpcWorker(app,{op:'worker_pulse',worker_id:crypto.randomUUID(),worker_state:'available'});
  const save=(slots,expected_version=0)=>call(0,'/api/settings',{op:'save',expected_version,values:{execution_slots:slots}});
  assert.equal((await call(0,'/api/settings')).body.preferences.values.execution_slots,'4');
  assert.equal((await save('9')).status,400);
  assert.equal((await save('5')).status,200);
  assert.equal((await pulse(0)).execution_slots,5);
  assert.equal((await pulse(1)).execution_slots,4);
  const ids=[];
  for(let i=0;i<6;i++)ids.push(await register(0));
  const other=await register(1);
  const operation_id=crypto.randomUUID();
  const firstClaim=await claim(0,ids[0],operation_id);
  assert.equal(firstClaim.claim.task.id,ids[0]);
  for(let i=1;i<5;i++)assert.equal((await claim(0,ids[i])).claim.task.id,ids[i]);
  assert.equal((await claim(0,ids[5])).dispatch_state,'busy','a sixth local task waits');
  const cloud=await register(0,'codex_cloud');
  assert.equal((await claim(0,cloud,crypto.randomUUID(),'codex_cloud')).dispatch_state,'busy','Cloud shares the task admission ceiling');
  assert.equal((await claim(1,other)).claim.task.id,other);
  const state=(await task(0,{op:'list'})).body.worker_dispatch;
  assert.equal(state.active_slots,5);
  assert.equal(state.total_slots,5);
  assert.equal((await save('2',1)).status,200);
  assert.equal((await pulse(0)).execution_slots,2);
  assert.equal((await claim(0,ids[0],operation_id)).claim.attempt.id,firstClaim.claim.attempt.id);
  assert.equal((await task(0,{op:'get',task_id:ids[0]})).body.task.state,'running','lowering the cap never stops active work');
  assert.equal((await claim(0,ids[5])).dispatch_state,'busy');
});
test('new-task attempt default is snapped at registration with exact policy and explicit override',async t=>{
  const {task,call}=setup(t,{deliveryIngress:true});
  const create=async()=>(await task(0,{op:'register',fields:taskFields,operation_id:crypto.randomUUID()})).body;
  const before=await create();
  assert.equal(before.lifecycle.max_attempt_minutes,30);
  const setting='/api/settings';
  assert.equal((await call(0,setting,{op:'save',expected_version:0,values:{new_task_attempt_minutes:'20',background_refresh_seconds:'60'}})).status,200);
  assert.equal((await call(0,setting)).body.preferences.values.background_refresh_seconds,'60');
  assert.equal((await call(1,setting)).body.preferences.values.background_refresh_seconds,'30');
  const after=await create();
  assert.equal(after.lifecycle.max_attempt_minutes,20);
  assert.equal((await task(0,{op:'get',task_id:before.task.id})).body.lifecycle.max_attempt_minutes,30);
  const override=await task(0,{op:'command',task_id:after.task.id,operation_id:crypto.randomUUID(),expected_version:after.version,
    action:{type:'admit',executor:'codex',max_attempt_minutes:10}});
  assert.equal(override.body.lifecycle.max_attempt_minutes,10);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { applyMigrations, openPartition } from './sqlite-runtime.mjs';
import { createSitesStage } from './sites-stage.mjs';
import { mintLandedObservation } from './landed-observation.mjs';

const applications = [
  { id: 'aetherwake', name: 'Aetherwake', repository: 'Kgray44/Aetherwake', origin: 'https://aetherwake.test.chatgpt.site', binding: 'AW' },
  { id: 'voyagewright', name: 'Voyagewright', repository: 'Kgray44/treasurehuntSoT', origin: 'https://voyagewright.test.chatgpt.site', binding: 'VW' },
];
const revision = 'a'.repeat(40);

test('two private Sites share an engine and keep durable Projects in distinct database bindings', async t => {
  const parts = applications.map(() => openPartition(':memory:'));
  for (const { sqlite } of parts) {
    applyMigrations(sqlite);
    t.after(() => sqlite.close());
  }
  const envs = parts.map(({ DB }, index) => ({
    DB, ECC_SITE_OWNER_ID: 'verified-user-' + index,
    ECC_FRONTEND_BRIDGE_KEY: 'f'.repeat(64), ECC_STORAGE_BRIDGE_KEY: 's'.repeat(64),
    ECC_AETHERWAKE_SITE_SERVICE_TOKEN: 'site-service-0', ECC_VOYAGEWRIGHT_SITE_SERVICE_TOKEN: 'site-service-1',
    AW_OBSERVATORY_TASK_WORKER_KEY: 'a'.repeat(64), VW_OBSERVATORY_TASK_WORKER_KEY: 'b'.repeat(64),
  }));
  let sites;
  const fetcher = (input, init) => {
    const request = new Request(input, init);
    const origin = new URL(request.url).origin;
    const index = applications.findIndex(app => app.origin === origin);
    if (index < 0) throw Error('Unexpected upstream request');
    assert.equal(request.headers.get('OAI-Sites-Authorization'), 'Bearer site-service-' + index);
    assert.equal(request.headers.has('oai-authenticated-user-id'), false);
    return sites[index].fetch(request, envs[index]);
  };
  const restart = () => {
    sites = applications.map(app => createSitesStage({ role: app.id, applications, fetcher, sourceRevision: revision }));
  };
  restart();
  const call = (index, path, body, identity = envs[index].ECC_SITE_OWNER_ID, headers = {}) => {
    const { origin } = applications[index];
    return sites[index].fetch(new Request(origin + path, {
      headers: { ...(identity ? { 'oai-authenticated-user-id': identity } : {}), ...headers,
        ...(body ? { origin, 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body), method: 'POST' } : {}),
    }), envs[index]);
  };

  const status = await Promise.all(applications.map((app, i) => call(i, '/api/status').then(result => result.json())));
  assert.deepEqual(status.map(entry => entry.application.repository), applications.map(app => app.repository));
  assert.ok(status.every(entry => entry.revision === revision));
  const created = await Promise.all(applications.map((app, i) => call(i, '/api/projects', {
    op: 'create', id: crypto.randomUUID(), fields: { name: app.name, objective: 'Qualify the staged integration' },
  })));
  assert.deepEqual(created.map(entry => entry.status), [201, 201]);
  const projects = await Promise.all(created.map(result => result.json()));
  restart();
  for (let index = 0; index < sites.length; index++) {
    const list = await (await call(index, '/api/projects')).json();
    assert.deepEqual(list.projects.map(project => project.id), [projects[index].project.id]);
    assert.equal((await call(index, '/api/projects/' + projects[1 - index].project.id)).status, 404);
    assert.equal((await call(index, '/api/projects', undefined, envs[1 - index].ECC_SITE_OWNER_ID)).status, 403);
  }
  assert.equal((await call(0, '/_ecc/frontend/api/projects', undefined, '', { 'x-ecc-bridge-key': 's'.repeat(64) })).status, 403);
  assert.equal((await call(1, '/_ecc/partition', undefined, '', { 'x-ecc-bridge-key': 'f'.repeat(64) })).status, 403);
  assert.equal((await call(0, '/api/projects', undefined, '', { 'x-ecc-bridge-key': 'f'.repeat(64) })).status, 403);
  assert.equal(parts[0].sqlite.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 1);
  assert.equal(parts[1].sqlite.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 1);

  const landedRoute='/api/landed-ci/v1';
  const operations=applications.map(({repository},index)=>{
    const {sqlite}=parts[index];
    const makeId=()=>crypto.randomUUID();
    const id=makeId(), task_id='task_'+makeId(), attempt_id='attempt_'+makeId();
    const [head,tree,parent,landed]=['1','2','3','4'].map(digit=>digit.repeat(40));
    const now=Date.now(), at=new Date(now).toISOString();
    const task={id:task_id,attempt_id,head_sha:head,tree_sha:tree,parent_sha:parent,branch:'codex/stage-fixture'};
    const run={id,repository,state:'merged',version:1,target:'main',task,head_sha:head,pr_number:42,
      policy:{approval:'verified_delivery_defaults'},evidence:{state:'merged',pr_number:42,observed_head:head,tree_sha:tree,merged_sha:landed},
      merge_attempt:{id:makeId(),head_sha:head,base_sha:parent,status:'merged',checks:[{context:'verification',app:1}]},
      landed_ci:{state:'passed',head:landed,tree,runs:[19]}};
    run.landed_observation=mintLandedObservation({run,repository,taskVersion:1,now});
    const recorded={repository,owner_acceptance:'not_reviewed'};
    const engine={attempts:[{id:attempt_id,candidate_revision:head}],event:{operation_id:makeId()}};
    sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,1)')
      .run('ecc-stage-owner','live',task_id,at,JSON.stringify(recorded),JSON.stringify(engine));
    sqlite.prepare(`INSERT INTO integration_runs(owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event)
      VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`).run('ecc-stage-owner','live',id,task_id,attempt_id,head,42,'merged',at,JSON.stringify(run),
      JSON.stringify({operation_id:makeId(),kind:'landed_ci_observed',at,head_sha:head,pr_number:42}));
    return {integration_id:id,operation_id:makeId()};
  });
  envs[0].AW_ECC_LANDED_RECEIPT_COLLECTION_ENABLED='true';
  assert.equal((await call(1,landedRoute,operations[1])).status,403);
  envs[0].VW_ECC_LANDED_RECEIPT_COLLECTION_ENABLED='true';
  assert.equal((await call(1,'/mcp',operations[1])).status,404);
  for(const index of [0,1]) {
    const receipt=await call(index,landedRoute,operations[index]);
    assert.equal(receipt.status,200);
    assert.deepEqual(await receipt.json(),{state:'passed',replayed:true});
    assert.equal((await call(index,landedRoute,operations[1-index])).status,404);
    assert.equal((await call(index,landedRoute)).status,405);
    assert.equal((await call(index,landedRoute,operations[index],envs[1-index].ECC_SITE_OWNER_ID)).status,403);
    assert.equal((await call(index,landedRoute,operations[index],undefined,{'x-observatory-verification':crypto.randomUUID()})).status,403);
    assert.equal((await call(index,landedRoute,{...operations[index],application_id:applications[1-index].id})).status,400);
  }
  const crossed=new Request(applications[1].origin+landedRoute,{method:'POST',headers:{
    'content-type':'application/json',origin:applications[0].origin,'oai-authenticated-user-id':envs[1].ECC_SITE_OWNER_ID,
  },body:JSON.stringify(operations[1])});
  assert.equal((await sites[1].fetch(crossed,envs[1])).status,403);
});

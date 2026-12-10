import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMigrations, openPartition } from './sqlite-runtime.mjs';
import { verifierOperation } from './verifier.mjs';

const task_id = 'task_10000000-0000-4000-8000-000000000001';
const attempt_id = 'attempt_10000000-0000-4000-8000-000000000002';
const session_id = '10000000-0000-4000-8000-000000000003';
const revision = 'a'.repeat(40), base = 'b'.repeat(40), tree = 'c'.repeat(40);
const repository = 'Kgray44/treasurehuntSoT';
function fixture(t) {
  const {sqlite, DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());
  applyMigrations(sqlite);
  const task={id:task_id,repository,title:'Exercise bounded verifier',objective:'Test the exact source',acceptance:{criteria:[{id:'proof-1',description:'Proof from tests'}]},owner_acceptance:'pending'};
  const engine={state:'verifying',spec_version:2,attempts:[{id:attempt_id,state:'verifying',revision:base,candidate_revision:revision,session_id,spec_version:2}],event:{operation_id:crypto.randomUUID()}};
  sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,?)')
    .run('owner','live',task_id,'2026-12-10T00:00:00Z',JSON.stringify(task),JSON.stringify(engine),1);
  const run=(body, access='owner', now=1000, scope={})=>verifierOperation({db,owner:'owner',namespace:'live',repository,body,access,now,...scope});
  return {run,sqlite,task,engine};
}
async function claim(run) {
  const enrolled=await run({op:'enroll',task_id,attempt_id,revision});
  assert.equal(enrolled.status,200);
  const receipt=crypto.randomUUID();
  const request={op:'claim',receipt};
  const first=await run(request,'worker');
  assert.equal(first.status,200);
  assert.equal(first.body.claim.task_id,task_id);
  assert.equal((await run(request,'worker')).body.claim.id,first.body.claim.id);
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID()},'worker')).body.claim,null);
  return {id:first.body.claim.id,receipt};
}
const successful=()=>({tree,session_id:crypto.randomUUID(),base,revision,outcome:'passed',criteria:[
  {id:'proof-1',status:'passed',finding:'Test exit 0',evidence:[{type:'test',path:'tests/proof.test.mjs',detail:'Passed 1 test'}]}
]});

test('manual is default; scoped enrollment is explicit and a verifier never grants human acceptance',async t=>{
  const {run,sqlite}=fixture(t);
  assert.deepEqual((await run({op:'list'})).body.reviews,[]);
  assert.equal((await run({op:'enroll',task_id,attempt_id,revision},'worker')).status,403);
  const key=await claim(run);
  assert.equal((await run({op:'report',...key,report:successful()})).status,403);
  assert.equal((await run({op:'report',...key,report:successful()},'worker',1001,{repository:'Kgray44/Aetherwake'})).status,404);
  const report=successful();
  assert.equal((await run({op:'report',...key,report},'worker')).status,200);
  assert.equal((await run({op:'report',...key,report},'worker')).status,200);
  assert.equal((await run({op:'report',...key,report:{...report,tree:'d'.repeat(40)}},'worker')).status,409);
  assert.equal((await run({op:'list'})).body.reviews[0].state,'passed');
  const task=JSON.parse(sqlite.prepare('SELECT record FROM proposals').get().record);
  assert.equal(task.owner_acceptance,'pending');
});
test('missing criterion, same implementation session, stale source and expired claim cannot pass',async t=>{
  const {run,sqlite,engine}=fixture(t);
  const key=await claim(run);
  for (const fields of [{criteria:[]},{session_id},{criteria:[{id:'proof-1',status:'failed',finding:'Missing test',evidence:[]}]}]) {
    assert.equal((await run({op:'report',...key,report:{...successful(),...fields}},'worker')).status,400);
  }
  assert.equal((await run({op:'report',...key,report:successful()},'worker',99_999_999)).status,409);
  engine.event={operation_id:crypto.randomUUID()};engine.spec_version=3;
  sqlite.prepare('UPDATE proposals SET engine=?,version=2').run(JSON.stringify(engine));
  assert.equal((await run({op:'report',...key,report:successful()},'worker')).status,409);
  assert.equal((await run({op:'list'})).body.reviews[0].state,'superseded');
});

test('opt-in admits the existing exact candidate without changing Task identity or retrying it',async t=>{
  const {run,sqlite}=fixture(t);
  const policy={op:'policy',task_id,mode:'independent',expires_at:60_000,model:'gpt-6.2-sol',thinking:'low'};
  assert.equal((await run(policy,'worker')).status,403);
  assert.equal((await run(policy)).status,200);
  const first=await run({op:'claim',receipt:crypto.randomUUID()},'worker');
  assert.equal(first.status,200);
  assert.equal(first.body.claim.task_id,task_id);
  assert.equal(first.body.claim.revision,revision);
  assert.equal(first.body.claim.policy.model,policy.model);
  assert.equal(JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine).attempts.length,1);
  assert.equal((await run({op:'policy',task_id,mode:'manual'})).status,200);
  assert.equal((await run({op:'report',id:first.body.claim.id,receipt:crypto.randomUUID(),report:successful()},'worker')).status,404);
});

test('bounded repairs reuse the same Task and prior conversation, with distinct audit authority',async t=>{
  const {run,sqlite,task,engine}=fixture(t);
  task.prerequisites={task_ids:[],capabilities:[]};
  engine.executor='codex';
  Object.assign(engine.attempts.at(-1),{branch:'codex/original',finished_at:'2026-12-10T00:00:01Z'});
  engine.event={operation_id:crypto.randomUUID()};
  sqlite.prepare('UPDATE proposals SET record=?,engine=?,version=2').run(JSON.stringify(task),JSON.stringify(engine));
  const transport=(body,access='owner')=>run(body,access,1000,{taskValidate:()=>true});
  assert.equal((await transport({op:'policy',task_id,mode:'independent',max_repairs:1,expires_at:60_000})).status,200);
  const receipt=crypto.randomUUID();
  const {claim}= (await transport({op:'claim',receipt},'worker')).body;
  const report={...successful(),outcome:'repair-required',criteria:[{id:'proof-1',status:'failed',
    finding:'Missing edge case',repair:'Add tested behavior for a zero input.',evidence:[]}]};
  assert.equal((await transport({op:'report',id:claim.id,receipt,report},'worker')).status,200);
  assert.equal((await transport({op:'claim',receipt:crypto.randomUUID()},'worker')).status,200);
  const after=JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine);
  assert.equal(after.state,'queued');
  assert.equal(after.resume_attempt_id,attempt_id);
  assert.equal(after.followup_revision,revision);
  assert.equal(after.event.actor,'verifier');
  assert.equal(after.event.review_id,claim.id);
  assert.equal(after.attempts.length,1);
  await transport({op:'claim',receipt:crypto.randomUUID()},'worker');
  assert.equal(JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine).verifier_repairs.length,1);
});

test('retains actual native reviewer root-tree evidence without reopening execution',async t=>{
  const {run}=fixture(t);
  const key=await claim(run);
  const report=successful();
  report.criteria[0].evidence.push({type:'source',path:'.',detail:'Git head and tree match the exact Task candidate.'});
  const saved=await run({op:'report',...key,report},'worker');
  assert.equal(saved.status,200);
  assert.equal(saved.body.review.criteria[0].evidence.at(-1).path,'.');
  assert.equal((await run({op:'report',...key,report},'worker')).status,200);
});


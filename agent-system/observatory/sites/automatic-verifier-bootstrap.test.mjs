import assert from 'node:assert/strict';
import test from 'node:test';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {claimDeliveryLease} from './automatic-delivery-leases.mjs';
import {prepareAutomaticVerifierPolicy} from './automatic-verifier-bootstrap.mjs';
import {verifierOperation} from './verifier.mjs';

const now=Date.parse('2026-12-14T02:45:00Z');
function fixture(t) {
  const {sqlite,DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());applyMigrations(sqlite);
  const owner='owner',namespace='live',repository='Kgray44/treasurehuntSoT';
  const taskId='task_'+crypto.randomUUID();
  const attemptId='attempt_'+crypto.randomUUID(), revision='a'.repeat(40), base='b'.repeat(40);
  const task={id:taskId,repository,title:'Exact eligible candidate',objective:'Exercise independent queue',
    owner_acceptance:'not_reviewed',acceptance:{criteria:[{id:'a',description:'Signed-off evidence'}]}};
  const engine={state:'verifying',spec_version:1,event:{operation_id:crypto.randomUUID()},
    attempts:[{id:attemptId,state:'verifying',executor:'codex',revision:base,candidate_revision:revision,
      branch:'codex/aads-task-'+taskId.slice(5),session_id:crypto.randomUUID(),spec_version:1,
      finished_at:new Date(now-100).toISOString()}]};
  sqlite.prepare(`INSERT INTO proposals(owner_id,namespace,task_id,version,created_at,record,engine)
    VALUES (?,?,?,?,?,?,?)`).run(owner,namespace,taskId,1,new Date(now-100).toISOString(),JSON.stringify(task),JSON.stringify(engine));
  const scope={db,owner,namespace,repository,taskId,now};
  const access={automatic_delivery_enabled:true,automatic_delivery_tasks:null,automatic_verifier_bootstrap_enabled:true,publish_enabled:true,
    automatic_delivery_since:new Date(now-1000).toISOString(),automatic_pool_lane_ruleset_id:42};
  const prepare=(extra={})=>prepareAutomaticVerifierPolicy({...scope,deliveryWorker:true,access,...extra});
  const makeLease=()=>claimDeliveryLease({...scope,enabled:true,capacity:10});
  const verify=(body,role,readScope)=>verifierOperation({...scope,body,access:role,reviewDeliveryAccess:readScope,automaticPoolTask:readScope?.automatic_delivery_verifier_grant?.task_id});
  return {sqlite,owner,repository,taskId,prepare,makeLease,verify,access};
}

test('a trusted automatically leased task enters independent custody review without a per-task owner action',async t=>{
  const f=fixture(t);
  assert.equal(await f.prepare(),null,'no lease, no policy');
  await f.makeLease();
  const r=await f.prepare();
  assert.ok(r);
  assert.equal(r.sequence,'pr_first');
  assert.equal((await f.prepare()).policy_id,r.policy_id,'poll retry does not replace policy');
  assert.equal(r.reviewAccess.automatic_delivery_verifier_grant.initial_publication_paths,undefined,'custody does not confer publication scope');
  const worker_id=crypto.randomUUID();
  const q=await f.verify({op:'claim_task',task_id:f.taskId,receipt:crypto.randomUUID(),worker_id,
    supports_custody:true,supports_staged_reviews:true},'worker',r.reviewAccess);
  assert.equal(q.body.claim.task_id,f.taskId);
  assert.equal(q.body.claim.purpose,'custody');
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM integration_runs').get().n,0);
});

test('owner completion-first choice is pinned without weakening independent full review or CI',async t=>{
  const f=fixture(t);
  await f.makeLease();
  f.sqlite.prepare('INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES (?,?,?,?)')
    .run(f.owner,f.repository,1,'{"pre_pr_completion_check":true}');
  const r=await f.prepare();
  assert.equal(r.sequence,'completion_first');
  const q=await f.verify({op:'claim_task',task_id:f.taskId,receipt:crypto.randomUUID(),worker_id:crypto.randomUUID(),
    supports_completion_review:true,supports_staged_reviews:true},'worker',r.reviewAccess);
  assert.equal(q.body.claim.purpose,'completion');
});

test('pool activation cannot overwrite explicit owner policy or revive manual/expired/foreign scope',async t=>{
  const f=fixture(t);await f.makeLease();
  assert.equal(await f.prepare({deliveryWorker:false}),null);
  assert.equal(await f.prepare({repository:'Kgray44/Aetherwake'}),null);
  assert.equal(await f.prepare({access:{...f.access,automatic_verifier_bootstrap_enabled:false}}),null);
  const policy=(mode,expiry=now+30_000)=>f.verify({op:'policy',task_id:f.taskId,mode,expires_at:expiry,
    model:'gpt-6.2-sol',thinking:'high',max_repairs:1},'owner');
  assert.equal((await policy('independent')).status,200);
  assert.equal(await f.prepare(),null,'explicit pre-existing unsequenced policy is not replaced');
  assert.equal(JSON.parse(f.sqlite.prepare('SELECT configuration FROM verifier_policies').get().configuration).thinking,'high');
  assert.equal(await f.prepare({now:now+31_000}),null,'explicit expired policy is preserved');
  assert.equal((await policy('manual')).status,200);
  assert.equal(await f.prepare(),null);
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM verifier_policies').get().n,0);
});

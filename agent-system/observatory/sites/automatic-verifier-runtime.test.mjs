import assert from 'node:assert/strict';
import test from 'node:test';
import {createCommandCore} from './command-core.mjs';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {claimDeliveryLease} from './automatic-delivery-leases.mjs';

for(const completion of [false,true])test('independent native pool claims and records exact '+(completion?'completion':'custody')+' evidence',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:');t.after(()=>sqlite.close());applyMigrations(sqlite);
  const owner='fixture-owner',namespace='live',repository='Kgray44/treasurehuntSoT',origin='https://voyage.fixture.test';
  const app={id:'voyagewright',name:'VoyageWright',repository,origin,binding:'VOYAGE'};
  const now=Date.now();
  sqlite.prepare('INSERT INTO application_partition VALUES (1,?,?,?)').run(app.id,repository,'engineering');
  sqlite.prepare('INSERT INTO integration_delivery_settings VALUES(?,?,1,?)').run(owner,repository,JSON.stringify({pre_pr_completion_check:completion}));
  const base='b'.repeat(40), revision='a'.repeat(40), tree='c'.repeat(40);
  function candidate(i){
    const task_id='task_'+crypto.randomUUID(),attempt_id='attempt_'+crypto.randomUUID(), implementation=crypto.randomUUID();
    const branch='codex/aads-task-'+task_id.slice(5);
    const record={id:task_id,title:'Synthetic independent approval lane',objective:'Verify scoped candidate evidence',repository,
      owner_acceptance:'not_reviewed',acceptance:{criteria:[{id:'proof',description:'Exact behavior verified'}]}};
    const engine={state:'verifying',event:{operation_id:crypto.randomUUID()},attempts:[{id:attempt_id,state:'verifying',
      executor:'codex',branch,session_id:implementation,spec_version:1,revision:base,candidate_revision:revision,
      finished_at:new Date(now+i).toISOString()}]};
    sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
      .run(owner,namespace,task_id,new Date(now+i).toISOString(),JSON.stringify(record),1,JSON.stringify(engine));
    return {task_id,attempt_id,implementation};
  }
  const other=candidate(0), exact=candidate(1);
  const active=await claimDeliveryLease({db,owner,namespace,repository,taskId:exact.task_id,now,enabled:true,capacity:10});
  assert.ok(active);
  const binding={DB:db,OBSERVATORY_TASK_ENGINE_OWNER_ID:owner,OBSERVATORY_TASK_WORKER_KEY:'1'.repeat(64),
    OBSERVATORY_VERIFIER_WORKER_KEY:'2'.repeat(64),OBSERVATORY_DELIVERY_WORKER_KEY:'3'.repeat(64),
    OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID:owner,GITHUB_INTEGRATION_PUBLISH_TOKEN:'github_pat_'+'4'.repeat(40),
    OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID:owner,OBSERVATORY_AUTOMATIC_DELIVERY_SINCE:new Date(now-1000).toISOString(),
    OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE:JSON.stringify([exact.task_id]),OBSERVATORY_AUTOMATIC_DELIVERY_LEASE_MODE:'qualify',
    OBSERVATORY_AUTOMATIC_VERIFIER_BOOTSTRAP_ENABLED:'true',OBSERVATORY_AUTOMATIC_POOL_LANE_RULESET_ID:'29246995'};
  let githubCalls=0;
  const worker=createCommandCore({applications:[app],assets:{},trustedIdentity:()=>owner,trustedWorkerIngress:()=>true,
    validate:()=>true,validateEvent:()=>true,sourceRevision:base,fetcher:async()=>{githubCalls++;throw Error('Not authorized to access GitHub');}});
  async function call(request,{key='2',path='/worker/mcp',application_id=app.id,verifier_key}={}){
    const result=await worker.fetch(new Request(origin+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key.repeat(64)},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'verifier_v1',arguments:{application_id,request,...(verifier_key?{verifier_key}:{})}}})}),{VOYAGE:binding});
    const wire=await result.json();
    return wire.result?.structuredContent??{status:result.status};
  }
  const worker_id=crypto.randomUUID(),receipt=crypto.randomUUID();
  const cap={supports_custody:true,supports_completion_review:true,supports_staged_reviews:true};
  const ask={op:'claim_pool',receipt,worker_id,...cap};
  assert.equal((await call(ask,{key:'1'})).status,403);
  assert.equal((await call(ask,{key:'3'})).status,403);
  assert.equal((await call(ask,{path:'/mcp'})).status,403);
  assert.equal((await call(ask,{path:'/mcp',verifier_key:'2'.repeat(64)})).status,403);
  assert.equal((await call({...ask,op:'claim'},{path:'/mcp',verifier_key:'2'.repeat(64)})).status,403);
  assert.equal((await call(ask,{application_id:'aetherwake'})).status,403);
  assert.equal((await call({...ask,task_id:other.task_id})).status,400);
  binding.OBSERVATORY_AUTOMATIC_VERIFIER_BOOTSTRAP_ENABLED='false';
  assert.equal((await call(ask)).status,403);
  binding.OBSERVATORY_AUTOMATIC_VERIFIER_BOOTSTRAP_ENABLED='true';
  assert.equal((await call({...ask,op:'claim',receipt:crypto.randomUUID()})).claim,null);
  binding.OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE=JSON.stringify([other.task_id]);
  assert.equal((await call(ask)).claim,null,'A live lease cannot bypass an exact operator scope');
  binding.OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE=JSON.stringify([exact.task_id]);
  const {claim}=await call(ask);
  assert.equal(claim.task_id,exact.task_id);
  assert.equal(claim.revision,revision);
  assert.equal(claim.purpose,completion?'completion':'custody');
  assert.equal(claim.policy.policy_origin,'automatic_delivery_pool');
  assert.equal((await call(ask)).claim.id,claim.id);
  assert.equal((await call({...ask,worker_id:crypto.randomUUID()})).claim,null);
  assert.equal((await call({...ask,op:'claim'})).claim,null,'legacy polling cannot replay automatic pool receipts');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM verifier_policies').get().n,1);
  const pause={op:'storage_wait',id:claim.id,receipt,worker_id,operation_id:crypto.randomUUID(),
    lease_until:claim.lease_until,storage_profile:'d'.repeat(64),required_bytes:28361383536};
  assert.equal((await call({...pause,worker_id:crypto.randomUUID()})).status,403);
  assert.equal((await call(pause)).waiting,true);
  sqlite.prepare('UPDATE automatic_delivery_leases SET expires_at=? WHERE task_id=?').run(now-1,exact.task_id);
  assert.equal((await call({...pause,op:'storage_resume',operation_id:crypto.randomUUID()})).status,409);
  assert.equal((await call({...pause,op:'storage_resume'})).claim.id,claim.id,'the same parked review reacquires an expired pool lease');
  const events={op:'events',id:claim.id,receipt,worker_id,events:[{id:crypto.randomUUID(),kind:'candidate_validated',tree}]};
  assert.equal((await call(events)).accepted,true);
  const report=completion?{tree,base,revision,session_id:crypto.randomUUID(),outcome:'passed',criteria:[
    {id:'proof',status:'passed',finding:'Exact fixture checks passed',evidence:[{type:'test',path:'tests/fixture.test.mjs',detail:'Passed'}]},
  ]}:{kind:'custody_sealed',tree,base,revision};
  const result={op:'report',id:claim.id,receipt,worker_id,report};
  assert.equal((await call({...result,worker_id:crypto.randomUUID()})).status,403);
  const saved=await call(result);
  assert.equal(saved.status,200);
  assert.equal(saved.review.outcome,completion?'passed':'custody-sealed');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM integration_runs').get().n,0);
  sqlite.prepare('INSERT INTO automatic_verifier_holds(owner_id,namespace,repository,task_id,marker_id,created_at) VALUES(?,?,?,?,?,?)')
    .run(owner,namespace,repository,exact.task_id,crypto.randomUUID(),now);
  assert.equal((await call(result)).status,409);
  assert.equal(githubCalls,0);
});
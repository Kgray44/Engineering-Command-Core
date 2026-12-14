import assert from 'node:assert/strict';
import test from 'node:test';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {qualifyDeliveryLeases} from './automatic-delivery-qualification.mjs';
import {readDeliveryLease} from './automatic-delivery-leases.mjs';
import {integrationOperation} from './integration-runs.mjs';
import {verifierOperation} from './verifier.mjs';

test('synthetic handoff binds one automatic lease to independent full Verifier, exact PR, CI and landed tree',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:');t.after(()=>sqlite.close());applyMigrations(sqlite);
  const owner='fixture-owner',namespace='live',repository='Kgray44/treasurehuntSoT';
  const task='task_'+crypto.randomUUID(),attempt='attempt_'+crypto.randomUUID(),implementation=crypto.randomUUID();
  const candidate='a'.repeat(40),base='b'.repeat(40),tree='c'.repeat(40),landed='d'.repeat(40);
  let now=Date.now(),state='checking',opened=0,merged=0;
  const taskRecord={id:task,repository,title:'Synthetic lease candidate',objective:'Verify an exact synthetic candidate',
    acceptance:{criteria:[{id:'test-1',description:'Exact files and tests match'}]},owner_acceptance:'not_reviewed'};
  const engine={state:'verifying',spec_version:1,event:{operation_id:crypto.randomUUID()},attempts:[{
    id:attempt,state:'verifying',executor:'codex',revision:base,candidate_revision:candidate,branch:'codex/fixture',
    session_id:implementation,spec_version:1,finished_at:new Date(now).toISOString(),
  }]};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
    .run(owner,namespace,task,new Date(now).toISOString(),JSON.stringify(taskRecord),1,JSON.stringify(engine));
  const access={automatic_delivery_enabled:true,automatic_delivery_lease_qualification:true,
    automatic_delivery_since:new Date(now-60_000).toISOString(),
    automatic_delivery_tasks:[task],publish_enabled:true,merge_enabled:true,ci_enabled:true};
  const scope={db,owner,namespace,repository};
  const qualification=await qualifyDeliveryLeases({...scope,access,body:{op:'delivery_lease_tick',operation_id:crypto.randomUUID()},
    worker:true,deliveryWorker:true,now});
  assert.equal(qualification.body.active,1);
  const currentLease=()=>readDeliveryLease({...scope,now,taskId:task,enabled:true,capacity:10});
  const lease=await currentLease();
  assert.equal(lease.revision,candidate);
  const verify=(body,role)=>verifierOperation({...scope,body,access:role,now});
  // Only the synthetic harness bridges a scoped lease to the existing
  // authority lane. No live, GitHub, or agent worker route does this.
  async function delivery(github,overrides={}) {
    const l=await currentLease(), body={op:'delivery_tick',operation_id:crypto.randomUUID()};
    if(!l)return {status:403,body:{error:'Exact lease not current'}};
    return integrationOperation({...scope,body,worker:true,deliveryWorker:true,now,github,
      access:{...access,automatic_delivery_tasks:[l.task_id],automatic_delivery_verifier_grant:l},...overrides});
  }
  const github={
    publicationSource:async source=>{assert.equal(source.head_sha,candidate);assert.equal(source.tree_sha,tree);
      return {available:true,tree_sha:tree,branch_exists:true};},
    openCandidatePull:async()=>{opened++;return {status:'opened',pr_number:42};},
    inspect:async()=>({state,base_sha:base,tree_sha:tree,strict_base:true,queue_required:false,
      checks:[{context:'required-native',app:15368}],...(state==='merged'?{merged_sha:landed}:{})}),
    requestMerge:async(number,head,method,queue,mergeBase,guard)=>{
      assert.deepEqual([number,head,method,queue,mergeBase],[42,candidate,'squash',false,base]);
      assert.equal(await guard(),true);merged++;state='merged';return {status:'merged'};
    },
    inspectLanded:async(head,expectedTree,checks)=>{
      assert.deepEqual([head,expectedTree,checks],[landed,tree,[{context:'required-native',app:15368}]]);
      return {state:'passed',runs:[15368001]};
    },
  };
  assert.equal((await delivery(github)).body.step,null);
  assert.equal(opened,0);
  const enrollment=await verify({op:'enroll',task_id:lease.task_id,attempt_id:lease.attempt_id,revision:lease.revision},'owner');
  assert.equal(enrollment.status,200);
  const receipt=crypto.randomUUID(),worker_id=crypto.randomUUID();
  assert.equal((await verify({op:'claim_task',task_id:'task_'+crypto.randomUUID(),receipt:crypto.randomUUID(),worker_id},'worker')).body.claim,null);
  const {body:{claim}}=await verify({op:'claim_task',task_id:task,receipt,worker_id},'worker');
  assert.equal(claim.task_id,task);
  assert.equal(claim.revision,candidate);
  const report={tree,session_id:implementation,base,revision:candidate,outcome:'passed',criteria:[{
    id:'test-1',status:'passed',finding:'Fixture test exit 0',evidence:[{type:'test',path:'tests/fixture.test.mjs',detail:'Passed fixture test'}],
  }]};
  assert.notEqual((await verify({op:'report',id:claim.id,receipt,report},'worker')).status,200);
  assert.equal((await delivery(github)).body.step,null);
  report.session_id=crypto.randomUUID();
  assert.equal((await verify({op:'report',id:claim.id,receipt,report},'worker')).status,200);
  const start=await delivery(github);
  assert.equal(start.body.step,'start');
  now+=30_001;
  const publish=await delivery(github);
  assert.equal(publish.body.step,'publish');
  assert.equal(opened,1);
  assert.equal(merged,0);
  assert.equal(publish.body.run.pr_number,42);
  now+=30_001;
  assert.equal((await delivery(github)).body.step,'refresh');
  assert.equal(merged,0,'pending CI does not permit merge');
  state='merge_ready';
  now+=30_001;
  assert.equal((await delivery(github)).body.step,'refresh');
  now+=30_001;
  assert.equal((await delivery(github)).body.step,'merge');
  assert.equal(merged,1);
  now+=30_001;
  const verified=await delivery(github);
  assert.equal(verified.body.step,'verify_landed');
  assert.equal(verified.body.run.landed_ci.state,'passed');
  now+=30_001;
  assert.equal((await delivery(github)).body.step,null);
  assert.equal(opened,1);
  assert.equal(merged,1);
  sqlite.prepare('UPDATE proposals SET version=2 WHERE task_id=?').run(task);
  assert.equal((await delivery(github)).status,403);
});
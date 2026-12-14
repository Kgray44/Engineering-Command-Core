import assert from 'node:assert/strict';
import test from 'node:test';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {claimDeliveryLease} from './automatic-delivery-leases.mjs';
import {prepareAutomaticVerifierPolicy} from './automatic-verifier-bootstrap.mjs';
import {automaticDeliveryInventory} from './automatic-delivery-inventory.mjs';
import {integrationOperation} from './integration-runs.mjs';
import {dispatchAutomaticDeliveryPool} from './automatic-delivery-dispatch.mjs';
import {resolveAutomaticDeliveryScope} from './automatic-delivery-scope.mjs';

test('publication allowlist is derived only from separate exact custody and native receipt; revocation blocks a send recheck',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());applyMigrations(sqlite);
  const owner='owner',namespace='live',repository='Kgray44/treasurehuntSoT';
  const taskId='task_'+crypto.randomUUID(), attempt='attempt_'+crypto.randomUUID(), implementation=crypto.randomUUID();
  const revision='a'.repeat(40),base='b'.repeat(40),tree='c'.repeat(40);
  const branch='codex/aads-task-'+taskId.slice(5), now=Date.parse('2026-12-14T02:56:00Z');
  const scope={db,owner,namespace,repository,taskId,now};
  const access={automatic_delivery_enabled:true,automatic_delivery_tasks:null,automatic_verifier_bootstrap_enabled:true,
    automatic_delivery_lease_qualification:true,automatic_delivery_pool_publication_enabled:true,
    automatic_delivery_since:new Date(now-1000).toISOString(),publish_enabled:true,transfer_enabled:true,merge_enabled:true,
    automatic_delivery_lease_source_roots:['src/app/'],automatic_pool_lane_ruleset_id:29};
  const canonical={id:taskId,repository,owner_acceptance:'not_reviewed'};
  const engine={state:'verifying',event:{operation_id:crypto.randomUUID()},attempts:[{id:attempt,state:'verifying',
    revision:base,candidate_revision:revision,executor:'codex',branch,session_id:implementation,
    finished_at:new Date(now-100).toISOString(),spec_version:1}]};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,version,created_at,record,engine) VALUES(?,?,?,?,?,?,?)')
    .run(owner,namespace,taskId,1,new Date(now-200).toISOString(),JSON.stringify(canonical),JSON.stringify(engine));
  await claimDeliveryLease({...scope,enabled:true,capacity:10});
  const prepared=await prepareAutomaticVerifierPolicy({...scope,access,deliveryWorker:true});
  const select=(extra={})=>resolveAutomaticDeliveryScope({...scope,access,deliveryWorker:true,clock:()=>now,...extra});
  assert.equal(await select(),null,'policy and lease do not confer publication');
  const snapshot={purpose:'custody',base_revision:base,revision,spec_version:1,branch,implementation_session:implementation};
  const report={outcome:'custody-sealed',tree};
  sqlite.prepare(`INSERT INTO verifier_reviews(owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,policy_id,
    state,snapshot,report,report_digest,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'passed',?,?,?,?)`)
    .run(owner,namespace,repository,crypto.randomUUID(),taskId,1,attempt,revision,prepared.policy_id,
      JSON.stringify(snapshot),JSON.stringify(report),'d'.repeat(64),now);
  const body={op:'delivery_lease_inventory',task_id:taskId,operation_id:crypto.randomUUID(),task_version:1,spec_version:1,
    attempt_id:attempt,revision,base_revision:base,tree,
    raw_inventory:[':000000 100644 '+'0'.repeat(40)+' '+'1'.repeat(40)+' A','src/app/feature.ts',''].join('\0')};
  assert.equal((await automaticDeliveryInventory({...scope,body,access,worker:true,deliveryWorker:true})).status,201);
  assert.equal(await select({access:{...access,automatic_delivery_pool_publication_enabled:false}}),null);
  assert.equal(await select({deliveryWorker:false}),null);
  const granted=await select();
  assert.deepEqual(granted.access.automatic_delivery_tasks,[taskId]);
  assert.deepEqual(granted.access.automatic_delivery_verifier_grant.initial_publication_paths,['src/app/feature.ts']);
  assert.deepEqual(granted.access.automatic_delivery_verifier_grant.verifier_continuation_paths,['src/app/feature.ts']);
  assert.equal(granted.access.automatic_delivery_verifier_grant.existing_pr,undefined);
  assert.equal(await granted.recheck(),true);
  const dispatch=(extra={})=>dispatchAutomaticDeliveryPool({...scope,access,worker:true,deliveryWorker:true,clock:()=>now,
    body:{op:'delivery_tick',operation_id:crypto.randomUUID(),supports_automatic_delivery_pool:true,...extra}},
    async constrained=>{
      assert.deepEqual(constrained.body.task_ids,[taskId]);
      assert.equal(await constrained.access.automatic_delivery_pool_guard(),true);
      return {status:200,body:{step:'fixture'}};
    });
  assert.equal((await dispatch()).body.step,'fixture');
  access.automatic_delivery_tasks=[];
  assert.equal(await granted.recheck(),false,'An old authority cannot survive scope withdrawal');
  assert.equal((await dispatch()).body.step,null);
  access.automatic_delivery_tasks=[taskId];
  assert.equal((await dispatch({supports_automatic_delivery_pool:false})).status,403);
  assert.equal((await dispatch({task_ids:['task_'+crypto.randomUUID()]})).body.step,null);
  assert.equal((await dispatch({op:'integration_begin',id:crypto.randomUUID()})).status,404);
  const productionEntry=(at)=>integrationOperation({...scope,now:at,clock:()=>at,access,worker:true,deliveryWorker:true,
    github:{},body:{op:'delivery_tick',operation_id:crypto.randomUUID(),supports_automatic_delivery_pool:true}});
  const enrollment=await productionEntry(now);
  assert.equal(enrollment.body.step,'start');
  assert.equal(enrollment.body.run.head_sha,revision);
  assert.equal(enrollment.body.run.task.tree_sha,tree);
  assert.equal(enrollment.body.run.policy.automatic_lease_pool,true);
  assert.equal(enrollment.body.run.pr_number,null);
  assert.equal((await productionEntry(now+15_000)).body.step,null,'repeated tick does not open another integration');
  await assert.doesNotReject(async()=>{
    sqlite.prepare(`INSERT INTO automatic_verifier_holds(owner_id,namespace,repository,task_id,marker_id,created_at)
      VALUES(?,?,?,?,?,?)`).run(owner,namespace,repository,taskId,crypto.randomUUID(),now);
  });
  assert.equal(await granted.recheck(),false);
  assert.equal(await select(),null);
  assert.equal((await dispatch()).body.step,null);
  assert.equal((await productionEntry(now+31_000)).body.step,null,'revocation cannot reach the provider');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM integration_runs').get().n,1);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { integrationOperation } from './integration-runs.mjs';

const all = { auto_ci:true, auto_pr:true, auto_merge:true };
const off = { ...all, auto_merge:false };
function setup() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('./drizzle/0023_delivery_policy.sql',import.meta.url),'utf8'));
  const db={prepare:sql=>({bind:(...args)=>({first:async()=>sqlite.prepare(sql).get(...args)})})};
  return (body, extra={})=>integrationOperation({db,owner:'owner',namespace:'live',
    repository:'Kgray44/Aetherwake',access:{},body,...extra});
}
test('all three owner preferences default on and unavailable GitHub authority is not implied',async()=>{
  const r=await setup()({op:'delivery_policy'});
  assert.equal(r.status,200);
  assert.deepEqual(r.body.settings,all);
  assert.deepEqual(r.body.capabilities,{ci:false,pr:false,merge:false});
  assert.equal(r.body.version,0);
});
test('whole-policy updates are optimistic and isolated by owner and repository',async()=>{
  const run=setup();
  const update=await run({op:'save_delivery_policy',expected_version:0,settings:off});
  assert.equal(update.status,200);
  assert.equal(update.body.version,1);
  assert.deepEqual((await run({op:'delivery_policy'})).body.settings,off);
  assert.equal((await run({op:'save_delivery_policy',expected_version:0,settings:all})).status,409);
  assert.deepEqual((await run({op:'delivery_policy'},{owner:'other'})).body.settings,all);
  assert.deepEqual((await run({op:'delivery_policy'},{repository:'Kgray44/treasurehuntSoT'})).body.settings,all);
});
test('the worker cannot change policy and only explicit booleans are accepted',async()=>{
  const run=setup();
  assert.equal((await run({op:'save_delivery_policy',expected_version:0,settings:off},{worker:true})).status,403);
  assert.equal((await run({op:'save_delivery_policy',expected_version:0,settings:{...off,auto_ci:'false'}})).status,400);
  assert.equal((await run({op:'save_delivery_policy',expected_version:0,settings:{...off,extra:true}})).status,400);
  assert.equal((await run({op:'save_delivery_policy',expected_version:0,settings:off},{namespace:'verification:scope'})).status,403);
});


import { nextDeliveryAction } from './delivery-policy.mjs';
test('automatic delivery selects only the next currently authorized step',()=>{
  const run={id:'run',version:8,head_sha:'a'.repeat(40),state:'awaiting_pr',policy:{approval:'explicit_owner_confirmation'}};
  const caps={ci:true,pr:true,merge:true};
  const review={revision:run.head_sha,tree:'d'.repeat(40)};
  const plan=(item,settings=all,proof=review)=>nextDeliveryAction({run:item,settings,capabilities:caps,review:proof});
  assert.equal(plan(run),null,'automation cannot take over manually created runs');
  const auto={...run,policy:{approval:'verified_delivery_defaults'}};
  assert.equal(plan(auto,all,null),null);
  assert.equal(plan(auto,{...all,auto_pr:false}),null);
  assert.equal(plan(auto).op,'publish');
  assert.equal(plan({...auto,publication:{status:'unknown'}}).op,'publish','publish reconciles the exact existing ref, it does not resubmit unknown results');
  const candidate={...auto,pr_number:4,state:'checking'};
  assert.equal(plan(candidate).op,'refresh');
  assert.equal(plan({...candidate,state:'blocked',evidence:{reason:'missing_checks'}}).op,'refresh');
  assert.equal(plan(candidate,{...all,auto_ci:false}),null);
  const ready={...candidate,state:'merge_ready',evidence:{base_sha:'b'.repeat(40),tree_sha:review.tree}};
  assert.equal(plan(ready,off),null);
  assert.equal(plan(ready).op,'merge');
  assert.equal(plan(ready,all,{...review,tree:'e'.repeat(40)}),null);
  assert.equal(plan({...ready,merge_attempt:{status:'unknown'}}).op,'refresh');
  assert.equal(plan({...ready,stopped:true}),null);
});

test('delivery poll versions the same candidate through publication and protected merge, and respects a changed switch',async t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  for(const file of ['0000_proposals','0003_proposal_publication','0004_cached_proposal_revision','0007_proposal_controls',
    '0011_task_engine','0015_integration_runs','0022_verifier','0023_delivery_policy']) {
    sqlite.exec(readFileSync(new URL('./drizzle/'+file+'.sql',import.meta.url),'utf8'));
  }
  const db={prepare:sql=>({bind:(...args)=>({first:async()=>sqlite.prepare(sql).get(...args),
    all:async()=>({results:sqlite.prepare(sql).all(...args)})})})};
  const repo='Kgray44/Aetherwake', candidate='a'.repeat(40), base='b'.repeat(40), tree='c'.repeat(40);
  const task='task_'+crypto.randomUUID(), attempt='attempt_'+crypto.randomUUID(), implementation=crypto.randomUUID();
  let now=Date.parse('2026-12-10T14:01:00.000Z'), opened=0, merges=0;
  let state='checking';
  const access={automatic_delivery_enabled:true,automatic_delivery_since:'2026-12-10T14:00:00.000Z',
    publish_enabled:true, merge_enabled:true, ci_enabled:true};
  const taskRecord={id:task,repository:repo,owner_acceptance:'accepted'};
  const engine={state:'completed',event:{operation_id:crypto.randomUUID()},accepted_at:new Date(now).toISOString(),attempts:[{
    id:attempt,state:'succeeded',revision:base,candidate_revision:candidate,branch:'codex/candidate',session_id:implementation,
  }]};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
    .run('owner','live',task,new Date(now).toISOString(),JSON.stringify(taskRecord),5,JSON.stringify(engine));
  const addReview=(version,revision=candidate)=>sqlite.prepare(`INSERT INTO verifier_reviews
      (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,report,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'passed',?,?,?)`)
    .run('owner','live',repo,crypto.randomUUID(),task,version,attempt,revision,JSON.stringify({
      base_revision:base,spec_version:1,revision,implementation_session:implementation,
    }),JSON.stringify({tree,outcome:'passed',session_id:crypto.randomUUID()}),now);
  const github={
    publicationSource:async source=>{assert.equal(source.tree_sha,tree);return {available:true,tree_sha:tree};},
    openCandidatePull:async()=>{opened++;return {status:'opened',pr_number:7};},
    inspect:async()=>({state,base_sha:base,strict_base:true,queue_required:false,tree_sha:tree}),
    requestMerge:async(number,head,method,queue,b)=>{
      assert.deepEqual([number,head,method,queue,b],[7,candidate,'squash',false,base]);merges++;state='merged';return {status:'merged'};
    },
  };
  const run=(body,extra={})=>integrationOperation({db,owner:'owner',namespace:'live',repository:repo,access,body,github,now,...extra});
  const tick=(extra={})=>run({op:'delivery_tick',operation_id:crypto.randomUUID(),...extra},{worker:true});
  assert.equal((await run({op:'delivery_tick',operation_id:crypto.randomUUID()})).status,403);
  addReview(3); // review is too old for this Task version
  assert.equal((await tick()).body.step,null);
  addReview(4);
  assert.equal((await tick({task_ids:['task_'+crypto.randomUUID()]})).body.step,null);
  const registered=await tick();
  assert.equal(registered.body.step,'start');
  now+=30_001;
  const published=await tick();
  assert.equal(published.body.step,'publish');
  assert.equal(opened,1);
  assert.equal(published.body.run.id,registered.body.run.id);
  assert.equal((await run({op:'save_delivery_policy',expected_version:0,settings:off})).status,200);
  now+=30_001;
  state='merge_ready';
  assert.equal((await tick()).body.step,'refresh');
  now+=30_001;
  assert.equal((await tick()).body.step,null);
  assert.equal(merges,0);
  assert.equal((await run({op:'save_delivery_policy',expected_version:1,settings:all})).status,200);
  const landed=await tick();
  assert.equal(landed.body.step,'merge');
  assert.equal(landed.body.run.state,'merged');
  assert.equal(merges,1);
  assert.equal((await tick()).body.step,null);
});

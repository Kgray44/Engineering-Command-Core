import assert from 'node:assert/strict';
import test from 'node:test';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {claimDeliveryLease} from './automatic-delivery-leases.mjs';
import {automaticVerifierOperation} from './automatic-verifier-runtime.mjs';
import {pooledContinuationPaths} from './automatic-verifier-continuation.mjs';
import {initialPublicationReceipt} from './initial-publication-scope.mjs';
import {sha256} from './task-telemetry.mjs';

test('published automatic full rejection reuses only the frozen original native inventory, twice within budget',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:');t.after(()=>sqlite.close());applyMigrations(sqlite);
  const owner='fixture-owner',namespace='live',repository='Kgray44/treasurehuntSoT',taskId='task_'+crypto.randomUUID();
  const scope={db,owner,namespace,repository},base='a'.repeat(40),head='b'.repeat(40),tree='c'.repeat(40);
  const attempt='attempt_'+crypto.randomUUID(), session=crypto.randomUUID(), lane=29246995, branch='codex/aads-task-'+taskId.slice(5);
  const integrationId=crypto.randomUUID(), prBranch='aads/repair-pr/'+integrationId, roots=['src/'];
  let now=Date.now();
  const task={id:taskId,repository,title:'Pooled synthetic product candidate',objective:'Perform full independent verification',
    owner_acceptance:'not_reviewed',prerequisites:{task_ids:[],capabilities:[]},acceptance:{criteria:[{id:'one',description:'Complete behavior'}]}};
  const engine={state:'verifying',executor:'codex',event:{operation_id:crypto.randomUUID()},spec_version:1,attempts:[{
    id:attempt,state:'verifying',executor:'codex',revision:base,candidate_revision:head,branch,session_id:session,
    spec_version:1,finished_at:new Date(now).toISOString(),
  }]};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
    .run(owner,namespace,taskId,new Date(now).toISOString(),JSON.stringify(task),1,JSON.stringify(engine));
  const worker_id=crypto.randomUUID(), caps={worker_id,supports_custody:true,supports_completion_review:true,supports_staged_reviews:true};
  const configuration={enabled:true,laneRuleset:lane,publicationEnabled:true,roots};
  const reviewDeliveryAccess={automatic_delivery_enabled:true,automatic_delivery_tasks:[taskId],publish_enabled:true,automatic_delivery_since:new Date(now-1000).toISOString()};
  const operate=(body,config=configuration)=>automaticVerifierOperation({...scope,body,worker:true,now,configuration:config,
    reviewDeliveryAccess,taskValidate:()=>true});
  const acquire=()=>claimDeliveryLease({...scope,taskId,now,enabled:true,capacity:10});
  const poll=()=>operate({op:'claim_pool',receipt:crypto.randomUUID(),...caps});
  await acquire();
  const custodyReceipt=crypto.randomUUID();
  const {body:{claim:custody}}=await operate({op:'claim_pool',receipt:custodyReceipt,...caps});
  assert.equal(custody.purpose,'custody');
  assert.equal((await operate({op:'events',id:custody.id,receipt:custodyReceipt,worker_id,
    events:[{id:crypto.randomUUID(),kind:'candidate_validated',tree}]})).status,200);
  assert.equal((await operate({op:'report',id:custody.id,receipt:custodyReceipt,worker_id,
    report:{kind:'custody_sealed',tree,base,revision:head}})).body.review.outcome,'custody-sealed');
  const policyId=sqlite.prepare('SELECT id FROM verifier_policies').get().id;
  const original={id:taskId,attempt_id:attempt,branch,head_sha:head,parent_sha:base,tree_sha:tree,delivery_task_version:1,
    authorization:'scoped_independent_verifier'};
  const paths=['src/owned.mjs'];
  const rootDigest=await sha256(JSON.stringify(roots));
  const proof={repository,task_id:taskId,task_version:1,attempt_id:attempt,spec_version:1,revision:head,base_revision:base,
    tree,paths,source_policy_digest:rootDigest};
  const digest=await sha256(JSON.stringify(proof));
  sqlite.prepare(`INSERT INTO automatic_delivery_inventory(owner_id,namespace,repository,task_id,task_version,attempt_id,
    spec_version,revision,base_revision,tree,operation_id,digest,observed_at,receipt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(owner,namespace,repository,taskId,1,attempt,1,head,base,tree,crypto.randomUUID(),digest,now,JSON.stringify({...proof,digest,observed_at:now}));
  const frozen=await initialPublicationReceipt({repository,task:original,tree,paths,allowed:paths});
  const run={id:integrationId,repository,target:'main',task:original,state:'checking',pr_number:42,head_sha:head,
    published_branch:prBranch,same_pull_lane:{ruleset_id:lane},
    evidence:{base_sha:base,tree_sha:tree,observed_head:head},
    policy:{automatic_lease_pool:true,approval:'verified_delivery_defaults',verifier_policy_id:policyId,sequence:'pr_first'},
    publication:{status:'opened',branch:prBranch,tree_sha:tree},initial_scope_receipt:frozen};
  const event={operation_id:crypto.randomUUID(),kind:'publication_response',actor:'github',head_sha:head,
    base_sha:base,pr_number:42,publication:run.publication};
  sqlite.prepare(`INSERT INTO integration_runs(owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,
    updated_at,record,event) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(owner,namespace,integrationId,taskId,attempt,head,42,'checking',1,new Date(now).toISOString(),JSON.stringify(run),JSON.stringify(event));
  const resolve=(extra={})=>pooledContinuationPaths({...scope,taskId,grant:{repository,task_id:taskId,spec_version:1,
    expires_at:now+60_000,lane_ruleset_id:lane},policyId,sequence:'pr_first',roots,enabled:true,now,...extra});
  assert.deepEqual(await resolve(),paths);
  assert.equal(await resolve({roots:['src/other/']}),null);
  assert.equal(await resolve({roots:['src/','docs/']}),null,'changed source policy does not inherit old authority');
  assert.equal(await resolve({policyId:crypto.randomUUID()}),null);
  assert.equal(await resolve({enabled:false}),null);

  const switchRun=(record,version)=>sqlite.prepare('UPDATE integration_runs SET record=?,event=?,version=? WHERE id=?')
    .run(JSON.stringify(record),JSON.stringify({operation_id:crypto.randomUUID(),kind:'fixture'}),version,integrationId);
  switchRun({...run,adopted_existing_pr:{number:42}},2);
  assert.equal(await resolve(),null,'existing-PR adoption does not gain a pooled continuation');
  switchRun(run,3);
  assert.equal(await resolve({grant:{repository,task_id:taskId,spec_version:1,expires_at:now+1000,lane_ruleset_id:1}}),null);

  const current=()=>JSON.parse(sqlite.prepare('SELECT engine FROM proposals WHERE task_id=?').get(taskId).engine);
  async function reject(candidate,priorBase){
    now++;
    const receipt=crypto.randomUUID();
    const full=await operate({op:'claim_pool',receipt,...caps});
    assert.equal(full.body.claim.purpose,'full',JSON.stringify(full));
    assert.equal(full.body.claim.published_binding.pr_number,42);
    assert.equal(full.body.claim.published_binding.head_sha,head);
    assert.equal(full.body.claim.continuation_scope,'authorized');
    assert.equal(full.body.claim.revision,candidate);
    const report={op:'report',id:full.body.claim.id,receipt,worker_id,report:{tree,base:priorBase,revision:candidate,
      session_id:crypto.randomUUID(),outcome:'repair-required',criteria:[{
        id:'one',status:'failed',finding:'Behavior absent',repair:'Finish the assigned same-PR source change.',evidence:[],
      }]}};
    assert.equal((await operate(report)).body.review.outcome,'repair-required');
    return full.body.claim.id;
  }
  const first=await reject(head,base);
  assert.equal(current().state,'verifying','failure itself does not directly create a task attempt');
  await operate({op:'claim_pool',receipt:crypto.randomUUID(),...caps},{...configuration,roots:['docs/']});
  assert.equal(current().state,'verifying','a revoked path policy blocks the route');
  await poll();
  assert.equal(current().state,'queued');
  assert.equal(current().verifier_repairs[0].review_id,first);
  await poll();
  assert.equal(current().verifier_repairs.length,1);
  async function continuation(next){
    const e=current(),previous=e.attempts.at(-1), prior=previous.candidate_revision;
    e.state='verifying';previous.state='checkpointed';
    e.attempts.push({...previous,id:'attempt_'+crypto.randomUUID(),state:'verifying',revision:prior,candidate_revision:next,
      finished_at:new Date(now).toISOString()});
    e.event={operation_id:crypto.randomUUID()};
    sqlite.prepare('UPDATE proposals SET engine=?,version=version+2 WHERE task_id=?').run(JSON.stringify(e),taskId);
    assert.ok(await acquire());
    return reject(next,prior);
  }
  const second=await continuation('d'.repeat(40));
  await poll();
  assert.equal(current().state,'queued');
  assert.equal(current().verifier_repairs[1].review_id,second);
  await continuation('e'.repeat(40));
  await poll();
  assert.equal(current().state,'verifying');
  assert.equal(current().verifier_repairs.length,2);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM integration_runs').get().n,1);
  const hold=crypto.randomUUID();
  sqlite.prepare('INSERT INTO automatic_verifier_holds(owner_id,namespace,repository,task_id,marker_id,created_at) VALUES(?,?,?,?,?,?)')
    .run(owner,namespace,repository,taskId,hold,now);
  assert.equal(await resolve(),null,'explicit owner hold remains authoritative');
});
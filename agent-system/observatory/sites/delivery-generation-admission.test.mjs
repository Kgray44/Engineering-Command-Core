import {reserveLatestGenerationMerge,sendLatestGenerationMerge,reconcileGenerationLanding} from './delivery-generation-merge.mjs';
import {readLandedCIReceipts} from './landed-ci-receipts.mjs';
import {collectLandedObservation} from './landed-observation.mjs';
import {discoverGenerationWork,generationDiscoveryScope} from './delivery-generation-discovery.mjs';
import {integrationOperation} from './integration-runs.mjs';
import {freezeGenerationProof,transferGenerationAdvance} from '../../../scripts/agent/ecc-generation-delivery.mjs';
import {githubExactRefPublisher} from '../../../scripts/agent/github-exact-ref.mjs';
import {verifierOperation} from './verifier.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {assessGenerationForMerge,bootstrapObservedGeneration,reserveCurrentGeneration} from './delivery-generation-store.mjs';
import {taskOperation} from './task-engine.mjs';

for(const repeat of [false,true])test('current native CI generation: '+(repeat?'bounded further Verifier rejection':'latest observed native retry'),async t=>{
  const {sqlite,DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());
  applyMigrations(sqlite);
  const now=1000, owner='owner', namespace='live',repository=repeat?'Kgray44/treasurehuntSoT':'Kgray44/Aetherwake', uuid=()=>crypto.randomUUID(), sha=c=>c.repeat(40);
  const task_id='task_'+uuid(), attempt_id='attempt_'+uuid(), initial_attempt='attempt_'+uuid(), integration_id=uuid(), policy_id=uuid();
  const head=sha('d'), parent=sha('b'), main=sha('a'), tree=sha('e'), attempt_session=uuid(), verifier_session=uuid(), review_id=uuid();
  const report_digest='a'.repeat(64), event_id=uuid();
  const grant={task_id,repository,lane_ruleset_id:71,expires_at:2000,spec_version:2,verifier_continuation_paths:['src/item.mjs']};
  const task={id:task_id,repository,title:'Runtime test',objective:'Complete the protected Task',revision:main,
    acceptance:{criteria:[{id:'coverage',description:'Required coverage'}]},owner_acceptance:'not_reviewed',
    prerequisites:{task_ids:[],capabilities:[]}};
  const branch='codex/aads-task-'+task_id.slice(5);
  const engine={state:'verifying',executor:'codex',spec_version:2,attempts:[
    {id:initial_attempt,state:'checkpointed',revision:main,candidate_revision:parent,session_id:attempt_session,branch,spec_version:2},
    {id:attempt_id,state:'verifying',revision:parent,candidate_revision:head,session_id:attempt_session,branch,spec_version:2,
      executor:'codex',finished_at:'2026-12-11T00:00:01Z'}],
    ci_source_repair:{integration_id,pr_number:32,revision:parent,base_sha:main,paths:['src/item.mjs'],
      jobs:[{run_id:100,workflow_id:50,run_attempt:1,job_id:300}]},
    event:{operation_id:uuid()}};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,engine,version) VALUES(?,?,?,?,?,?,?)')
    .run(owner,namespace,task_id,'2026-12-11T00:00:01Z',JSON.stringify(task),JSON.stringify(engine),8);
  const repair_id=attempt_id.slice(8);
  const observed={status:'observed',operation_id:event_id,repair_id,proof_branch:'aads/integration/'+repair_id,prior:parent,candidate:head,tree,base:main,attempt_id,task_version:8,
    review_id,pr_number:32,branch:'aads/repair-pr/'+integration_id,lane_ruleset_id:71,task_id};
  const run={id:integration_id,version:11,repository,task:{id:task_id,attempt_id:initial_attempt},target:'main',head_sha:head,
    pr_number:32,state:'blocked',evidence:{reason:'ci_failure',base_sha:main,observed_head:head},published_branch:observed.branch,same_pull_lane:{ruleset_id:71},
    policy:{approval:'verified_delivery_defaults',sequence:'pr_first',verifier_policy_id:policy_id},same_pull_advance:observed,
    reviewed_source:{id:task_id,head_sha:head,tree_sha:tree,attempt_id,task_version:8,review_id}};
  sqlite.prepare('INSERT INTO integration_runs(owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(owner,namespace,integration_id,task_id,initial_attempt,head,32,'blocked',11,'2026-12-11T00:00:01Z',JSON.stringify(run),JSON.stringify({operation_id:uuid()}));
  sqlite.prepare('INSERT INTO verifier_policies(owner_id,namespace,repository,task_id,id,configuration,expires_at) VALUES(?,?,?,?,?,?,?)')
    .run(owner,namespace,repository,task_id,policy_id,JSON.stringify({delivery_sequence:'pr_first',max_repairs:3}),2000);
  const binding={integration_id,pr_number:32,head_sha:parent,base_sha:main,lane_ruleset_id:71};
  sqlite.prepare(`INSERT INTO verifier_reviews(owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,policy_id,state,snapshot,report,report_digest,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,'passed',?,?,?,?)`).run(owner,namespace,repository,review_id,task_id,8,attempt_id,head,policy_id,
      JSON.stringify({purpose:'full',base_revision:parent,revision:head,implementation_session:attempt_session,spec_version:2,published_binding:binding}),
      JSON.stringify({outcome:'passed',tree,session_id:verifier_session}),report_digest,now);
  const observation=(input,head_sha=input.candidate,tree_sha=input.tree)=>({repository,pr_number:input.pr_number,branch:input.branch,
    head_sha,tree_sha,base_sha:input.base,proof_branch:input.proof_branch,proof_head:input.candidate,proof_tree:input.tree});
  const seedRequest=(override={})=>bootstrapObservedGeneration({db,owner,namespace,run,grant,now,
    github:{samePullSource:async input=>observation(input)},active:async()=>true,...override});
  assert.equal(await seedRequest({run:{...run,state:'merged'}}),null);
  assert.equal(await seedRequest({github:{samePullSource:async input=>observation(input,parent)}}),null);
  assert.equal(await seedRequest({github:{samePullSource:async input=>({...observation(input),proof_head:parent})}}),null);
  assert.equal(await seedRequest({github:{samePullSource:async input=>observation(input,head,sha('9'))}}),null);
  assert.equal(await seedRequest({active:async()=>false}),null);
  const discoveryAccess={generations_enabled:true,automatic_delivery_enabled:true,publish_enabled:true,transfer_enabled:true,
    automatic_delivery_tasks:[task_id],automatic_delivery_since:new Date(0).toISOString(),automatic_delivery_verifier_grant:grant};
  const discover=(github,overrides={})=>discoverGenerationWork({db,owner,namespace,repository,access:discoveryAccess,now,
    active:async()=>true,taskValidate:()=>true,operation_id:uuid(),github,...overrides});
  assert.equal(await discover({samePullSource:async input=>observation(input)},{access:{...discoveryAccess,automatic_delivery_tasks:[]}}),null);
  const dispatch=(github,overrides={})=>integrationOperation({db,owner,namespace,repository,access:discoveryAccess,
    body:{op:'delivery_tick',operation_id:uuid(),task_ids:[task_id],supports_delivery_generations:true},
    worker:true,deliveryWorker:true,taskValidate:()=>true,now,github,...overrides});
  const bootstrapReader={samePullSource:async input=>observation(input)};
  assert.equal((await dispatch(bootstrapReader,{access:{...discoveryAccess,generations_enabled:false}})).body.step,null);
  const seeded=await Promise.all([dispatch(bootstrapReader),dispatch(bootstrapReader)]);
  assert.equal(seeded.filter(r=>r.body.step==='bootstrap_generation_history').length,1);
  const seed=JSON.parse(sqlite.prepare('SELECT record FROM delivery_generation_events').get().record);
  assert.equal(seed.event_id,event_id);
  assert.equal(seed.report_digest,report_digest);
  const job={run_id:101,workflow_id:50,attempt:2,job_id:301,head_sha:head,conclusion:'failure',required_check:true,failed_steps:[{number:1}]};
  const evidence={reason:'ci_failure',policy_observed:true,check_source:'github_authenticated_check_runs',pr_number:32,observed_head:head,base_sha:main,
    jobs:[job],workflows:[{...job,same_repository:true,status:'completed'}]};
  const read=()=>JSON.parse(sqlite.prepare('SELECT engine FROM proposals WHERE task_id=?').get(task_id).engine);
  const ledger=()=>sqlite.prepare('SELECT record FROM delivery_generation_events ORDER BY ordinal').all().map(row=>JSON.parse(row.record));
  const req=overrides=>taskOperation({db,owner,namespace,repository,access:'delivery_ci',projectAware:true,validate:()=>true,now,
    body:{op:'command',operation_id:uuid(),task_id,expected_version:8,action:{type:'continue_candidate',attempt_id,revision:head}},
    deliveryRepair:{integration_id,integration_version:11,pr_number:32,base_sha:main,paths:['src/item.mjs'],
      jobs:[{run_id:101,workflow_id:50,run_attempt:2,job_id:301}],generation:{generation_id:uuid(),prior_event_id:event_id,evidence,grant},
      recheck:async()=>true,...overrides}});
  assert.equal((await req({generation:{generation_id:uuid(),prior_event_id:uuid(),evidence,grant}})).status,409);
  assert.equal((await req({generation:{generation_id:uuid(),prior_event_id:event_id,evidence:{...evidence,observed_head:parent},grant}})).status,409);
  assert.equal((await req({recheck:async()=>false})).status,409);
  assert.equal((await req({recheck:async()=>{
    sqlite.prepare('UPDATE verifier_reviews SET cancelled_at=1000 WHERE id=?').run(review_id);
    return true;
  }})).status,409,'a review invalidated immediately before the Task CAS cannot commit');
  sqlite.prepare('UPDATE verifier_reviews SET cancelled_at=NULL WHERE id=?').run(review_id);
  assert.equal((await req({recheck:async()=>{
    sqlite.prepare('UPDATE verifier_policies SET expires_at=1000 WHERE id=?').run(policy_id);
    return true;
  }})).status,409,'a policy revoked immediately before the Task CAS cannot commit');
  sqlite.prepare('UPDATE verifier_policies SET expires_at=2000 WHERE id=?').run(policy_id);
  assert.equal(ledger().length,1);
  assert.equal(read().state,'verifying');
  const native={preview:async()=>evidence,
    repairSource:async()=>({head_sha:head,base_sha:main,pr_number:32,paths:['src/item.mjs'],
      jobs:[{run_id:101,workflow_id:50,run_attempt:2,job_id:301}]})};
  assert.equal(await discover({...native,preview:async()=>({...evidence,observed_head:parent})}),null);
  const results=await Promise.all([dispatch(native),dispatch(native)]);
  assert.equal(results.filter(entry=>entry.body.step==='generation_task_queued').length,1);
  assert.equal(await discover(native),null,'queued implementation is not yet proof work');
  assert.equal(read().state,'queued');
  assert.equal(read().resume_attempt_id,attempt_id);
  assert.equal((await dispatch(native,{worker:false,deliveryWorker:false,body:{
    op:'refresh',id:integration_id,expected_version:11,operation_id:uuid()}})).status,409);

  assert.deepEqual(read().ci_source_repair,engine.ci_source_repair,'old receipt is immutable');
  assert.equal(read().delivery_generation_id,ledger()[1].generation_id);
  assert.equal(ledger()[1].spent,2);
  assert.deepEqual(ledger()[0],seed);
  assert.equal((await req()).status,409);
  assert.equal(ledger().length,2);
  // Actual native Task and Verifier leases, no simulated execution result
  // until the authenticated worker reports the exact candidate.
  const opened=ledger()[1], successor=sha('f'), successor_tree=sha('1'), intermediate=sha('5');
  const immediate=repeat?intermediate:head;
  const taskWorker=(body,at=now+1)=>taskOperation({db,owner,namespace,repository,access:'worker',projectAware:true,validate:()=>true,
    now:at,body:{operation_id:uuid(),...body}});
  assert.equal((await taskWorker({op:'claim',conversation_continuation:true})).body.claim,null);
  const taskClaim=(await taskWorker({op:'claim',conversation_continuation:true,supports_delivery_generations:true})).body.claim;
  assert.equal(taskClaim.delivery_generation_id,opened.generation_id);
  assert.equal(taskClaim.attempt.revision,head);
  assert.equal(taskClaim.attempt.resume_session_id,attempt_session);
  const finish=(claim,revision,at)=>taskWorker({op:'report',task_id,attempt_id:claim.attempt.id,lease:claim.lease,
    report:{type:'finished',result:'candidate',revision,session_id:attempt_session,branch}},at);
  assert.equal((await finish(taskClaim,repeat?intermediate:successor,now+2)).status,200);
  let successor_id=taskClaim.attempt.id;
  const delivery={automatic_delivery_enabled:true,automatic_delivery_tasks:[task_id],publish_enabled:true,automatic_delivery_verifier_grant:grant};
  const verifier=(body,at=now+3)=>verifierOperation({db,owner,namespace,repository,access:'worker',now:at,
    reviewDeliveryAccess:delivery,taskValidate:()=>true,body});
  assert.equal((await verifier({op:'claim',receipt:uuid(),worker_id:uuid()})).body.claim,null);
  if(repeat){
    sqlite.exec('SAVEPOINT cancelled_gen');
    const pending=sqlite.prepare("SELECT id FROM verifier_reviews WHERE state='queued' ORDER BY rowid DESC LIMIT 1").get().id;
    const cancelled=await verifierOperation({db,owner,namespace,repository,access:'owner',now:now+3,
      reviewDeliveryAccess:delivery,body:{op:'cancel',id:pending}});
    assert.equal(cancelled.status,200);
    assert.equal((await verifier({op:'claim',receipt:uuid(),worker_id:uuid(),supports_delivery_generations:true})).body.claim,null);
    assert.equal(await discover(native),null);
    sqlite.exec('ROLLBACK TO cancelled_gen; RELEASE cancelled_gen');
  }
  const acquire=async()=>{
    const receipt=uuid(), worker_id=uuid();
    const {claim}= (await verifier({op:'claim',receipt,worker_id,supports_delivery_generations:true,supports_staged_reviews:true})).body;
    return {receipt,worker_id,claim};
  };
  assert.equal((await verifier({op:'claim',receipt:uuid(),worker_id:uuid(),supports_delivery_generations:true})).body.claim,null);
  assert.equal((await verifier({op:'claim',receipt:uuid(),worker_id:uuid(),supports_staged_reviews:true})).body.claim,null);
  const attest=(key,tree)=>verifier({op:'events',id:key.claim.id,receipt:key.receipt,worker_id:key.worker_id,
    events:[{id:uuid(),kind:'candidate_validated',tree}]},now+4);
  const submit=(key,report)=>verifier({op:'report',id:key.claim.id,receipt:key.receipt,worker_id:key.worker_id,report},now+5);
  const reject=(base,revision,parentTree)=>({base,revision,outcome:'repair-required',tree:parentTree,session_id:uuid(),
    criteria:[{id:'coverage',status:'failed',finding:'Missing implementation',repair:'Finish the scoped behavior',evidence:[]}]});
  let key=await acquire();
  if(repeat){
    const rejectedTree=sha('2'), first=key.claim.id;
    assert.equal((await attest(key,rejectedTree)).status,200);
    assert.equal((await submit(key,reject(head,intermediate,rejectedTree))).status,200);
    grant.verifier_continuation_paths=['src/no-intersection.mjs'];
    await acquire();
    assert.equal(read().state,'verifying');
    assert.equal(ledger().length,2);
    grant.verifier_continuation_paths=['src/item.mjs'];
    await Promise.all([acquire(),acquire()]);
    assert.equal(read().state,'queued');
    assert.equal(ledger().length,3);
    assert.equal(ledger().at(-1).rejected_review_id,first);
    assert.equal(ledger().at(-1).spent,3);
    assert.equal(await discover(native),null,'a rejected revision cannot produce a proof or advance job');
    assert.equal((await finish(taskClaim,successor,now+6)).status,409,'lost old Task lease cannot report a successor');
    const next=(await taskWorker({op:'claim',conversation_continuation:true,supports_delivery_generations:true},now+7)).body.claim;
    assert.equal(next.attempt.revision,intermediate);
    assert.equal(next.attempt.resume_session_id,attempt_session);
    assert.equal((await finish(next,intermediate,now+8)).status,409,'same retained SHA is not progress');
    assert.equal(read().state,'running');
    assert.equal((await finish(next,successor,now+8)).status,200);
    successor_id=next.attempt.id;
    key=await acquire();
    const rejected=reject(intermediate,successor,successor_tree);
    sqlite.exec('SAVEPOINT budgetcheck');
    assert.equal((await attest(key,successor_tree)).status,200);
    assert.equal((await submit(key,rejected)).status,200);
    await acquire();
    assert.equal(read().state,'verifying','no budget means a further rejected report cannot enqueue');
    assert.equal(ledger().at(-1).spent,3);
    sqlite.exec('ROLLBACK TO budgetcheck; RELEASE budgetcheck');
  }
  const active=ledger().at(-1), {claim,receipt,worker_id}=key;
  const version=sqlite.prepare('SELECT version FROM proposals WHERE task_id=?').get(task_id).version;
  assert.equal(claim.delivery_generation_id,active.generation_id);
  assert.equal(claim.attempt_id,successor_id);
  assert.equal(claim.purpose,'full');
  assert.equal(claim.published_binding.head_sha,head);
  assert.equal(claim.ci_source_repair.jobs[0].run_id,101,'a previous native failure must not be substituted');
  const result={base:immediate,revision:successor,outcome:'passed',tree:successor_tree,session_id:uuid(),
    criteria:[{id:'coverage',status:'passed',finding:'Coverage satisfied',
      evidence:[{type:'source',path:'src/item.mjs',detail:'Exact source reviewed'}]}]};
  assert.notEqual((await verifier({op:'report',id:claim.id,receipt,worker_id:uuid(),report:result},now+4)).status,200);
  assert.equal((await verifier({op:'report',id:claim.id,receipt,worker_id,report:result},now+4)).status,409);
  assert.equal((await verifier({op:'events',id:claim.id,receipt,worker_id,
    events:[{id:uuid(),kind:'candidate_validated',tree:successor_tree}]},now+4)).status,200);
  assert.equal((await verifier({op:'report',id:claim.id,receipt,worker_id,report:result},now+5)).status,200);
  assert.deepEqual((await dispatch(native)).body.generation_transfer,{id:integration_id,generation_id:active.generation_id,phase:'proof'});
  const successor_review_id=claim.id;
  const successor_digest=sqlite.prepare('SELECT report_digest FROM verifier_reviews WHERE id=?').get(claim.id).report_digest;
  const policy={id:policy_id,max_repairs:3,expires_at:2000};
  const review={purpose:'full',outcome:'passed',policy_id,repository,integration_id,task_id,pr_number:32,base:main,
    review_generation_id:active.generation_id,prior:head,head:successor,tree:successor_tree,
    attempt_id:successor_id,task_version:version,review_id:successor_review_id,report_digest:successor_digest,
    implementation_session:attempt_session,verifier_session:result.session_id};
  const github={samePullSource:async input=>({repository,pr_number:input.pr_number,branch:input.branch,
    head_sha:input.prior,base_sha:input.base,proof_branch:input.proof_branch,proof_head:input.candidate,proof_tree:input.tree}),
    repairDiffAllowed:async (prior,candidate,paths,chain)=>{
      assert.deepEqual(chain,repeat?[intermediate,successor]:undefined);
      return prior===head&&candidate===successor&&paths.join(',')==='src/item.mjs';
    }};
  const reserve=(overrides={})=>reserveCurrentGeneration({db,owner,namespace,run,history:[seed,active],policy,grant,now,review,
    expected_generation:active.generation_id,event_id:uuid(),github,active:async()=>true,...overrides});
  assert.equal(await reserve({github:{...github,repairDiffAllowed:async()=>false}}),null);
  assert.equal(await reserve({active:async()=>false}),null);
  assert.equal(await reserve({review:{...review,report_digest:'8'.repeat(64)}}),null);
  sqlite.prepare('UPDATE verifier_reviews SET cancelled_at=1000 WHERE id=?').run(successor_review_id);
  assert.equal(await reserve(),null);
  sqlite.prepare('UPDATE verifier_reviews SET cancelled_at=NULL WHERE id=?').run(successor_review_id);
  let providerHead=head,writes=0,graphqlRequests=0,providerProofVisible=false,uploads=0;
  const opts={...delivery,generations_enabled:true,transfer_enabled:true,automatic_delivery_since:new Date(0).toISOString()};
  const compare={
    samePullSource:async input=>input.candidate===head||providerProofVisible?
      observation(input,providerHead,providerHead===head?tree:successor_tree):null,
    publicationSource:async()=>providerProofVisible?{available:true,branch_exists:true,tree_sha:successor_tree}:{transfer_required:true},
    transferAnchor:async input=>input===main,
    repairDiffAllowed:github.repairDiffAllowed,
  };
  const request=(body,overrides={})=>integrationOperation({db,owner,namespace,repository,access:opts,worker:true,deliveryWorker:true,
    body:{operation_id:uuid(),task_ids:[task_id],...body},github:compare,now,...overrides});
  const scope={id:integration_id,generation_id:active.generation_id,worker_id:uuid(),supports_delivery_generations:true};
  const baseClaim={op:'generation_advance_claim',...scope};
  assert.equal((await request(baseClaim,{worker:false})).status,403);
  assert.equal((await request(baseClaim,{deliveryWorker:false})).status,403);
  assert.equal((await request({...baseClaim,supports_delivery_generations:false})).status,400);
  assert.equal((await request(baseClaim,{access:{...opts,automatic_delivery_tasks:[]}})).status,403);
  assert.equal((await request(baseClaim)).status,409,'no advance before the generation proof is frozen');
  let uploadLease;
  const proofRPC=async(op,values)=>{
    if(op==='generation_proof_begin') {
      uploadLease=values;
      assert.equal((await request({op,...values,tree})).status,409);
      assert.equal((await request({op,...values,shallow_base:tree})).status,409);
      assert.equal((await request({op,...values,worker_id:uuid()})).status,409);
      assert.equal((await request({op,...values},{github:{...compare,samePullSource:async input=>observation(input,parent,tree)}})).status,409);
    }
    if(op==='generation_proof_readback')throw Error('The proof upload worker exited before readback');
    const result=await request({op,...values});
    if(result.status>=400)throw Error('Protected proof unavailable');
    return result.body;
  };
  const freeze=()=>freezeGenerationProof({rpc:proofRPC,reference:scope,worker_id:scope.worker_id,repository,
    token:'ghs_'+'x'.repeat(30),storageReady:async()=>true,root:'D:/fixture',gitBin:'D:/fixture/git.exe',
    application:'aetherwake',transfer:async({job,authorize})=>{
      assert.equal(job.kind,'repair_proof');
      assert.equal(job.proof.attempt_id,successor_id);
      assert.deepEqual(job.proof.chain,repeat?[intermediate,successor]:undefined);
      assert.equal(job.task.parent_sha,immediate);
      assert.equal(job.task.head_sha,successor);
      assert.deepEqual(job.repair_paths,['src/item.mjs']);
      assert.equal(await authorize(successor_tree,main),true);
      uploads++;
      providerProofVisible=true;
      throw Error('Lost proof upload response');
    }});
  const frozen=await Promise.all([freeze(),freeze()]);
  assert.deepEqual(frozen.map(x=>x.status).sort(),['awaiting_proof','unavailable']);
  assert.equal(uploads,1);
  assert.equal((await request({op:'generation_proof_begin',...uploadLease})).status,409);
  assert.equal((await request(baseClaim)).status,409,'visible proof alone does not replace independent readback');
  const discovery={op:'generation_pending_readback',worker_id:uuid(),supports_delivery_generations:true};
  assert.equal((await request(discovery,{github:{...compare,samePullSource:async input=>({...observation(input,head,tree),proof_head:head})}})).body.observed,false);
  assert.equal((await request(discovery)).body.state,'proof_verified','a restarted worker reconciles without a send lease');
  assert.equal((await request(discovery)).body.state,'idle');
  assert.deepEqual((await dispatch(native)).body.generation_transfer,{id:integration_id,generation_id:active.generation_id,phase:'advance'});
  assert.equal(uploads,1);
  assert.throws(()=>sqlite.prepare('UPDATE delivery_generation_proofs SET candidate=?').run(head),/immutable/u);
  assert.throws(()=>sqlite.prepare('DELETE FROM delivery_generation_proofs').run(),/immutable/u);
  assert.equal((await request(baseClaim,{github:{...compare,samePullSource:async input=>observation(input,parent,tree)}})).status,409);
  assert.equal((await request(baseClaim,{github:{...compare,samePullSource:async input=>({...observation(input,head,tree),proof_head:parent})}})).status,409);
  assert.equal((await request(baseClaim,{github:{...compare,samePullSource:async input=>({...observation(input,head,tree),base_sha:parent})}})).status,409);
  assert.equal(ledger().length,repeat?3:2);
  const token='ghs_'+'x'.repeat(30);
  const publisher=args=>githubExactRefPublisher({...args,read:async(url,init)=>{
    graphqlRequests++;
    assert.equal(url,'https://api.github.com/graphql');
    assert.equal(init.headers.authorization,'Bearer '+token);
    const {query,variables}=JSON.parse(init.body);
    if(query.startsWith('query'))return {ok:true,json:async()=>({data:{repository:{nameWithOwner:repository,id:'R_repo'}}})};
    const expected={name:'refs/heads/'+run.published_branch,beforeOid:head,afterOid:successor,force:false};
    assert.deepEqual(variables.input.refUpdates,[expected]);
    assert.equal(providerHead,head);
    writes++;
    providerHead=successor;
    throw Error('response lost after exact mutation');
  }});
  let lease, failReadback=true;
  const rpc=async (op,values)=>{
    if(op==='generation_advance_readback'&&failReadback)throw Error('Lost provider response and first readback');
    if(op==='generation_advance_begin') {
      lease=values;
      assert.equal((await request({op,...values,tree:tree})).status,409);
      assert.equal((await request({op,...values,worker_id:uuid()})).status,409);
      assert.equal((await request({op,...values},{github:{...compare,samePullSource:async input=>observation(input,parent,tree)}})).status,409);
    }
    const result=await request({op,...values});
    if(result.status>=400)throw Error('Protected operation denied');
    return result.body;
  };
  const work=()=>transferGenerationAdvance({rpc,reference:scope,worker_id:scope.worker_id,repository,token,publisher,
    storageReady:async()=>true});
  const transfers=await Promise.all([work(),work()]);
  assert.deepEqual(transfers.map(x=>x.status).sort(),['awaiting_readback','unavailable']);
  assert.equal(writes,1);
  assert.equal(graphqlRequests,2);
  assert.equal((await work()).status,'unavailable');
  assert.equal((await request({op:'generation_advance_begin',...lease})).status,409);
  assert.equal(ledger().at(-1).kind,'advance_reserved');
  assert.equal(ledger().at(-1).generation_id,active.generation_id);
  assert.equal(ledger().at(-1).review_id,successor_review_id);
  failReadback=false;
  assert.equal((await request({op:'generation_advance_readback',...lease,generation_id:seed.generation_id})).status,409);
  assert.equal((await request({op:'generation_advance_readback',...lease,reservation_id:seed.event_id})).status,409);
  assert.equal((await request({op:'generation_advance_readback',...lease},{github:{...compare,samePullSource:async input=>observation(input,head,tree)}})).body.observed,false);
  assert.equal((await request({op:'generation_advance_readback',...lease},{github:{...compare,samePullSource:async input=>observation(input,successor,tree)}})).body.observed,false);
  assert.equal((await request({op:'generation_advance_readback',...lease},{github:{...compare,samePullSource:async input=>({...observation(input),proof_head:head})}})).body.observed,false);
  assert.equal(ledger().length,repeat?4:3);
  const readback=()=>request({op:'generation_pending_readback',worker_id:uuid(),supports_delivery_generations:true});
  const pair=await Promise.all([readback(),readback()]);
  assert.equal(pair.filter(x=>x.body.observed===true).length,1);
  const observedNew=JSON.parse(sqlite.prepare('SELECT record FROM integration_runs WHERE id=?').get(run.id).record);
  assert.equal(observedNew.head_sha,successor);
  assert.equal(observedNew.pr_number,run.pr_number);
  assert.equal(observedNew.state,'checking','readback is not native green CI and cannot imply merge');
  assert.deepEqual(observedNew.same_pull_advance,observed,'prior immutable proof survives');
  assert.equal(ledger().length,repeat?5:4);
  assert.deepEqual(ledger()[0],seed);
  assert.equal((await request({op:'generation_advance_readback',...lease})).status,409);
  assert.equal((await readback()).body.state,'idle');
  assert.equal(writes,1,'late or ambiguous response must never replay the provider write');
  // A fresh native failure must use the observed new projection, never the
  // first generation's identical PR with a stale head.
  sqlite.exec('SAVEPOINT laterci');
  const tick=(github,extra={},scope={})=>request({op:'delivery_tick',supports_delivery_generations:true,...scope},
    {github,taskValidate:()=>true,access:{...opts,merge_enabled:true},...extra});
  const laterJob={...job,head_sha:successor,run_id:501,job_id:601};
  const later={preview:async()=>({...evidence,observed_head:successor,jobs:[laterJob],workflows:[{...laterJob,same_repository:true,status:'completed'}]}),
    repairSource:async()=>({head_sha:successor,base_sha:main,pr_number:32,paths:['src/item.mjs'],
      jobs:[{run_id:501,workflow_id:laterJob.workflow_id,run_attempt:laterJob.attempt,job_id:601}]})};
  assert.equal((await tick(later,{access:{...opts,generations_enabled:false}})).body.step,null);
  assert.equal((await tick(later,{}, {supports_delivery_generations:false})).body.step,null);
  assert.equal((await tick(later,{}, {task_ids:[task_id,'task_'+uuid()]})).body.step,null);
  assert.equal((await tick({...later,preview:async()=>evidence})).body.step,null);
  assert.equal((await tick(later)).body.step,repeat?'repair_budget_exhausted':'generation_native_failure_observed');
  const latest=(await tick(later)).body;
  if(repeat) {
    assert.equal(latest.step,'repair_budget_exhausted','further native failure cannot exceed shared budget');
    const parked=JSON.parse(sqlite.prepare('SELECT record FROM integration_runs WHERE id=?').get(integration_id).record);
    assert.equal(parked.delivery_generation_disposition.disposition,'no_further_automatic_write');
    assert.equal(parked.delivery_generation_disposition.head,successor);
    assert.equal(parked.delivery_generation_disposition.spent,3);
    assert.equal((await tick({preview:()=>assert.fail('A parked generation cannot re-enter eligibility')})).body.step,'repair_budget_exhausted');
  }
  else {
    assert.equal(latest.step,'generation_task_queued');
    assert.equal(ledger().at(-1).number,3);
    assert.equal(ledger().at(-1).previous_head,successor);
    assert.equal(ledger().at(-1).spent,3);
    assert.equal(ledger().at(-1).native_jobs[0].run_id,501);
    assert.equal(read().resume_attempt_id,successor_id);
    assert.deepEqual(ledger()[0],seed);
  }
  sqlite.exec('ROLLBACK TO laterci; RELEASE laterci');
  const green={state:'merge_ready',policy_observed:true,strict_base:true,check_source:'github_authenticated_check_runs',
    pr_number:32,observed_head:successor,tree_sha:successor_tree,base_sha:main,checks:[{context:'verification',state:'passed'}],
    workflows:[{same_repository:true,head_sha:successor,status:'completed',conclusion:'success'}]};
  const inspect=evidence=>assessGenerationForMerge({db,owner,namespace,run:observedNew,grant,now,
    github:{preview:async next=>{
      assert.equal(next.reviewed_source.parent_sha,immediate);
      assert.equal(next.reviewed_source.tree_sha,successor_tree);
      assert.equal(next.expected_base,main);
      return evidence;
    }}});
  for(const invalid of [{...green,observed_head:head},{...green,tree_sha:tree},{...green,base_sha:head},
    {...green,check_source:'github_public_check_runs'},{...green,checks:[{context:'verification',state:'failed'}]},
    {...green,workflows:[{...green.workflows[0],head_sha:head}]}])assert.equal(await inspect(invalid),null);
  assert.deepEqual(await inspect(green),{read_only:true,generation_id:active.generation_id,review_id:successor_review_id,
    head_sha:successor,tree_sha:successor_tree,base_sha:main,checks:green.checks,queue_required:false});
  assert.equal(await assessGenerationForMerge({db,owner,namespace,run:observedNew,grant,now,
    github:{preview:async()=>{
      sqlite.prepare('UPDATE verifier_policies SET expires_at=1000 WHERE id=?').run(policy_id);
      return green;
    }}}),null,'a policy revoked during CI lookup cannot qualify');
  sqlite.prepare('UPDATE verifier_policies SET expires_at=2000 WHERE id=?').run(policy_id);
  let mergeWrites=0, nativeGreen=true, providerMerged=false, landedCorrect=false, prCheckHead=successor;
  const landedCommit=sha('7');
  const githubMerge={
    preview:async()=>({...green,observed_head:prCheckHead,checks:[{context:'verification',state:nativeGreen?'passed':'failed'}]}),
    requestMerge:async(number,commit,method,queue,base,authorize)=>{
      assert.equal(number,32);
      assert.equal(commit,successor);
      assert.equal(method,'squash');
      assert.equal(queue,false);
      assert.equal(base,main);
      assert.equal(await authorize(),true);
      mergeWrites++;
      providerMerged=true;
      throw Error('merge response lost after provider effects');
    },
    inspect:async()=>({state:providerMerged?'merged':'checking',pr_number:32,observed_head:successor,
      tree_sha:successor_tree,merged_sha:landedCommit}),
    inspectLanded:async (head,tree,checks)=>{
      assert.deepEqual(checks,[{context:'verification',app:null}]);
      return {state:'passed',head:landedCorrect?head:parent,tree,runs:[812]};
    },
  };
  for(const [response,expected,noSend] of [
    [{status:'rejected',http_status:403},'merge_rejected',false],
    [{status:'unavailable'},'merge_not_sent',false],
    [{status:'rejected',reason:'authorization_expired'},'merge_not_sent',false],
    [undefined,'merge_not_sent',true],
    [{status:'rejected',http_status:'403'},'awaiting_merge_readback',false],
  ]) {
    sqlite.exec('SAVEPOINT terminalmerge');
    let requests=0,checks=0;
    const fixture={...githubMerge,requestMerge:async()=>{requests++;return response;}};
    const inputs={db,owner,namespace,run:observedNew,grant,github:fixture,now,active:async()=>true};
    const reservation=await reserveLatestGenerationMerge({...inputs,operation_id:uuid()});
    const send=()=>sendLatestGenerationMerge({...inputs,operation_id:uuid(),reservation_id:reservation.reservation_id,
      active:async()=>!noSend||++checks<=2});
    assert.equal((await send()).state,expected);
    assert.equal(requests,noSend?0:1);
    assert.equal(await send(),null);
    const row=sqlite.prepare('SELECT terminal_observation FROM delivery_generation_merges').get();
    if(expected==='awaiting_merge_readback')assert.equal(row.terminal_observation,null);
    else {
      assert.equal(JSON.parse(row.terminal_observation).state,expected);
      assert.throws(()=>sqlite.exec("UPDATE delivery_generation_merges SET terminal_observation=NULL"),/immutable/);
      assert.equal((await tick({...fixture,preview:()=>assert.fail('terminal merge must not re-enter eligibility'),
        inspect:()=>assert.fail('terminal merge must not be mistaken for ambiguous readback')})).body.step,expected);
      const blocked=JSON.parse(sqlite.prepare('SELECT record FROM integration_runs WHERE id=?').get(integration_id).record);
      assert.equal(blocked.state,'blocked');
      assert.equal(blocked.delivery_generation_merge.state,expected);
    }
    sqlite.exec('ROLLBACK TO terminalmerge; RELEASE terminalmerge');
  }
  // Run the same dispatcher used by the dedicated site's worker, including
  // duplicate polls and a lost provider response. No dry-run merge is accepted.
  sqlite.exec('SAVEPOINT dispatchedmerge');
  nativeGreen=false;
  assert.equal((await tick(githubMerge)).body.step,null);
  assert.equal(mergeWrites,0);
  nativeGreen=true;
  const raced=await Promise.all([tick(githubMerge),tick(githubMerge)]);
  assert.equal(raced.filter(r=>r.body.step==='awaiting_merge_readback').length>=1,true);
  assert.equal(mergeWrites,1);
  assert.equal((await tick(githubMerge)).body.step,'awaiting_exact_landed_ci');
  assert.equal((await tick({...githubMerge,inspect:()=>assert.fail('An older reservation has no independent window')},
    {now:grant.expires_at+1,access:{...opts,merge_enabled:true,landed_collection_enabled:true}})).body.step,null);
  landedCorrect=true;
  assert.equal((await tick(githubMerge)).body.step,'merged');
  assert.equal((await tick(githubMerge)).body.step,null);
  assert.equal(mergeWrites,1);
  sqlite.exec('ROLLBACK TO dispatchedmerge; RELEASE dispatchedmerge');

  {
    // Only a sent reservation created with the collector enabled can outlive
    // the mutation grant, through the owner endpoint or the exact worker poll.
    sqlite.exec('SAVEPOINT independentlanding');
    const late=grant.expires_at+1;
    const readbackAccess={...opts,merge_enabled:true,landed_collection_enabled:true};
    const expiredAccess={...readbackAccess,automatic_delivery_verifier_grant:{...grant,expires_at:late-1}};
    const privateCollector=(overrides={})=>collectLandedObservation({db,owner,namespace,repository,enabled:true,
      body:{integration_id,operation_id:uuid()},clock:()=>late,read:async()=>githubMerge,...overrides});
    mergeWrites=0;
    providerMerged=false;
    landedCorrect=false;
    const permit=await reserveLatestGenerationMerge({db,owner,namespace,run:observedNew,grant,
      github:githubMerge,now,active:async()=>true,operation_id:uuid(),observeLanded:true});
    assert.equal(permit.landed_readback_until,now+24*60*60_000);
    const deniedReader=async()=>assert.fail('No provider read without a current exact sent reservation');
    assert.equal((await privateCollector({read:deniedReader})).status,404,'an unsent reservation grants no observation');
    assert.equal((await tick(githubMerge,{access:readbackAccess})).body.step,'awaiting_merge_readback');
    assert.equal(mergeWrites,1);
    assert.equal((await privateCollector({enabled:false,read:deniedReader})).status,403);
    assert.equal((await privateCollector({owner:'another-owner',read:deniedReader})).status,404);
    assert.equal((await privateCollector({repository:repeat?'Kgray44/Aetherwake':'Kgray44/treasurehuntSoT',read:deniedReader})).status,404);
    assert.equal((await privateCollector({clock:()=>permit.landed_readback_until,read:deniedReader})).status,404);
    assert.equal((await tick({...githubMerge,inspect:deniedReader},{now:late,access:{...expiredAccess,landed_collection_enabled:false}})).body.step,null);
    assert.equal((await tick({...githubMerge,inspect:deniedReader},{now:late,access:expiredAccess},
      {task_ids:['task_'+uuid()]})).body.step,null);
    const pending=await privateCollector();
    assert.equal(pending.body.state,'pending');
    assert.equal(pending.body.reason,'awaiting_exact_landed_ci');
    assert.equal(mergeWrites,1);

    landedCorrect=true;
    const expiredDuringRead=await privateCollector({clock:(()=>{
      let calls=0;
      return ()=>++calls===1?late:permit.landed_readback_until;
    })()});
    assert.equal(expiredDuringRead.body.state,'pending');
    assert.equal(sqlite.prepare('SELECT landed_sha FROM delivery_generation_merges').get().landed_sha,null);

    sqlite.exec('SAVEPOINT changedTask');
    const changedDuringRead=await privateCollector({read:async()=>({...githubMerge,inspectLanded:async(...args)=>{
      sqlite.prepare('UPDATE proposals SET version=version+1 WHERE task_id=?').run(task_id);
      return githubMerge.inspectLanded(...args);
    }})});
    assert.equal(changedDuringRead.body.state,'pending');
    assert.equal(sqlite.prepare('SELECT landed_sha FROM delivery_generation_merges').get().landed_sha,null);
    sqlite.exec('ROLLBACK TO changedTask; RELEASE changedTask');

    assert.equal((await tick({...githubMerge,inspect:deniedReader},{now:late,access:expiredAccess},
      {supports_delivery_generations:false})).body.step,null);
    assert.equal((await tick({...githubMerge,inspect:deniedReader},
      {now:late,access:{...expiredAccess,automatic_delivery_tasks:null}})).body.step,null);
    const unchangedTask=sqlite.prepare('SELECT * FROM proposals WHERE task_id=?').get(task_id);
    const result=repeat
      ? (await privateCollector()).body.state
      : (await tick({...githubMerge,requestMerge:deniedReader},{now:late,access:expiredAccess})).body.step;
    assert.equal(result,repeat?'passed':'merged');
    assert.equal(mergeWrites,1);
    assert.equal(sqlite.prepare('SELECT landed_sha FROM delivery_generation_merges').get().landed_sha,landedCommit);
    const receipts = sqlite.prepare("SELECT count(*) AS total FROM integration_events WHERE integration_id=? AND json_extract(event,'$.kind')='landed_ci_observed'")
      .get(integration_id);
    assert.equal(receipts.total,1);
    assert.deepEqual((await privateCollector({read:deniedReader})).body,{state:'passed',replayed:true});
    assert.deepEqual(sqlite.prepare('SELECT * FROM proposals WHERE task_id=?').get(task_id),unchangedTask);
    const visible=await readLandedCIReceipts({db,owner,namespace,repository,taskRows:sqlite.prepare('SELECT task_id,record,engine FROM proposals').all()});
    assert.equal(visible.get(task_id).head,landedCommit);
    assert.equal(visible.get(task_id).attempt_id,successor_id);
    sqlite.exec('ROLLBACK TO independentlanding; RELEASE independentlanding');
  }
  mergeWrites=0; providerMerged=false; landedCorrect=false;
  const mergeArgs={db,owner,namespace,run:observedNew,grant,github:githubMerge,active:async()=>true,now};
  const reserveNew=()=>reserveLatestGenerationMerge({...mergeArgs,operation_id:uuid()});
  nativeGreen=false;
  assert.equal(await reserveNew(),null);
  nativeGreen=true;
  prCheckHead=head;
  assert.equal(await reserveNew(),null);
  prCheckHead=successor;
  const mergedPermits=await Promise.all([reserveNew(),reserveNew()]);
  assert.equal(mergedPermits.filter(Boolean).length,1);
  const reservation_id=mergedPermits.find(Boolean).reservation_id;
  const sendMerge=()=>sendLatestGenerationMerge({...mergeArgs,operation_id:uuid(),reservation_id});
  nativeGreen=false;
  assert.equal(await sendMerge(),null);
  assert.equal(mergeWrites,0);
  nativeGreen=true;
  const submitted=await Promise.all([sendMerge(),sendMerge()]);
  assert.equal(submitted.filter(Boolean).length,1);
  assert.equal(mergeWrites,1);
  assert.equal(await sendMerge(),null);
  const settle=()=>reconcileGenerationLanding({...mergeArgs,operation_id:uuid()});
  assert.equal((await settle()).state,'awaiting_exact_landed_ci');
  landedCorrect=true;
  const outcomes=await Promise.all([settle(),settle()]);
  assert.equal(outcomes.filter(Boolean).length,1);
  const landed=outcomes.find(Boolean);
  assert.equal(landed.state,'merged');
  assert.equal(landed.merge_attempt.method,'squash');
  assert.equal(landed.landed_ci.head,landedCommit);
  assert.deepEqual(landed.same_pull_advance,observed);
  assert.deepEqual(landed.delivery_generation_advance,observedNew.delivery_generation_advance);
  assert.equal(await settle(),null);
  assert.equal(mergeWrites,1);
  assert.equal(JSON.parse(sqlite.prepare('SELECT record FROM proposals WHERE task_id=?').get(task_id).record).owner_acceptance,'not_reviewed');
  const receipts=await readLandedCIReceipts({db,owner,namespace,repository,taskRows:sqlite.prepare('SELECT task_id,record,engine FROM proposals').all()});
  assert.equal(receipts.get(task_id).head,landedCommit);
  assert.equal(receipts.get(task_id).attempt_id,successor_id);
  assert.deepEqual(receipts.get(task_id).runs,[812]);
});

test('generation dispatcher needs explicit owner configuration and one exact scoped capability',()=>{
  const task='task_'+crypto.randomUUID(), repository='Owner/Repository', now=1000;
  const access={generations_enabled:true,automatic_delivery_enabled:true,publish_enabled:true,transfer_enabled:true,
    automatic_delivery_tasks:[task],automatic_delivery_since:new Date(0).toISOString(),
    automatic_delivery_verifier_grant:{repository,task_id:task,expires_at:now+1000,lane_ruleset_id:12}};
  const body={supports_delivery_generations:true,task_ids:[task]},settings={auto_pr:true,auto_ci:true};
  const inputs={namespace:'live',repository,access,body,worker:true,deliveryWorker:true,settings,now};
  assert.equal(generationDiscoveryScope(inputs),true);
  for(const other of [{worker:false},{deliveryWorker:false},{namespace:'verification'},{repository:'Owner/Sibling'},
    {body:{...body,task_ids:undefined}},{body:{task_ids:[task]}},{body:{...body,task_ids:[task,task]}},
    {access:{...access,generations_enabled:undefined}},{access:{...access,automatic_delivery_tasks:null}},
    {access:{...access,automatic_delivery_tasks:[task,'task_'+crypto.randomUUID()]}},
    {settings:{...settings,auto_ci:false}},{settings:{...settings,auto_pr:false}},
    {now:now+1500}])assert.equal(generationDiscoveryScope({...inputs,...other}),false);
});

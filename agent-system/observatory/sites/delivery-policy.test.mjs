import {deliveryPolicy} from './delivery-policy.mjs';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { integrationAccess, integrationOperation } from './integration-runs.mjs';
import { githubIntegration } from './github-integration.mjs';

const all = { auto_ci:true, auto_pr:true, auto_merge:true, pre_pr_completion_check:false, automatic_delivery_limit:10 };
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
test('pre-PR completion check is opt-in and safely persists alongside the three existing switches', async()=>{
  const run=setup();
  const saved=await run({op:'delivery_policy'});
  assert.equal(saved.body.settings.pre_pr_completion_check,false);
  const enabled=await run({op:'save_delivery_policy',expected_version:0,
    settings:{...all,pre_pr_completion_check:true}});
  assert.equal(enabled.status,200);
  assert.equal((await run({op:'delivery_policy'})).body.settings.pre_pr_completion_check,true);
  assert.equal((await run({op:'delivery_policy'},{repository:'Kgray44/treasurehuntSoT'})).body.settings.pre_pr_completion_check,false);
  assert.equal((await run({op:'save_delivery_policy',expected_version:1,
    settings:{...all,pre_pr_completion_check:'true'}})).status,400);
  // Older clients can still update their three fields without resetting the new switch.
  assert.equal((await run({op:'save_delivery_policy',expected_version:1,settings:{auto_ci:true,auto_pr:true,auto_merge:false}})).body.settings.pre_pr_completion_check,true);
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

test('publication may precede review, but completion evidence and green CI can never replace final review',()=>{
  const exact='a'.repeat(40), tree='d'.repeat(40);
  const caps={ci:true,pr:true,merge:true};
  const ready={id:'run',version:8,head_sha:exact,state:'awaiting_pr',
    policy:{approval:'verified_delivery_defaults',sequence:'pr_first'}};
  const plan=(run,review=null,publication=null)=>nextDeliveryAction({run,settings:all,capabilities:caps,review,publication});
  const proof={revision:exact,tree};
  assert.equal(plan(ready,null,proof)?.op,'publish');
  assert.equal(plan(ready,null,{...proof,revision:'b'.repeat(40)}),null);
  const gated={...ready,policy:{...ready.policy,sequence:'completion_first'}};
  assert.equal(plan(gated,null,proof),null,'a transfer cannot substitute for a completion pass');
  const completion={...proof,purpose:'completion'};
  assert.equal(plan(gated,completion,proof)?.op,'publish');
  const waiting={...gated,pr_number:7,state:'checking'};
  assert.equal(plan(waiting,completion,proof)?.op,'refresh','watch CI while final review runs');
  const green={...waiting,state:'merge_ready',evidence:{base_sha:'b'.repeat(40),tree_sha:tree}};
  assert.equal(plan(green,completion,proof),null);
  assert.equal(plan(green,{...proof,purpose:'full'},proof)?.op,'merge');
});


for (const mode of ['accepted Task','explicit verifier grant with UUIDv4 sessions','explicit verifier grant with native UUIDv7 sessions','completion-first grant','PR-first grant']) test('delivery poll versions exact candidate through protected merge: '+mode,async t=>{
  const verifierGranted=mode!=='accepted Task';
  const nativeSessions=mode.includes('UUIDv7');
  const completionFirst=mode==='completion-first grant', prFirst=mode==='PR-first grant';
  const staged=completionFirst||prFirst;
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  for(const file of ['0000_proposals','0003_proposal_publication','0004_cached_proposal_revision','0007_proposal_controls',
    '0011_task_engine','0015_integration_runs','0022_verifier','0023_delivery_policy','0024_verifier_operations','0030_verifier_recovery','0032_verifier_completion_purpose']) {
    sqlite.exec(readFileSync(new URL('./drizzle/'+file+'.sql',import.meta.url),'utf8'));
  }
  const db={prepare:sql=>({bind:(...args)=>({first:async()=>sqlite.prepare(sql).get(...args),
    all:async()=>({results:sqlite.prepare(sql).all(...args)})})})};
  const repo='Kgray44/Aetherwake', candidate='a'.repeat(40), base='b'.repeat(40), tree='c'.repeat(40);
  const task='task_'+crypto.randomUUID(), attempt='attempt_'+crypto.randomUUID(), implementation=nativeSessions?'00000000-0001-7000-8000-000000000001':crypto.randomUUID();
  const independent=nativeSessions?'00000000-0002-7000-8000-000000000002':crypto.randomUUID();
  let now=Date.parse('2026-12-10T14:01:00.000Z'), opened=0, merges=0;
  let state='checking',uploaded=false;
  const access={automatic_delivery_enabled:true,automatic_delivery_since:'2026-12-10T14:00:00.000Z', automatic_delivery_tasks:[task],
    publish_enabled:true, merge_enabled:true, ci_enabled:true,transfer_enabled:true};
  const taskRecord={id:task,repository:repo,owner_acceptance:verifierGranted?'not_reviewed':'accepted'};
  const engine={state:verifierGranted?'verifying':'completed',event:{operation_id:crypto.randomUUID()},accepted_at:new Date(now).toISOString(),attempts:[{
    id:attempt,executor:'codex',state:verifierGranted?'verifying':'succeeded',revision:base,candidate_revision:candidate,branch:'codex/candidate',session_id:implementation,finished_at:new Date(now).toISOString(),
  }]};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
    .run('owner','live',task,new Date(now).toISOString(),JSON.stringify(taskRecord),5,JSON.stringify(engine));
  const stagedPolicy=staged?crypto.randomUUID():null;
  if(stagedPolicy)sqlite.prepare('INSERT INTO verifier_policies (owner_id,namespace,repository,task_id,id,configuration,expires_at) VALUES(?,?,?,?,?,?,?)')
    .run('owner','live',repo,task,stagedPolicy,JSON.stringify({delivery_sequence:completionFirst?'completion_first':'pr_first'}),now+3600_000);
  const addReview=(version,revision=candidate,diagnostic=null,session=independent,
    purpose=completionFirst?'completion':prFirst?'custody':'full', boundPolicy=stagedPolicy)=>sqlite.prepare(`INSERT INTO verifier_reviews
      (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,policy_id,state,snapshot,report,updated_at,diagnostic_request_id)
      VALUES(?,?,?,?,?,?,?,?,?,'passed',?,?,?,?)`)
    .run('owner','live',repo,crypto.randomUUID(),task,version,attempt,revision,boundPolicy,JSON.stringify({
      base_revision:base,spec_version:1,revision,implementation_session:implementation,purpose,
    }),JSON.stringify(purpose==='custody'&&session===independent?
      {tree,outcome:'custody-sealed',criteria:[]}:{tree,outcome:'passed',session_id:session}),now,diagnostic);
  const github={
    publicationSource:async source=>{assert.equal(source.tree_sha,tree);return uploaded?
      {available:true,tree_sha:tree,branch_exists:true}:{transfer_required:true};},
    openCandidatePull:async()=>{opened++;return {status:'opened',pr_number:7};},
    initialRepairPullSource:async()=>({available:uploaded,tree_sha:tree,branch_exists:uploaded}),
    openInitialRepairPull:async()=>{opened++;return {status:'opened',pr_number:7};},
    inspect:async()=>({state,base_sha:base,strict_base:true,queue_required:false,tree_sha:tree,
      checks:[{context:'verification',app:15368}],...(state==='merged'?{merged_sha:'d'.repeat(40)}:{})}),
    inspectLanded:async()=>({state:'passed',runs:[42]}),
    requestMerge:async(number,head,method,queue,b)=>{
      assert.deepEqual([number,head,method,queue,b],[7,candidate,'squash',false,base]);merges++;state='merged';return {status:'merged'};
    },
  };
  const run=(body,extra={})=>integrationOperation({db,owner:'owner',namespace:'live',repository:repo,access,body,github,now,...extra});
  const tick=(extra={})=>run({op:'delivery_tick',operation_id:crypto.randomUUID(),...extra},{worker:true,deliveryWorker:true});
  assert.equal((await run({op:'delivery_tick',operation_id:crypto.randomUUID()})).status,403);
  assert.equal((await run({op:'delivery_tick',operation_id:crypto.randomUUID()}, {worker:true})).status,403);
  addReview(3); // review is too old for this Task version
  assert.equal((await tick()).body.step,null);
  addReview(4);
  assert.equal((await run({op:'delivery_tick',operation_id:crypto.randomUUID()}, {worker:true,deliveryWorker:true,access:{...access,automatic_delivery_tasks:[]}})).body.step,null);
  assert.equal((await tick({task_ids:['task_'+crypto.randomUUID()]})).body.step,null);
  if (verifierGranted) {
    assert.equal((await tick()).body.step,null,'independent review alone cannot authorize publication');
    access.automatic_delivery_verifier_grant={task_id:task,repository:repo,spec_version:1,expires_at:now+3600_000,
      ...(staged?{lane_ruleset_id:73}:{}),...(prFirst?{initial_publication_paths:['src/test.mjs']}:{})};
    assert.equal((await tick()).body.step,null,'preauthorizing delivery does not allow a stale Verifier report');
    addReview(5,candidate,crypto.randomUUID());
    assert.equal((await tick()).body.step,null,'an exact diagnostic pass cannot authorize delivery');
    if(nativeSessions) assert.equal((await tick({operation_id:independent})).status,400,'operation identifiers still require UUIDv4');
    const malformed=addReview(5,candidate,null,'not-a-session');
    assert.equal((await tick()).body.step,null,'a malformed review session cannot authorize delivery');
    sqlite.prepare('DELETE FROM verifier_reviews WHERE rowid=?').run(malformed.lastInsertRowid);
    const shared=addReview(5,candidate,null,implementation);
    assert.equal((await tick()).body.step,null,'the implementation session cannot attest its own candidate');
    sqlite.prepare('DELETE FROM verifier_reviews WHERE rowid=?').run(shared.lastInsertRowid);
    if(staged) {
      addReview(5,candidate,null,independent,'full',null);
      assert.equal((await tick()).body.step,null,'an early unrelated full review cannot skip the scoped publication stage');
    }
    addReview(5);
    assert.equal((await run({op:'delivery_tick',operation_id:crypto.randomUUID()}, {worker:true,deliveryWorker:true,
      access:{...access,automatic_delivery_verifier_grant:{...access.automatic_delivery_verifier_grant,spec_version:2}}})).body.step,null);
  }
  const registered=await tick();
  assert.equal(registered.body.step,'start');
  now+=30_001;
  const queued=await tick();
  assert.equal(queued.body.run.transfer.status,'queued');
  const worker_id=crypto.randomUUID();
  const claim={op:'integration_claim',operation_id:crypto.randomUUID(),worker_id,supports_initial_scope:true};
  assert.equal((await run(claim,{worker:true})).body.job,null,'ordinary Task worker cannot take autonomous custody');
  assert.equal((await run(claim,{worker:true,deliveryWorker:true,access:{...access,automatic_delivery_tasks:[]}})).body.job,null);
  const {job}=(await run(claim,{worker:true,deliveryWorker:true})).body;
  assert.equal((await run(claim,{worker:true,deliveryWorker:true,access:{...access,automatic_delivery_tasks:[]}})).body.job,null,'revocation also blocks a claim replay');
  assert.equal(job.task.head_sha,candidate);
  assert.equal(job.task.tree_sha,tree);
  const host=(op,expected_version,values)=>run({op,operation_id:crypto.randomUUID(),id:job.integration_id,
    claim_id:job.claim_id,worker_id,expected_version,...values},{worker:true,deliveryWorker:true});
  if (verifierGranted) {
    const manual=await run({op:'publish',operation_id:crypto.randomUUID(),id:job.integration_id,
      expected_version:job.version,head_sha:candidate});
    assert.equal(manual.status,409,'a foreground request cannot reuse the worker grant');
    const expired=await run({op:'integration_begin',operation_id:crypto.randomUUID(),id:job.integration_id,
      expected_version:job.version,claim_id:job.claim_id,worker_id,tree_sha:tree},{worker:true,deliveryWorker:true,
      access:{...access,automatic_delivery_verifier_grant:{...access.automatic_delivery_verifier_grant,expires_at:now}}});
    assert.equal(expired.status,403,'an expired grant cannot authorize transfer');
    const expiredReplay=await run(claim,{worker:true,deliveryWorker:true,
      access:{...access,automatic_delivery_verifier_grant:{...access.automatic_delivery_verifier_grant,expires_at:now}}});
    assert.equal(expiredReplay.body.job,null,'an expired grant cannot replay a transfer lease');
  }
  assert.equal((await run({op:'save_delivery_policy',expected_version:0,settings:{...all,auto_pr:false}})).status,200);
  assert.equal((await host('integration_begin',job.version,{tree_sha:tree})).status,409);
  assert.equal((await run({op:'save_delivery_policy',expected_version:1,settings:all})).status,200);
  const wrong=await run({op:'integration_begin',operation_id:crypto.randomUUID(),id:job.integration_id,
    claim_id:job.claim_id,worker_id,expected_version:job.version,tree_sha:tree},{worker:true,deliveryWorker:true,access:{...access,automatic_delivery_tasks:[]}});
  assert.equal(wrong.status,403);
  const sending=await host('integration_begin',job.version,{tree_sha:tree,...(prFirst?{initial_paths:['src/test.mjs']}:{})});
  assert.equal(sending.body.run.transfer.status,'sending');
  uploaded=true;
  const verified=await host('integration_report',sending.body.run.version,{status:'submitted'});
  assert.equal(verified.body.run.transfer.status,'verified');
  now+=30_001;
  if(verifierGranted) {
    let observedClock=now;
    const expiredInFlight=await run({op:'delivery_tick',operation_id:crypto.randomUUID()},{
      worker:true,deliveryWorker:true,clock:()=>observedClock,
      github:{...github,publicationSource:async everywhere=>{
        observedClock=access.automatic_delivery_verifier_grant.expires_at;
        return github.publicationSource(everywhere);
      }},
    });
    assert.ok(expiredInFlight.status>=400 || expiredInFlight.body.step===null);
    assert.equal(opened,0,'a grant expiring during GitHub lookup cannot open a PR');
  }
  const published=await tick();
  assert.equal(published.body.step,'publish');
  assert.equal(opened,1);
  assert.equal(published.body.run.id,registered.body.run.id);
  assert.equal((await run({op:'save_delivery_policy',expected_version:2,settings:off})).status,200);
  now+=30_001;
  state='merge_ready';
  assert.equal((await tick()).body.step,'refresh');
  now+=30_001;
  assert.equal((await tick()).body.step,null);
  assert.equal(merges,0);
  assert.equal((await run({op:'save_delivery_policy',expected_version:3,settings:all})).status,200);
  if(staged) {
    assert.equal((await tick()).body.step,null,'a pre-publication receipt and green CI cannot merge without a fresh full review');
    assert.equal(merges,0);
    addReview(5,candidate,null,crypto.randomUUID(),'full');
  }
  const landed=await tick();
  assert.equal(landed.body.step,'merge');
  assert.equal(landed.body.run.state,'merged');
  assert.equal(merges,1);
  now+=30_001;
  const post=await tick();
  assert.equal(post.body.step,'verify_landed');
  assert.equal(post.body.run.landed_ci.state,'passed');
  assert.equal(JSON.parse(sqlite.prepare('SELECT record FROM proposals WHERE task_id=?').get(task).record).owner_acceptance,
    verifierGranted?'not_reviewed':'accepted');
  assert.equal((await tick()).body.step,null);
});


test('landed CI requires matching tree and a native push job on the exact main revision',async()=>{
  const head='f'.repeat(40), tree='e'.repeat(40), repository='Kgray44/Aetherwake';
  let event='push',branch='main',returnedTree=tree,result='success';
  const fetcher=async input=>{
    const url=new URL(input);
    if(url.pathname.endsWith('/check-runs'))return Response.json({total_count:1,check_runs:[{
      name:'verification',app:{id:15368},details_url:'https://github.com/'+repository+'/actions/runs/42/job/17',
      head_sha:head,status:'completed',conclusion:result,
    }]});
    if(url.pathname.endsWith('/actions/runs'))return Response.json({total_count:1,workflow_runs:[{
      id:42,head_sha:head,head_branch:branch,event,repository:{full_name:repository},head_repository:{full_name:repository},
    }]});
    return Response.json({sha:head,commit:{tree:{sha:returnedTree}}});
  };
  const github=githubIntegration(fetcher,'private-read',null,null,repository);
  const verify=()=>github.inspectLanded(head,tree,[{context:'verification',app:15368}]);
  assert.equal((await verify()).state,'passed');
  event='pull_request';
  assert.equal((await verify()).state,'pending');
  event='push';branch='candidate';
  assert.equal((await verify()).state,'pending');
  branch='main';returnedTree='d'.repeat(40);
  assert.equal((await verify()).reason,'landed_tree_differs');
  returnedTree=tree;result='failure';
  assert.equal((await verify()).state,'failed');
});

test('scheduled writes default to no Tasks and only allow an explicit bounded scope',()=>{
  const id='task_'+crypto.randomUUID();
  const env={GITHUB_INTEGRATION_PUBLISH_TOKEN:'github_pat_'+'a'.repeat(30),
    OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID:'owner',OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID:'owner',
    OBSERVATORY_AUTOMATIC_DELIVERY_SINCE:'2026-12-10T00:00:00Z'};
  const scope=value=>integrationAccess({...env,OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE:value},'owner','live')
    .automatic_delivery_tasks;
  for(const value of [undefined,'','*','["*"]',JSON.stringify([id,id]),'not-json']) assert.deepEqual(scope(value),[]);
  assert.deepEqual(scope(JSON.stringify([id])),[id]);
  assert.equal(scope('all'),null);
  assert.equal(integrationAccess(env,'other','live').automatic_delivery_enabled,undefined);
  const grant={task_id:id,repository:'Kgray44/Aetherwake',spec_version:1,expires_at:Date.parse('2026-12-10T15:00:00Z')};
  const readGrant=value=>integrationAccess({...env,OBSERVATORY_AUTOMATIC_DELIVERY_VERIFIER_GRANT:value},'owner','live').automatic_delivery_verifier_grant;
  assert.deepEqual(readGrant(JSON.stringify(grant)),grant);
  for (const value of ['all','{}',JSON.stringify({...grant,spec_version:0}),JSON.stringify({...grant,task_id:'*'})])
    assert.equal(readGrant(value),null);
});

test('policy readiness is read-only and distinguishes saved preferences from held time and scope',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:'); t.after(()=>sqlite.close());applyMigrations(sqlite);
  const now=Date.UTC(2026,11,12),repository='Kgray44/Aetherwake',owner='owner';
  const caps={ci_enabled:true,publish_enabled:true,merge_enabled:true,automatic_delivery_enabled:true};
  const base={db,owner,namespace:'live',repository,access:caps,now,observeReadiness:true};
  const read=(access={},task_id)=>deliveryPolicy({...base,access:{...caps,...access},body:{op:'delivery_policy',task_id}});
  const held=await read({automatic_delivery_since:'2099-01-01T00:00:00Z'});
  assert.deepEqual(held.body.settings,all);
  assert.deepEqual(held.body.readiness,{scope:'repository',state:'held',reason:'start_time_hold',until:'2099-01-01T00:00:00.000Z'});
  assert.equal((await read({automatic_delivery_since:new Date(now-10).toISOString(),automatic_delivery_tasks:[]})).body.readiness.reason,'no_task_scope');
  assert.equal((await read({automatic_delivery_enabled:false})).body.readiness.reason,'automatic_delivery_unconfigured');
  assert.equal((await deliveryPolicy({...base,worker:true,body:{op:'delivery_policy'}})).status,403);
  assert.equal((await deliveryPolicy({...base,namespace:'verification:test',body:{op:'delivery_policy'}})).status,403);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM integration_delivery_settings').get().n,0);
});

test('owner Task readiness uses the exact scope, spec and repository Verifier heartbeat',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:'); t.after(()=>sqlite.close());applyMigrations(sqlite);
  const now=Date.UTC(2026,11,12),repository='Kgray44/Aetherwake',owner='owner',task_id='task_'+crypto.randomUUID();
  const engine={state:'verifying',spec_version:1,attempts:[{id:'attempt_'+crypto.randomUUID(),state:'verifying',
    revision:'a'.repeat(40),candidate_revision:'b'.repeat(40)}],event:{operation_id:crypto.randomUUID()}};
  const task={id:task_id,repository,owner_acceptance:'not_reviewed'};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,1)')
    .run(owner,'live',task_id,new Date(now).toISOString(),JSON.stringify(task),JSON.stringify(engine));
  const base={db,owner,namespace:'live',repository,now,observeReadiness:true,verifierConfigured:true,
    body:{op:'delivery_policy',task_id}};
  const access={publish_enabled:true,automatic_delivery_enabled:true,automatic_delivery_since:new Date(now-1000).toISOString(),automatic_delivery_tasks:[task_id]};
  const grant={repository,task_id,expires_at:now+60000,spec_version:1,lane_ruleset_id:7,initial_publication_paths:['docs/item.md']};
  const read=(add={},extra={})=>deliveryPolicy({...base,...extra,access:{...access,...add}});
  assert.equal((await read({automatic_delivery_tasks:['task_'+crypto.randomUUID()]})).body.readiness.reason,'task_outside_scope');
  assert.equal((await read()).body.readiness.reason,'independent_grant_required');
  assert.equal((await read({automatic_delivery_verifier_grant:{...grant,spec_version:2}})).body.readiness.reason,'independent_grant_required');
  assert.equal((await read({automatic_delivery_verifier_grant:grant})).body.readiness.reason,'independent_policy_missing');
  sqlite.prepare("INSERT INTO verifier_policies(owner_id,namespace,repository,task_id,id,configuration,expires_at) VALUES (?,'live',?,?,?,'{}',?)")
    .run(owner,repository,task_id,crypto.randomUUID(),now+60000);

  assert.equal((await read({automatic_delivery_verifier_grant:grant},{verifierConfigured:false})).body.readiness.reason,'verifier_unconfigured');
  assert.equal((await read({automatic_delivery_verifier_grant:grant})).body.readiness.reason,'verifier_unavailable');
  const insert=(inOwner,inRepo,at)=>sqlite.prepare("INSERT INTO verifier_workers(owner_id,namespace,repository,worker_id,last_seen_at,capabilities) VALUES (?,'live',?,?,?,'{}')")
    .run(inOwner,inRepo,crypto.randomUUID(),at);
  insert('other',repository,now);insert(owner,'Kgray44/treasurehuntSoT',now);insert(owner,repository,now+1000);insert(owner,repository,now-86400000);
  assert.equal((await read({automatic_delivery_verifier_grant:grant})).body.readiness.reason,'verifier_unavailable');
  insert(owner,repository,now);
  assert.equal((await read({automatic_delivery_verifier_grant:grant})).body.readiness.reason,'candidate_gates_still_apply');
  assert.equal((await read({}, {repository:'Kgray44/treasurehuntSoT'})).status,404);
  assert.equal((await read({}, {owner:'other'})).status,404);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM integration_delivery_settings').get().n,0);
});

test('the owner can save an automatic delivery limit from one to ten; old clients preserve it',async()=>{
  const run=setup();
  const current=await run({op:'delivery_policy'});
  assert.equal(current.body.settings.automatic_delivery_limit,10);
  const save=(limit,version=0,extra={})=>run({op:'save_delivery_policy',expected_version:version,
    settings:{...all,automatic_delivery_limit:limit}},extra);
  for(const bad of [0,11,1.5,'3',true,null]) assert.equal((await save(bad)).status,400);
  assert.equal((await save(3,0,{worker:true})).status,403);
  assert.equal((await save(3)).body.settings.automatic_delivery_limit,3);
  assert.equal((await run({op:'save_delivery_policy',expected_version:1,
    settings:{auto_ci:false,auto_pr:true,auto_merge:true}})).body.settings.automatic_delivery_limit,3);
  assert.equal((await run({op:'delivery_policy'},{repository:'Kgray44/treasurehuntSoT'})).body.settings.automatic_delivery_limit,10);
});
test('opt-in automatic lease readiness distinguishes a waiting candidate and an explicit owner hold from the old allowlist',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:');t.after(()=>sqlite.close());applyMigrations(sqlite);
  const owner='owner', namespace='live', repository='Kgray44/treasurehuntSoT';
  const now=Date.now(),taskId='task_'+crypto.randomUUID();
  const access={automatic_delivery_enabled:true,automatic_delivery_lease_qualification:true,automatic_verifier_bootstrap_enabled:true,
    automatic_delivery_pool_publication_enabled:true,automatic_pool_lane_ruleset_id:42,
    automatic_delivery_lease_source_roots:['src/app/'],automatic_delivery_since:new Date(now-1000).toISOString(),
    automatic_delivery_tasks:[taskId],publish_enabled:true,transfer_enabled:true};
  const engine={state:'verifying',event:{operation_id:crypto.randomUUID()},attempts:[{id:'attempt_'+crypto.randomUUID(),
    executor:'codex',branch:'codex/aads-task-'+taskId.slice(5),state:'verifying',revision:'b'.repeat(40),
    candidate_revision:'a'.repeat(40),spec_version:1,finished_at:new Date(now-100).toISOString()}]};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,version,created_at,record,engine) VALUES(?,?,?,?,?,?,?)')
    .run(owner,namespace,taskId,1,new Date(now-200).toISOString(),JSON.stringify({id:taskId,repository,owner_acceptance:'not_reviewed'}),JSON.stringify(engine));
  const read=async(task_id)=> (await deliveryPolicy({db,owner,namespace,repository,access,worker:false,
    body:{op:'delivery_policy',task_id},observeReadiness:true,now})).body.readiness.reason;
  assert.equal(await read(),'automatic_pool_candidate_gates');
  assert.equal(await read(taskId),'automatic_pool_waiting');
  sqlite.prepare('INSERT INTO automatic_verifier_holds(owner_id,namespace,repository,task_id,marker_id,created_at) VALUES(?,?,?,?,?,?)')
    .run(owner,namespace,repository,taskId,crypto.randomUUID(),now);
  assert.equal(await read(taskId),'automatic_pool_manual_hold');
});
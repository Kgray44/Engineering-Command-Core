import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {appendGenerationEvent,reserveCurrentGeneration} from './delivery-generation-store.mjs';
import {taskOperation} from './task-engine.mjs';

test('current native CI generation enqueues the original Task and appends once in its SQLite CAS',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());
  applyMigrations(sqlite);
  const now=1000, owner='owner', namespace='live',repository='Owner/Repository', uuid=()=>crypto.randomUUID(), sha=c=>c.repeat(40);
  const task_id='task_'+uuid(), attempt_id='attempt_'+uuid(), initial_attempt='attempt_'+uuid(), integration_id=uuid(), policy_id=uuid();
  const head=sha('d'), parent=sha('b'), main=sha('a'), tree=sha('e'), attempt_session=uuid(), verifier_session=uuid(), review_id=uuid();
  const report_digest='a'.repeat(64), event_id=uuid();
  const grant={task_id,repository,lane_ruleset_id:71,expires_at:2000,spec_version:2};
  const task={id:task_id,repository,owner_acceptance:'not_reviewed',prerequisites:{task_ids:[],capabilities:[]}};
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
  const observed={status:'observed',prior:parent,candidate:head,tree,base:main,attempt_id,task_version:8,
    review_id,pr_number:32,branch:'aads/repair-pr/'+integration_id,lane_ruleset_id:71,task_id};
  const run={id:integration_id,version:11,repository,task:{id:task_id,attempt_id:initial_attempt},target:'main',head_sha:head,
    pr_number:32,state:'blocked',published_branch:observed.branch,same_pull_lane:{ruleset_id:71},
    policy:{approval:'verified_delivery_defaults',sequence:'pr_first',verifier_policy_id:policy_id},same_pull_advance:observed,
    reviewed_source:{head_sha:head,tree_sha:tree,attempt_id,task_version:8,review_id}};
  sqlite.prepare('INSERT INTO integration_runs(owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(owner,namespace,integration_id,task_id,initial_attempt,head,32,'blocked',11,'2026-12-11T00:00:01Z',JSON.stringify(run),JSON.stringify({operation_id:uuid()}));
  sqlite.prepare('INSERT INTO verifier_policies(owner_id,namespace,repository,task_id,id,configuration,expires_at) VALUES(?,?,?,?,?,?,?)')
    .run(owner,namespace,repository,task_id,policy_id,JSON.stringify({delivery_sequence:'pr_first',max_repairs:2}),2000);
  const binding={integration_id,pr_number:32,head_sha:parent,base_sha:main,lane_ruleset_id:71};
  sqlite.prepare(`INSERT INTO verifier_reviews(owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,policy_id,state,snapshot,report,report_digest,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,'passed',?,?,?,?)`).run(owner,namespace,repository,review_id,task_id,8,attempt_id,head,policy_id,
      JSON.stringify({purpose:'full',base_revision:parent,revision:head,implementation_session:attempt_session,spec_version:2,published_binding:binding}),
      JSON.stringify({outcome:'passed',tree,session_id:verifier_session}),report_digest,now);
  const seed={kind:'advance_observed',number:1,event_id,generation_id:uuid(),repository,integration_id,task_id,pr_number:32,
    branch:observed.branch,head,tree,base_stop:main,attempt_id,task_version:8,lane_ruleset_id:71,policy_id,spent:1};
  assert.ok(await appendGenerationEvent({db,owner,namespace,repository,integration_id,expected_version:11,expected_head:head,event:seed,previous_event_id:null}));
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
  const results=await Promise.all([req(),req()]);
  assert.deepEqual(results.map(entry=>entry.status).sort(),[200,409]);
  assert.equal(read().state,'queued');
  assert.equal(read().resume_attempt_id,attempt_id);
  assert.deepEqual(read().ci_source_repair,engine.ci_source_repair,'old receipt is immutable');
  assert.equal(read().delivery_generation_id,ledger()[1].generation_id);
  assert.equal(ledger()[1].spent,2);
  assert.deepEqual(ledger()[0],seed);
  assert.equal((await req()).status,409);
  assert.equal(ledger().length,2);
  // The unshipped worker interface is simulated with exact persisted evidence
  // so the real SQL reservation CAS can be qualified before dispatch wiring.
  const active=ledger()[1], next=read(), successor=sha('f'), successor_id='attempt_'+uuid(), successor_review_id=uuid();
  const successor_tree=sha('1'), successor_digest='9'.repeat(64);
  next.state='verifying';
  next.attempts.push({...next.attempts.at(-1),id:successor_id,state:'verifying',revision:head,candidate_revision:successor});
  next.event={operation_id:uuid()};
  sqlite.prepare('UPDATE proposals SET engine=?,version=10 WHERE task_id=?').run(JSON.stringify(next),task_id);
  const nextBinding={...binding,head_sha:head};
  const snapshot={purpose:'full',delivery_generation_id:active.generation_id,published_binding:nextBinding};
  const result={outcome:'passed',tree:successor_tree,session_id:uuid()};
  sqlite.prepare(`INSERT INTO verifier_reviews(owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,policy_id,state,snapshot,report,report_digest,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,'passed',?,?,?,?)`).run(owner,namespace,repository,successor_review_id,task_id,10,successor_id,successor,policy_id,
      JSON.stringify(snapshot),JSON.stringify(result),successor_digest,now);
  const policy={id:policy_id,max_repairs:2,expires_at:2000};
  const review={purpose:'full',outcome:'passed',policy_id,repository,integration_id,task_id,pr_number:32,base:main,
    review_generation_id:active.generation_id,prior:head,head:successor,tree:successor_tree,
    attempt_id:successor_id,task_version:10,review_id:successor_review_id,report_digest:successor_digest,
    implementation_session:attempt_session,verifier_session:result.session_id};
  const reserve=(overrides={})=>reserveCurrentGeneration({db,owner,namespace,run,history:[seed,active],policy,grant,now,review,
    expected_generation:active.generation_id,event_id:uuid(),...overrides});
  assert.equal(await reserve({review:{...review,report_digest:'8'.repeat(64)}}),null);
  sqlite.prepare('UPDATE verifier_reviews SET cancelled_at=1000 WHERE id=?').run(successor_review_id);
  assert.equal(await reserve(),null);
  sqlite.prepare('UPDATE verifier_reviews SET cancelled_at=NULL WHERE id=?').run(successor_review_id);
  const reservers=await Promise.all([reserve(),reserve()]);
  assert.equal(reservers.filter(Boolean).length,1);
  assert.equal(ledger()[2].kind,'advance_reserved');
  assert.equal(ledger()[2].generation_id,active.generation_id);
  assert.equal(ledger()[2].review_id,successor_review_id);
});

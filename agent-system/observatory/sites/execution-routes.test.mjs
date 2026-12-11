import assert from 'node:assert/strict';
import test from 'node:test';
import { observedCheckout, prepareFailingRepair, startExecutionFixture, testedRun } from './execution-intelligence-fixture.mjs';
import { exactAuthorizedRepair } from './execution-claim.mjs';

const endpoint='/api/execution-intelligence/v1';

test('exact CI diagnosis and log search survive provider failure and detect a rerun', async t=>{
  const {stage,state}=await startExecutionFixture(t);
  const diagnosed=await stage.run(endpoint,{op:'diagnose_ci',...testedRun});
  assert.equal(diagnosed.status,200,JSON.stringify(diagnosed));
  assert.equal(diagnosed.body.source.checked_out_revision,observedCheckout);
  assert.notEqual(diagnosed.body.source.checked_out_revision,diagnosed.body.source.run_head);
  assert.equal(diagnosed.body.inference.state,'READY');
  assert.doesNotMatch(JSON.stringify(diagnosed.body),/test-sentinel/);
  state.outage=true;
  const search=await stage.run(endpoint,{op:'search_logs',...testedRun,question:'Where did database initialization fail?'});
  assert.equal(search.body.inference.state,'UNAVAILABLE');
  assert.ok(search.body.excerpts.some(item=>item.text.includes('initialization')));
  assert.equal(search.body.excerpts[0].job_id,87);
  state.stale=true;
  const stale=await stage.run(endpoint,{op:'diagnose_ci',...testedRun});
  assert.equal(stale.status,409);
  assert.equal(stale.body.state,'STALE');
  assert.equal(state.calls,2);
});

test('owner routes fence scope and Task readback does not buy inference', async t=>{
  const {stage,state,taskId}=await startExecutionFixture(t);
  assert.equal((await stage.run(endpoint+'?task_id='+taskId,undefined,false)).status,401);
  assert.equal((await stage.run('/api/engineering-memory/v1', {op:'list_lessons',application_id:'foreign'},false)).status,401);
  const read=await stage.run(endpoint+'?task_id='+taskId);
  assert.equal(read.status,200,JSON.stringify(read));
  assert.equal(read.body.inference.state,'NOT_REQUESTED');
  assert.equal(read.body.progress.independent_verification,null);
  assert.equal(state.calls,0);
  const ai=await stage.run(endpoint,{op:'progress',task_id:taskId});
  assert.equal(ai.body.inference.state,'READY');
  assert.equal(state.calls,1);
  const memory=await stage.run('/api/engineering-memory/v1');
  assert.equal(memory.status,200);
  assert.deepEqual(memory.body.lessons,[]);
});

test('the authorized worker continuation receives advice without buying inference and Memory preserves the failed review',async t=>{
  const fixture=await startExecutionFixture(t,{running:true});
  const {stage,state,taskId}=fixture;
  const logs=await stage.run(endpoint,{op:'search_execution_logs',task_id:taskId,question:'When did the worker claim this Task?'});
  assert.equal(logs.body.inference.state,'READY');
  assert.ok(logs.body.excerpts.some(excerpt=>excerpt.href.includes('?event=audit%3A')));
  assert.match(logs.body.missing_evidence[0],/Raw executor output is unavailable/);
  const {review,criterion,session,revision}=await prepareFailingRepair(fixture);
  const planned=await stage.run(endpoint,{op:'repair',task_id:taskId,review_id:review.id});
  assert.equal(planned.status,200,JSON.stringify(planned));
  assert.equal(planned.body.inference.state,'READY');
  assert.deepEqual(planned.body.repair.findings.map(item=>item.id),[criterion]);
  const beforeClaim=state.calls;
  await stage.verifier({op:'claim',receipt:crypto.randomUUID()});
  const continued=await stage.taskWorker({op:'claim',operation_id:crypto.randomUUID(),task_ids:[taskId],
    conversation_continuation:true,separate_execution_notes:true});
  assert.equal(continued.claim.attempt.revision,revision,JSON.stringify(continued));
  assert.equal(continued.claim.attempt.resume_session_id,session);
  assert.ok(continued.claim.execution_notes.some(note=>note.includes('Independent Verifier findings')));
  const advisory=continued.claim.execution_notes.find(note=>note.includes('Source-linked repair context'));
  assert.match(advisory,new RegExp(criterion));
  assert.match(advisory,/Inspect database start order/,'The already cached advice reaches the exact repair claim');
  assert.equal(state.calls,beforeClaim);
  const nextRevision='e'.repeat(40);
  const submitted=await stage.taskWorker({op:'report',task_id:taskId,operation_id:crypto.randomUUID(),
    attempt_id:continued.claim.attempt.id,lease:continued.claim.lease,report:{type:'finished',result:'candidate',revision:nextRevision,session_id:session}});
  assert.equal(submitted.status,200,JSON.stringify(submitted));
  const receipt=crypto.randomUUID();
  const verifying=await stage.verifier({op:'claim',receipt});
  assert.equal(verifying.claim.revision,nextRevision);
  const verified=await stage.verifier({op:'report',id:verifying.claim.id,receipt,report:{
    tree:'f'.repeat(40),session_id:crypto.randomUUID(),base:revision,revision:nextRevision,outcome:'passed',
    criteria:[{id:criterion,status:'passed',finding:'Database started and fixture opened.',evidence:[
      {type:'test',path:'tests/fixture.test.mjs',detail:'Synthetic check passed'},
    ]}],
  }});
  assert.equal(verified.status,200,JSON.stringify(verified));
  await stage.waitForBackground();
  const memory=await stage.run('/api/engineering-memory/v1?status=corroborated');
  assert.equal(memory.body.lessons.length,1,JSON.stringify(memory));
  assert.equal(memory.body.lessons[0].cause,null);
  assert.deepEqual(new Set(memory.body.lessons[0].evidence.map(item=>item.id)),new Set([review.id,verified.review.id]));
});

test('claim permits only the exact persisted Verifier repair receipt',()=>{
  const latest={id:'attempt_b',revision:'new-candidate',state:'running',spec_version:3};
  const previous={id:'attempt_a',state:'checkpointed',candidate_revision:'new-candidate'};
  const claim={task:{id:'task_one'},attempt:latest};
  const lifecycle={feedback_origin:'verifier',state:'running',attempts:[previous,latest],
    verifier_repairs:[{review_id:'review_a',report_digest:'correct-digest',revision:'new-candidate'}]};
  const row={id:'review_a',task_id:'task_one',attempt_id:'attempt_a',revision:'new-candidate',state:'repair-required',report_digest:'correct-digest'};
  assert.equal(exactAuthorizedRepair({claim,lifecycle,row}),previous);
  for (const wrong of [{report_digest:'wrong'},{task_id:'task_other'},{attempt_id:'attempt_wrong'},{revision:'wrong'},{id:'wrong'}]) {
    assert.equal(exactAuthorizedRepair({claim,lifecycle,row:{...row,...wrong}}),null);
  }
  assert.equal(exactAuthorizedRepair({claim,lifecycle:{...lifecycle,feedback_origin:'owner'},row}),null);
});

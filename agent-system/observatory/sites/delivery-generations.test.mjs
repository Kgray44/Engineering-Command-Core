import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openGeneration, reserveGenerationAdvance, observeGenerationAdvance} from './delivery-generations.mjs';

const sha=ch=>ch.repeat(40), uuid=()=>crypto.randomUUID();
const task_id='task_'+uuid(), now=10000, base=sha('a'), oldHead=sha('b'), current=sha('c'), tree=sha('d');
const run={id:uuid(),repository:'Owner/Project',pr_number:19,target:'main',version:11,head_sha:current,state:'blocked',
  stopped:false,published_branch:'aads/repair-pr/'+uuid(),task:{id:task_id},same_pull_lane:{ruleset_id:9},
  policy:{sequence:'pr_first',verifier_policy_id:uuid()}};
run.published_branch='aads/repair-pr/'+run.id;
const initial={kind:'advance_observed',number:1,event_id:uuid(),generation_id:uuid(),repository:run.repository,
  integration_id:run.id,task_id,pr_number:19,branch:run.published_branch,
  previous_head:oldHead,head:current,tree,base_stop:base,attempt_id:'attempt_'+uuid(),task_version:8,
  lane_ruleset_id:9,policy_id:run.policy.verifier_policy_id,spent:1};
const grant={task_id,repository:run.repository,lane_ruleset_id:9,expires_at:now+1000};
const policy={id:run.policy.verifier_policy_id,max_repairs:3,expires_at:now+1000};
const job={run_id:31,workflow_id:12,attempt:2,job_id:67,head_sha:current,conclusion:'failure',required_check:true,failed_steps:[{number:1}]};
const evidence={reason:'ci_failure',policy_observed:true,check_source:'github_authenticated_check_runs',
  pr_number:19,observed_head:current,base_sha:base,jobs:[job],workflows:[{...job,same_repository:true,status:'completed'}]};
const source={attempt_id:initial.attempt_id,task_version:8,head:current,tree};
const inputs={run,history:[initial],policy,grant,now,source,evidence,paths:['src/origin.mjs'],spent:1,event_id:uuid(),generation_id:uuid()};
const candidate={head:sha('e'),tree:sha('f'),attempt_id:'attempt_'+uuid(),task_version:12,prior:current,review_id:uuid(),report_digest:'a'.repeat(64)};
const observe=(open,changed={})=>({repository:run.repository,integration_id:run.id,generation_id:open.generation_id,
  pr_number:19,branch:run.published_branch,prior:current,base,head:candidate.head,tree:candidate.tree,
  proof_branch:'aads/integration/'+candidate.attempt_id.slice(8),proof_head:candidate.head,proof_tree:candidate.tree,...changed});

test('opens a second generation against authenticated native failure without altering its history',()=>{
 const opened=openGeneration(inputs);
 assert.equal(opened.kind,'generation_opened');
 assert.equal(opened.number,2);
 assert.equal(opened.prior_event_id,initial.event_id);
 assert.deepEqual(opened.native_jobs,[{run_id:31,workflow_id:12,run_attempt:2,job_id:67}]);
 assert.equal(opened.spent,2);
 assert.equal(inputs.history.length,1);
 assert.equal(openGeneration({...inputs, history:[initial,opened],event_id:uuid(),generation_id:uuid()}),null);
 for(const denied of [
  {...inputs, policy:{...policy,max_repairs:1}},
  {...inputs, evidence:{...evidence,observed_head:oldHead}},
  {...inputs, evidence:{...evidence,base_sha:oldHead}},
  {...inputs, evidence:{...evidence,jobs:[{...job,required_check:false}]}},
  {...inputs, grant:{...grant,expires_at:now}},
  {...inputs, run:{...run,merge_attempt:{status:'reserved'}}},
  {...inputs, source:{...source,attempt_id:'attempt_'+uuid()}},
  {...inputs, paths:['.github/workflows/protected.yml']},
 ])assert.equal(openGeneration(denied),null);
});

test('stale events, stale evidence, duplicate writes and a moved base cannot settle the active generation',()=>{
 const opened=openGeneration(inputs), history=[initial,opened];
 const review={...candidate,purpose:'full',outcome:'passed',policy_id:policy.id,repository:run.repository,
    integration_id:run.id,task_id,pr_number:19,base,review_generation_id:opened.generation_id,
    implementation_session:uuid(),verifier_session:uuid()};
 const map={run,history,policy,grant,now,review,expected_generation:opened.generation_id,event_id:uuid()};
 for(const stale of [{...review,review_generation_id:initial.generation_id},{...review,purpose:'completion'},
   {...review,task_version:8},{...review,prior:oldHead},{...review,policy_id:uuid()},{...review,verifier_session:review.implementation_session}])
   assert.equal(reserveGenerationAdvance({...map,review:stale}),null);
 const reservation=reserveGenerationAdvance(map);
 assert.equal(reservation.kind,'advance_reserved');
 assert.equal(reservation.generation_id,opened.generation_id);
 const pending=[...history,reservation], proof=observe(opened);
 assert.equal(reserveGenerationAdvance({...map,history:pending}),null);
 for(const stale of [{...proof,generation_id:initial.generation_id},{...proof,base:oldHead},
    {...proof,head:oldHead},{...proof,proof_tree:oldHead},{...proof,pr_number:18}])
   assert.equal(observeGenerationAdvance({history:pending,reservation_event:reservation.event_id,observation:stale,event_id:uuid()}),null);
 assert.equal(observeGenerationAdvance({history:pending,reservation_event:initial.event_id,observation:proof,event_id:uuid()}),null);
 const landed=observeGenerationAdvance({history:pending,reservation_event:reservation.event_id,observation:proof,event_id:uuid()});
 assert.equal(landed.kind,'advance_observed');
 assert.equal(landed.head,candidate.head);
 assert.equal(initial.head,current);
 assert.equal(observeGenerationAdvance({history:[...pending,landed],reservation_event:reservation.event_id,observation:proof,event_id:uuid()}),null);
});

test('multiple observed generations share one budget and cannot overwrite a predecessor',()=>{
  const second=openGeneration(inputs);
  const review={...candidate,purpose:'full',outcome:'passed',policy_id:policy.id,repository:run.repository,
    integration_id:run.id,task_id,pr_number:19,base,review_generation_id:second.generation_id,
    implementation_session:uuid(),verifier_session:uuid()};
  const reservations=[initial,second];
  const reservation=reserveGenerationAdvance({run,history:reservations,policy,grant,now,review,
    expected_generation:second.generation_id,event_id:uuid()});
  const secondObserved=observeGenerationAdvance({history:[...reservations,reservation],reservation_event:reservation.event_id,
    observation:observe(second),event_id:uuid()});
  const proofs=[...reservations,reservation,secondObserved];
  const newRun={...run,head_sha:candidate.head,version:14};
  const newSource={attempt_id:candidate.attempt_id,task_version:12,head:candidate.head,tree:candidate.tree};
  const newJob={...job,run_id:job.run_id+1,head_sha:candidate.head};
  const newEvidence={...evidence,observed_head:candidate.head,jobs:[newJob],workflows:[{...newJob,same_repository:true,status:'completed'}]};
  const third=openGeneration({...inputs,run:newRun,history:proofs,source:newSource,evidence:newEvidence,spent:2,event_id:uuid(),generation_id:uuid()});
  assert.equal(third.number,3);
  assert.equal(third.previous_attempt,secondObserved.attempt_id);
  assert.equal(third.prior_event_id,secondObserved.event_id);
  assert.equal(third.spent,policy.max_repairs);
  assert.equal(openGeneration({...inputs,run:newRun,history:proofs,source:newSource,evidence:newEvidence,
    spent:1,event_id:uuid(),generation_id:uuid()}),null,'stale lower budget cannot authorize another generation');
  assert.equal(openGeneration({...inputs,run:newRun,history:proofs,source:newSource,evidence,
    spent:2,event_id:uuid(),generation_id:uuid()}),null,'the original native failure cannot authorize a newer generation');
  assert.equal(proofs[0].head,current);
});

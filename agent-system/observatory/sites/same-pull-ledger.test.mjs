import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reserveSamePullAdvance, settleSamePullAdvance } from './same-pull-ledger.mjs';

const prior='a'.repeat(40), candidate='b'.repeat(40), tree='c'.repeat(40), base='d'.repeat(40);
const id='756d7521-f368-4c99-85f4-ac1695de52dc', branch='aads/repair-pr/'+id, proof='aads/integration/4bba11f0-eaac-4c12-8648-2362d9549b56';
const taskId='task_aa78c561-1176-411e-8e55-dad364472ec2', attemptId='attempt_4bba11f0-eaac-4c12-8648-2362d9549b56';
const context={id,task:{id:taskId,attempt_id:'attempt_original',delivery_task_version:2},repository:'Kgray44/Aetherwake',state:'blocked',pr_number:12,published_branch:branch,
  head_sha:prior,evidence:{reason:'ci_failure',base_sha:base,observed_head:prior},policy:{auto_ci_reruns:{status:'armed'}}};
const source={task_id:taskId,task_version:3,attempt_id:attemptId,retained_branch:'codex/aads-task-'+taskId.slice(5),id:'4bba11f0-eaac-4c12-8648-2362d9549b56',status:'independently_verified',head_sha:prior,candidate_sha:candidate,tree_sha:tree,proof_branch:proof,review_id:'review-id'};
const grant={repository:context.repository,integration_id:id,pr_number:12,lane_ruleset_id:77,head_sha:prior,base_sha:base,expires_at:10000};
const agreement={pr_number:12,branch,repository:context.repository,head_sha:prior,tree_sha:tree,base_sha:base,
  proof_branch:proof,proof_head:candidate,proof_tree:tree};
const common={run:context,source,grant,observation:agreement,now:9000,operation_id:'op1'};

test('scoped exact repair reserves once and refuses stale scope or proof',()=>{
  const reserved=reserveSamePullAdvance(common);
  assert.equal(reserved.same_pull_advance.status,'reserved');
  assert.equal(reserved.pr_number,12);
  assert.equal(reserved.head_sha,prior);
  assert.equal(reserveSamePullAdvance({...common,run:reserved}),null);
  for(const altered of [{now:10000},{source:{...source,task_id:'task_other'}},{source:{...source,task_version:2}},{source:{...source,retained_branch:'wrong'}},{grant:{...grant,pr_number:13}},{source:{...source,status:'approved'}},
    {observation:{...agreement,proof_tree:prior}},{observation:{...agreement,head_sha:candidate}},
    {run:{...context,merge_attempt:{status:'submitted'}}}]) {
    assert.equal(reserveSamePullAdvance({...common,...altered}),null);
  }
});

test('settlement keeps the PR number and abandons old check and merge state only after exact readback',()=>{
  const reserved=reserveSamePullAdvance(common);
  const args={run:reserved,operation_id:'op1',observation:{...agreement,head_sha:candidate}};
  assert.equal(settleSamePullAdvance({...args,operation_id:'op2'}),null);
  assert.equal(settleSamePullAdvance({...args,observation:{...args.observation,pr_number:13}}),null);
  assert.equal(settleSamePullAdvance({...args,observation:{...args.observation,tree_sha:prior}}),null);
  const next=settleSamePullAdvance(args);
  assert.equal(next.pr_number,12);
  assert.equal(next.published_branch,branch);
  assert.equal(next.head_sha,candidate);
  assert.equal(next.reviewed_source.id,taskId);
  assert.equal(next.reviewed_source.attempt_id,attemptId);
  assert.equal(next.reviewed_source.task_version,3);
  assert.equal(next.reviewed_source.branch,source.retained_branch);
  assert.equal(next.task.attempt_id,'attempt_original');
  assert.equal(next.state,'checking');
  assert.equal(next.evidence,undefined);
  assert.equal(next.policy.auto_ci_reruns.status,'disarmed');
  assert.equal(settleSamePullAdvance({...args,run:next}),null);
});

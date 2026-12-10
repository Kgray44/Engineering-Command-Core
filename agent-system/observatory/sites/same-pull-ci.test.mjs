import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requiredRepairJobs } from './same-pull-ci.mjs';

const head = 'a'.repeat(40), base = 'b'.repeat(40);
const scope = {pr_number:91, head_sha:head, base_sha:base};
const workflow = {run_id:4, workflow_id:7, attempt:1, head_sha:head, same_repository:true, status:'completed', conclusion:'failure'};
const gate = {job_id:10, run_id:4, workflow_id:7, attempt:1, head_sha:head, required_check:true, conclusion:'failure',
  failed_steps:[{number:1,name:'Require integration'}]};
const concrete = {...gate, job_id:11, required_check:false, failed_steps:[{number:4,name:'Verify integration'}]};
const unrelated = {...concrete, job_id:12, run_id:5};
const evidence = {reason:'ci_failure', policy_observed:true, check_source:'github_authenticated_check_runs',
  pr_number:91, observed_head:head, base_sha:base, workflows:[workflow], jobs:[gate,concrete,unrelated]};

test('requires a native failed required job, but retains actionable steps from its exact workflow attempt', () => {
  assert.deepEqual(requiredRepairJobs(scope,evidence).map(j=>j.job_id),[10,11]);
});

test('rejects public, stale, transient, non-required, or fork failure evidence', () => {
  for (const change of [{check_source:'github_public_check_runs'},{pr_number:92},{base_sha:head},{observed_head:base},
    {reason:'ci_infrastructure'},{jobs:[concrete,unrelated]},{workflows:[{...workflow,attempt:2}]},
    {workflows:[{...workflow,same_repository:false}]},{jobs:[{...gate,conclusion:'timed_out'}]}]) {
    assert.deepEqual(requiredRepairJobs(scope,{...evidence,...change}),[]);
  }
});

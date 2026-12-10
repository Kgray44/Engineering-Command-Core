import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { runCloudAttempt } from './ecc-cloud-worker.mjs';
const revision='a'.repeat(40);
const attempt={id:'attempt_123',executor:'codex_cloud',revision,deadline:Date.now()+60_000};
const task={id:'task_ecc',title:'Check source',repository:'Kgray44/Aetherwake',objective:'Read the source.',acceptance:{criteria:[]}};
const claim={task,attempt,lease:'lease'};
function fixture(){
  const reports=[],calls=[];
  const opts={claim,signal:new AbortController().signal,repository:task.repository,
    peekBranch:async()=>revision,report:async(type,extra)=>{reports.push({type,...extra});},
    adapter:{submit:async x=>{calls.push(x);const taskId='01a25c04-9968-7fe0-8e10-aa2d59576a36';await x.onSubmitted({taskId});return {taskId,state:'ready',summary:'bounded review summary'};}},
    pause:async()=>{}};
  return {opts,calls,reports};
}
test('cloud worker records ID and a bounded review digest, not a commit or session',async()=>{
  const {opts,calls,reports}=fixture();
  await runCloudAttempt(opts);
  assert.equal(calls.length,1);
  assert.equal(calls[0].revision,revision);
  assert.equal(reports.find(x=>x.type==='heartbeat'&&x.cloud_task_id)?.cloud_task_id,'01a25c04-9968-7fe0-8e10-aa2d59576a36');
  const finished=reports.at(-1);
  assert.equal(finished.result,'cloud_review');
  assert.equal(finished.cloud_summary_sha256,createHash('sha256').update('bounded review summary').digest('hex'));
  assert.equal(finished.revision,undefined);
});
test('drift, incompatible checkout, and uncertain dispatch never start or repeat cloud work',async()=>{
  for(const variant of ['drift','cross-app','uncertain']){
    const {opts,calls,reports}=fixture();
    if(variant==='drift')opts.peekBranch=async()=> 'b'.repeat(40);
    if(variant==='cross-app')opts.repository='Kgray44/treasurehuntSoT';
    if(variant==='uncertain')opts.adapter.submit=async()=>{calls.push(true);throw Object.assign(Error('do not leak'),{code:'CLOUD_SUBMISSION_UNCERTAIN'});};
    await runCloudAttempt(opts);
    assert.equal(calls.length,variant==='uncertain'?1:0);
    assert.equal(reports.at(-1).type,'failed');
    assert.equal(reports.at(-1).cloud_outcome,variant==='uncertain'?'uncertain':'not_submitted');
    assert.doesNotMatch(reports.at(-1).failure,/do not leak/);
  }
});


test('Cloud provider terminal error remains distinguishable from a dropped observation',async()=>{
  const {opts,reports}=fixture();
  const taskId='01a25c04-9968-7fe0-8e10-aa2d59576a36';
  opts.adapter.submit=async input=>{await input.onSubmitted({taskId});return {taskId,state:'error'};};
  await runCloudAttempt(opts);
  assert.equal(reports.at(-1).cloud_outcome,'provider_failed');
  assert.equal(reports.at(-1).cloud_task_id,taskId);
});

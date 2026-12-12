import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { resolveReviewedTaskRepair } from './same-pull-verifier.mjs';

test('only the current independently passed continuation of the original Task can authorize the repair', async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE verifier_reviews (owner_id TEXT, namespace TEXT, repository TEXT, id TEXT, task_id TEXT, task_version INTEGER, attempt_id TEXT, revision TEXT, state TEXT, diagnostic_request_id TEXT, snapshot TEXT, report TEXT, updated_at INTEGER, policy_id TEXT, cancelled_at INTEGER)');
  const task_id='task_756d7521-f368-4c99-85f4-ac1695de52dc';
  const oldId='attempt_f89af2c7-8097-43b1-8590-25214dbe40ca';
  const attemptId='attempt_4bba11f0-eaac-4c12-8648-2362d9549b56';
  const reviewId='69c756a3-4f6c-4ed9-b617-2a6a480dfa9b';
  const session='01a2617f-9f6c-7b11-872f-524b80a34dd1', verifierSession='01a2617f-9f6c-7b11-872f-524b80a34dd2';
  const old='a'.repeat(40), repaired='b'.repeat(40), tree='c'.repeat(40);
  const application=['owner','live','Kgray44/Aetherwake'];
  const run={repository:application[2],task:{id:task_id,attempt_id:oldId},head_sha:old};
  const task={id:task_id,repository:run.repository,owner_acceptance:'not_reviewed'};
  const attempt={id:attemptId,state:'verifying',executor:'codex',session_id:session,spec_version:2,
    revision:old,candidate_revision:repaired,branch:'codex/aads-task-'+task_id.slice(5)};
  const engine={state:'verifying',spec_version:2,attempts:[
    {id:oldId,state:'checkpointed',candidate_revision:old,session_id:session,spec_version:2}, attempt]};
  const query=(sql,...params)=>({first:async()=>db.prepare(sql).get(...params)});
  const row={record:JSON.stringify(task),engine:JSON.stringify(engine),version:51};
  const args={query,scope:application,run,row,specVersion:2};
  const record=(version, diagnostic=null, useSession=verifierSession, owner=application[0], purpose, cancelledAt=null)=>
    db.prepare('INSERT INTO verifier_reviews VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(owner,...application.slice(1),
      reviewId,task_id,version,attemptId,repaired,'passed',diagnostic,
      JSON.stringify({base_revision:old,spec_version:2,revision:repaired,implementation_session:session,purpose}),
      JSON.stringify({outcome:'passed',tree,session_id:useSession}),Date.now(),null,cancelledAt);
  assert.equal(await resolveReviewedTaskRepair(args),null);
  record(50); record(51,'diagnostic'); record(51,null,verifierSession,'other-owner');
  assert.equal(await resolveReviewedTaskRepair(args),null);
  record(51,null,session);
  assert.equal(await resolveReviewedTaskRepair(args),null);
  record(51,null,verifierSession,application[0],'completion');
  record(51,null,verifierSession,application[0],'full',Date.now());
  assert.equal(await resolveReviewedTaskRepair(args),null);
  db.prepare('DELETE FROM verifier_reviews').run();
  record(51);
  const proof=await resolveReviewedTaskRepair(args);
  assert.equal(proof.review_id,reviewId);
  assert.equal(proof.id,attemptId.slice(8));
  assert.equal(proof.tree_sha,tree);
  assert.equal(await resolveReviewedTaskRepair({...args,run:{...run,head_sha:repaired}}),null);
  assert.equal(await resolveReviewedTaskRepair({...args,specVersion:1}),null);
  assert.equal(await resolveReviewedTaskRepair({...args,row:{...row,version:52}}),null);
});

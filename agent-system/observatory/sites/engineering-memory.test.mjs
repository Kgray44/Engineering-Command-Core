import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { sqliteBinding } from './sqlite-runtime.mjs';
import { engineeringMemoryOperation, searchEngineeringLessons, reconcileEngineeringLessons } from './engineering-memory.mjs';

const scope = {application_id:'fixture', owner:'alice', namespace:'live', repository:'fixture/repo'};
const now = Date.UTC(2026, 11, 10);
const criteria = [{id:'boot', status:'failed', finding:'Database bootstrap failed: connection refused', repair:'Start the database before opening the fixture'}];
const rev = x => x.repeat(40);
const request = (f, body, extra = {}) => engineeringMemoryOperation({db:f.db,scope,body,now,...extra});

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE proposals (owner_id,namespace, task_id,project_id)');
  sqlite.exec('CREATE TABLE verifier_reviews (owner_id, namespace, repository, id, task_id, attempt_id, revision, state, report, report_digest, snapshot, updated_at, cancelled_at)');
  sqlite.exec(readFileSync(new URL('./drizzle/0029_engineering_memory.sql', import.meta.url),'utf8'));
  const f = {db:sqliteBinding(sqlite)};
  sqlite.prepare('INSERT INTO proposals VALUES(?,?,?,?)').run(scope.owner,scope.namespace,'task_fixture','platform');
  f.addReview = (id, { state='repair-required', attempt='attempt_a', revision=rev('a'), tree=revision, time=now - 1000,
    previous=null, items=criteria } = {}) => sqlite.prepare('INSERT INTO verifier_reviews VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(scope.owner,scope.namespace,scope.repository,id,'task_fixture',attempt,revision,state,
      JSON.stringify({tree,criteria:items.map(item=>state==='passed'?{...item,status:'passed'}:item)}),'digest-' + id,
      JSON.stringify({previous_review_id:previous,spec_version:1}),time,null);
  return f;
}

test('independent repair evidence corroborates the resolution and leaves the cause uncertain', async t => {
  const f = fixture(t);
  f.addReview('failure');
  const proposed = (await request(f,{op:'propose_lesson',failure_review_id:'failure'})).body.lesson;
  assert.equal(proposed.status,'proposed');
  assert.equal((await searchEngineeringLessons({db:f.db,scope,query:'database',now})).lessons.length,0);
  f.addReview('unlinked_pass',{state:'passed',attempt:'attempt_b',revision:rev('b')});
  assert.equal((await request(f,{op:'review_lesson',id:proposed.id,expected_version:1,success_review_id:'unlinked_pass'})).status,409);
  f.addReview('pass',{state:'passed',attempt:'attempt_c',revision:rev('c'),previous:'failure',time:now});
  const corroborated = (await request(f,{op:'review_lesson',id:proposed.id,expected_version:1,success_review_id:'pass',
    applicability:{runtime:'node-22'}})).body.lesson;
  assert.equal(corroborated.status,'corroborated');
  assert.equal(corroborated.cause,null);
  assert.equal(corroborated.confidence,'resolution_observed');
  assert.deepEqual(corroborated.evidence.map(item=>item.id).sort(),['failure','pass']);
  assert.equal((await searchEngineeringLessons({db:f.db,scope,query:'database',match:{runtime:'node-23'},now})).lessons.length,0);
  const matching = await searchEngineeringLessons({db:f.db,scope,query:'database',match:{runtime:'node-22'},now});
  assert.equal(matching.lessons[0].id,proposed.id);
  const semantic=await searchEngineeringLessons({db:f.db,scope,query:'PostgreSQL',match:{runtime:'node-22'},now});
  assert.equal(semantic.lessons[0].id,proposed.id);
  assert.equal((await searchEngineeringLessons({db:f.db,scope,query:'database',now})).lessons.length,0);
});

test('verified outcomes reconcile idempotently and a later failed attempt is preserved as contradictory evidence', async t => {
  const f = fixture(t);
  f.addReview('failure');
  f.addReview('pass',{state:'passed',attempt:'attempt_b',revision:rev('b'),previous:'failure',time:now - 200});
  await reconcileEngineeringLessons({db:f.db,scope,now});
  await reconcileEngineeringLessons({db:f.db,scope,now});
  assert.equal((await searchEngineeringLessons({db:f.db,scope,query:'connection',now})).lessons.length,1);
  f.addReview('recurred',{attempt:'attempt_c',revision:rev('c'),time:now});
  await request(f,{op:'propose_lesson',failure_review_id:'recurred'});
  const result = await request(f,{op:'list_lessons'});
  assert.equal(result.body.lessons.length,1);
  assert.equal(result.body.lessons[0].contradictions[0].id,'recurred');
  assert.equal((await searchEngineeringLessons({db:f.db,scope,query:'connection',now})).lessons.length,0);
});

test('corrections add separate proposed interpretations and preserve historical proof',async t=>{
  const f=fixture(t);
  f.addReview('failure');
  const original=(await request(f,{op:'propose_lesson',failure_review_id:'failure'})).body.lesson;
  const correction=(await request(f,{op:'correct_lesson',id:original.id,expected_version:1,operation_id:'correction1',
    cause:'Unconfirmed startup ordering issue',resolution:'Check fixture startup dependencies before changing the suite'})).body.lesson;
  assert.notEqual(correction.id,original.id);
  assert.equal(correction.status,'proposed');
  assert.equal(correction.supersedes,original.id);
  assert.equal((await request(f,{op:'get_lesson',id:original.id})).body.lesson.cause,null);
  const superseded=await request(f,{op:'review_lesson',id:original.id,expected_version:1,replacement_id:correction.id});
  assert.equal(superseded.body.lesson.status,'superseded');
  assert.equal(superseded.body.lesson.superseded_by,correction.id);
  assert.equal(superseded.body.lesson.evidence[0].id,'failure');
});

test('owner review and retention changes are versioned; scope fences every read and write', async t => {
  const f = fixture(t);
  f.addReview('failure');
  const {id} = (await request(f,{op:'propose_lesson',failure_review_id:'failure'})).body.lesson;
  for (const external of [{application_id:'other'},{owner:'bob'},{repository:'fixture/elsewhere'},{namespace:'verification:other'}]) {
    const foreign = {scope:{...scope,...external}};
    assert.equal((await request(f,{op:'get_lesson',id},foreign)).status,404);
    assert.equal((await request(f,{op:'revoke_lesson',id,expected_version:1},foreign)).status,404);
  }
  assert.equal((await request(f,{op:'feedback',id,expected_version:1,rating:'helpful'})).status,200);
  const revoked = (await request(f,{op:'revoke_lesson',id,expected_version:1})).body.lesson;
  assert.equal(revoked.status,'revoked');
  assert.equal((await request(f,{op:'delete_lesson',id,expected_version:1})).status,409);
  const deleted = (await request(f,{op:'delete_lesson',id,expected_version:2})).body.lesson;
  assert.equal(deleted.status,'deleted');
  assert.deepEqual(deleted.evidence,[]);
  assert.equal(deleted.symptoms,undefined);
  assert.equal((await request(f,{op:'get_lesson',id})).body.lesson.signature,null);
  assert.equal((await request(f,{op:'propose_lesson',failure_review_id:'failure'})).status,410);
});

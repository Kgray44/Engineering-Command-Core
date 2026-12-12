import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {appendGenerationEvent} from './delivery-generation-store.mjs';
import {applyMigrations,sqliteBinding} from './sqlite-runtime.mjs';

test('compare-and-set append is durable; concurrent and stale appenders cannot both win',async t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  applyMigrations(sqlite);
  const owner='owner',namespace='live',repository='Owner/Project',integration_id=crypto.randomUUID(),task_id='task_'+crypto.randomUUID();
  const old='a'.repeat(40), candidate='b'.repeat(40), base='c'.repeat(40), tree='d'.repeat(40);
  sqlite.prepare('INSERT INTO integration_runs(owner_id,namespace,id,task_id,head_sha,state,version,updated_at,record,event) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(owner,namespace,integration_id,task_id,old,'blocked',11,'2026-12-11T00:00:00Z',
      JSON.stringify({repository,head_sha:old}),JSON.stringify({operation_id:crypto.randomUUID()}));
  const db=sqliteBinding(sqlite);
  const event={event_id:crypto.randomUUID(),generation_id:crypto.randomUUID(),kind:'advance_observed',number:1,
    integration_id,repository,task_id,head:old,base_stop:base,tree,spent:1};
  const row={db,owner,namespace,repository,integration_id,expected_version:11,expected_head:old};
  assert.equal((await appendGenerationEvent({...row,event,previous_event_id:null})).ordinal,1);
  const makeNew=()=>({event_id:crypto.randomUUID(),generation_id:crypto.randomUUID(),kind:'generation_opened',
    number:2,integration_id,repository,task_id,previous_head:old,base_stop:base,spent:2,prior_event_id:event.event_id});
  const opened=makeNew(), competing=makeNew();
  const results=await Promise.all([opened,competing].map(next=>appendGenerationEvent({...row,event:next,previous_event_id:event.event_id})));
  assert.equal(results.filter(Boolean).length,1);
  const previous=results[0]??results[1];
  const active=results[0]?opened:competing;
  assert.equal(previous.ordinal,2);
  const reserved={...active,kind:'advance_reserved',event_id:crypto.randomUUID(),opening_event_id:active.event_id,head:candidate,tree};
  assert.equal(await appendGenerationEvent({...row,event:reserved,namespace:'stage',previous_event_id:active.event_id}),null);
  assert.equal(await appendGenerationEvent({...row,event:reserved,expected_version:10,previous_event_id:active.event_id}),null);
  assert.equal(await appendGenerationEvent({...row,event:reserved,expected_head:candidate,previous_event_id:active.event_id}),null);
  assert.equal(await appendGenerationEvent({...row,event:reserved,previous_event_id:event.event_id}),null);
  assert.equal(await appendGenerationEvent({...row,event:{...reserved,generation_id:crypto.randomUUID()},previous_event_id:active.event_id}),null);
  assert.equal((await appendGenerationEvent({...row,event:reserved,previous_event_id:active.event_id})).ordinal,3);
  assert.equal(await appendGenerationEvent({...row,event:reserved,previous_event_id:active.event_id}),null);
  assert.throws(()=>sqlite.prepare('DELETE FROM delivery_generation_events WHERE ordinal=1').run(),/immutable/u);
  assert.throws(()=>sqlite.prepare('UPDATE delivery_generation_events SET record=? WHERE ordinal=1').run('{}'),/immutable/u);
  const rows=sqlite.prepare('SELECT record FROM delivery_generation_events ORDER BY ordinal').all().map(row=>JSON.parse(row.record));
  assert.deepEqual(rows,[event,active,reserved]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {deriveRunEvidence, mergeRunEvents, runElapsed} from './src/verifier-run-data.mjs';

const instant = second => new Date(Date.UTC(2026, 11, 10, 18, 0, second)).toISOString();
const event = (sequence, kind, payload = {}) => ({sequence, kind, recorded_at:instant(sequence), payload});

test('duplicate and out-of-order progress converges on the persisted objective and test disposition', () => {
  const started = event(2, 'objective_started', {criterion_id:'proof'});
  const command = event(3, 'command_started', {command_id:'test-1', suite:'Node test', criterion_id:'proof'});
  const events = mergeRunEvents([started], [event(4, 'command_completed', {command_id:'test-1', exit_code:1}), command, started]);
  assert.deepEqual(events.map(record => record.sequence), [2, 3, 4]);
  const run = {state:'active', criteria:[{id:'proof', description:'Restores focus', status:'pending'}]};
  const observed = deriveRunEvidence(run, events);
  assert.equal(observed.criteria[0].status, 'running');
  assert.equal(observed.tests[0].suite, 'Node test');
  assert.equal(observed.tests[0].duration_ms, 1_000);
  assert.equal(observed.tests[0].exit_code, 1);

  const final = deriveRunEvidence({
    ...run, state:'repair-required', outcome:'repair-required',
    criteria:[{id:'proof', status:'failed', finding:'Focus moved to the page header', repair:'Restore focus to the trigger'}],
  }, events);
  assert.equal(final.criteria[0].status, 'failed');
  assert.equal(final.findings[0].objective_id, 'proof');
  assert.equal(final.findings[0].summary, 'Focus moved to the page header');
  assert.equal(final.findings[0].blocking, undefined);
});

test('historical evidence has separate provenance and an unknown timing stays unknown', () => {
  const run = {state:'passed', criteria:[{id:'proof', status:'passed', evidence:[
    {type:'test', path:'results.json', detail:'Imported verifier evidence'},
  ]}]};
  const observed = deriveRunEvidence(run, []);
  assert.equal(observed.tests.length, 0);
  assert.equal(observed.evidence[0].objective_id, 'proof');
  assert.equal(runElapsed(run, Date.parse(instant(20))), null);
  assert.equal(runElapsed({state:'interrupted',started_at:instant(5)}, Date.parse(instant(20))), null);
  assert.equal(runElapsed({state:'active',started_at:instant(5)}, Date.parse(instant(20))),15_000);
  assert.equal(runElapsed({state:'passed',started_at:instant(5),completed_at:instant(10)}, Date.parse(instant(20))),5_000);
});

test('measured command duration and actual zero test counts survive the projection', () => {
  const counts = {total:3, passed:3, failed:0, skipped:0, cancelled:0, todo:0, suites:1};
  const events = [
    event(4, 'command_started', {command_id:'test-2', suite:'node_test'}),
    event(5, 'command_completed', {command_id:'test-2', duration_ms:170, exit_code:0, counts}),
  ];
  const result = deriveRunEvidence({state:'passed', tests:[]}, events).tests[0];
  assert.equal(result.duration_ms, 170);
  assert.equal(result.exit_code, 0);
  assert.deepEqual(result.counts, counts);
});

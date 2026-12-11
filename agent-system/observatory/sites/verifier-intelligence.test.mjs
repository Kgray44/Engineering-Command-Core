import assert from 'node:assert/strict';
import test from 'node:test';
import * as domain from './verifier-intelligence-data.mjs';

const scope = {applicationId:'voyagewright', repository:'Example/Game', owner:'owner', namespace:'live'};
const evidence = {type:'test', path:'receipt/tests', detail:'Test receipt'};
const requirement = (id, status, description = id) => ({id, description, status, evidence:[evidence]});
const finding = (id, objective_id = id, status = 'failed') =>
  ({id, objective_id, status, severity:'high', summary:'Visible item clips', evidence:[evidence]});
const run = (id, extension = {}) => ({id, repository:scope.repository, task_id:'task-1',
  attempt_id:'attempt-1', revision:'a'.repeat(40), tree:'b'.repeat(40), report_digest:'c'.repeat(64),
  current:true, state:'repair-required', outcome:'repair-required', spec_version:1, criteria:[requirement('layout','failed')],
  findings:[finding('layout')], tests:[], evidence:[], ...extension});

test('a missing finding requires a linked, compatible independent pass to count as resolved', () => {
  const before = run('before');
  const missing = run('after',{findings:[], criteria:[requirement('other','passed')]});
  assert.equal(domain.compareVerificationRuns(before, missing).findings[0].change, 'not-reproduced');
  const passed = run('after',{findings:[], criteria:[requirement('layout','passed')],
    prior_review_id:'before', outcome:'passed', state:'passed'});
  assert.equal(domain.compareVerificationRuns(before, passed).findings[0].change, 'resolved');
  for (const change of [{diagnostic:true},{prior_review_id:'other'},{report_digest:null},
    {criteria:[requirement('layout','passed','Changed criterion')]}]) {
    assert.notEqual(domain.compareVerificationRuns(before, {...passed,...change}).findings[0].change, 'resolved');
  }
});

test('comparison keeps candidate, new failure, evidence and measured durations distinct', () => {
  const before = run('before',{tests:[{id:'lint',suite:'lint',status:'failed',duration_ms:40}]});
  const after = run('after',{revision:'d'.repeat(40),
    criteria:[requirement('layout','failed'), requirement('header','failed')],
    findings:[finding('layout'), finding('header')], tests:[{id:'lint',suite:'lint',status:'failed',duration_ms:50}]});
  const delta = domain.compareVerificationRuns(before, after);
  assert.equal(delta.sameCandidate, false);
  assert.deepEqual(delta.findings.map(item=>item.change), ['new-finding','persisting']);
  assert.deepEqual(delta.tests.map(item=>[item.before.duration_ms,item.after.duration_ms]), [[40,50]]);
  assert.equal(domain.compareVerificationRuns(before,{...after,task_id:'foreign'}).compatible,false);
});

test('coverage and grouping preserve original severities, unknowns and immutable evidence', () => {
  const review = run('run',{criteria:[requirement('layout','failed'),requirement('mobile','blocked'),
    {...requirement('tablet','unverified'),evidence:[]}], findings:[finding('layout'),finding('second','layout')]});
  const stored = structuredClone(review);
  const coverage = domain.verificationCoverage(review);
  assert.deepEqual(coverage.failed,['layout']);
  assert.deepEqual(coverage.blocked,['mobile']);
  assert.deepEqual(coverage.unexercised,['tablet']);
  const groups = domain.groupFindings(review.findings);
  assert.deepEqual(groups[0].findings,review.findings);
  assert.deepEqual(domain.groupFindings([finding('a'),finding('b')]).map(i=>i.findings.length),[1,1]);
  assert.deepEqual(review,stored);
});

test('completion only credits canonical, exact-revision delivery and owner facts', () => {
  const review = run('run',{outcome:'passed'});
  const state = {task:{owner_acceptance:'accepted'},engine:{state:'completed',accepted_at:'2026-12-10',
    attempts:[{id:'attempt-1',candidate_revision:review.revision,state:'completed'}]},deliveries:[
    {id:'wrong',task_attempt_id:'attempt-1',head_sha:'d'.repeat(40),state:'deployed',pr_number:50},
    {id:'exact',task_attempt_id:'attempt-1',head_sha:review.revision,state:'merged',pr_number:51,
      evidence:{merged_sha:'f'.repeat(40),merged_at:'2026-12-10'},landed_ci:{state:'pending'}},
  ]};
  const recap = domain.completionFacts(review,state);
  assert.equal(recap.delivery.pr_number,51);
  assert.equal(recap.delivery.merge.revision,'f'.repeat(40));
  assert.equal(recap.delivery.deployment,null);
  assert.equal(recap.ownerAcceptance.state,'accepted');
  assert.equal(domain.completionFacts({...review,current:false},state).ownerAcceptance.state,'accepted');
  state.engine.attempts.push({id:'attempt-2',candidate_revision:'0'.repeat(40)});
  assert.equal(domain.completionFacts(review,state).ownerAcceptance.state,'unavailable');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { activityHref, parseActivityHref } from './src/github-activity.mjs';
import { buildEngineeringAnalytics } from './src/engineering-analytics.mjs';
import { analyticsScope, indexRepositoryTaskReferences, tasksForActivity, workflowWindow } from './src/operations-evidence.mjs';

test('operational routes retain legacy paths and safely round-trip inspection links', () => {
  assert.deepEqual(parseActivityHref('#ci-runs/53'), { kind: 'runs', id: 53 });
  assert.deepEqual(parseActivityHref(activityHref('runs', 53, {job: 728})), { kind: 'runs', id: 53, job: 728 });
  assert.deepEqual(parseActivityHref(activityHref('pulls', 7, {section:'reviews'})), { kind:'pulls', id:7, section:'reviews' });
  assert.equal(parseActivityHref('#ci-runs/53?job=9007199254740993'), null);
  assert.equal(parseActivityHref('#ci-runs?job=8'), null);
  assert.equal(parseActivityHref('#pull-requests/7?section=reviews?other'), null);
});

test('timing axis preserves incomplete jobs and never infers retry queue durations', () => {
  const observation = {
    attempt: 2, created_at: '2026-12-01T10:00:00Z', started_at: '2026-12-01T10:01:00Z',
    jobs: [{id:9, started_at:'2026-12-01T10:02:00Z', completed_at:'2026-12-01T10:03:00Z'},
      {id:10, started_at:'2026-12-01T10:02:30Z'}, {id:11}],
  };
  const window = workflowWindow(observation);
  assert.equal(window.queueMs, null);
  assert.equal(window.from, Date.parse(observation.started_at));
  assert.equal(window.to, Date.parse(observation.jobs[0].completed_at));
  assert.deepEqual(window.jobs.map(job=>[job.id,job.end]), [[9,window.to],[10,null]]);
  assert.equal(workflowWindow({...observation,attempt:1}).queueMs, 60_000);
  assert.equal(workflowWindow({}).from, null);
});

test('project cohort follows registered Tasks and exact, repository-scoped references', () => {
  const repository = 'fixture/ecc';
  const uri = 'https://github.com/' + repository + '/pull/74';
  const now = Date.parse('2026-12-10T22:00:00Z');
  const tasks = [
    {record_type:'task',id:'inside',repository,created_at:'2026-12-04T00:00:00Z'},
    {record_type:'task',id:'outside',repository,created_at:'2026-12-03T23:59:59Z'},
    {record_type:'task',id:'different',repository:'other/ecc',created_at:'2026-12-10T01:00:00Z'},
  ];
  const records = [...tasks,{record_type:'attempt',id:'attempt-1',task_id:'inside'}];
  const summaries = new Map(tasks.map(task=>[task.id, {project_id:'project',lifecycle:{links:[{uri}]}}]));
  const links = indexRepositoryTaskReferences(tasks,summaries,records,repository);
  assert.deepEqual(tasksForActivity(links,'runs',91,[74]).map(task=>task.id),['inside','outside']);
  const scope = analyticsScope({
    records, events:[{task_id:'inside'},{task_id:'outside'}], execution:{session_bindings:[{task_id:'inside'},{task_id:'outside'}]},
    github:{pulls:{status:'available',items:[{number:74,created_at:'2026-12-01T00:00:00Z',merged_at:'2026-12-08T01:00:00Z'}]}},
    summaries, projectId:'project', dayCount:7, now, repository,
  });
  assert.deepEqual(scope.tasks.map(task=>task.id),['inside','different']);
  assert.deepEqual(scope.records.map(record=>record.id), ['inside','different','attempt-1']);
  assert.deepEqual(scope.events.map(row=>row.task_id),['inside']);
  assert.equal(scope.github.pulls.items.length,1);
  const data = buildEngineeringAnalytics({records:scope.records,github:scope.github,now,daysInTrend:7});
  assert.equal(data.days[0].date,'2026-12-04');
  assert.equal(data.days.length,7);
  assert.equal(data.pulls.mergedInWindow,1);
});

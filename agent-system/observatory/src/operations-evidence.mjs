import { activityHref, activityId, taskActivityHref } from './github-activity.mjs';

export function indexRepositoryTaskReferences(tasks, summaries, records, repository) {
  const byTask = new Map(tasks.map(task => [task.id, task]));
  const keyed = new Map();
  const add = (task, reference) => {
    const repo = repository ?? task?.repository;
    if (!task || !repo || typeof repo !== 'string'|| task.repository?.toLowerCase() !== repo.toLowerCase()) return;
    const href = taskActivityHref(reference?.uri, repo);
    if (!href) return;
    const related = keyed.get(href) ?? new Map();
    related.set(task.id, task);
    keyed.set(href, related);
  };
  for (const task of tasks) {
    const lifecycle = summaries?.get(task.id)?.lifecycle;
    for (const reference of lifecycle?.links ?? []) add(task, reference);
    for (const reference of lifecycle?.evidence ?? []) add(task, reference);
  }
  for (const record of records ?? []) {
    if (record.record_type === 'evidence' && record.repository === byTask.get(record.task_id)?.repository) {
      add(byTask.get(record.task_id), record.artifact);
    }
  }
  return keyed;
}

export function tasksForActivity(index, kind, id, pullRequests = []) {
  const related = new Map(index.get(activityHref(kind, id)));
  if (kind === 'runs') {
    for (const pull of pullRequests ?? []) {
      for (const [key, task] of index.get(activityHref('pulls', pull.number ?? pull)) ?? []) related.set(key, task);
    }
  }
  return [...related.values()];
}

export function ciRunLinksForPull(runs, pull) {
  return (runs ?? []).filter(run => run.pull_requests?.some(value => (value.number ?? value) === pull.number) &&
    run.revision && run.revision === pull.head?.sha && activityId('runs', run));
}

export function workflowWindow(detail) {
  const parse = value => typeof value === 'string' ? Date.parse(value) : NaN;
  const queueFrom = parse(detail.created_at);
  const runStart = parse(detail.started_at);
  const jobs = (detail.jobs ?? []).map(job => {
    const start = parse(job.started_at);
    const end = parse(job.completed_at);
    return { id: job.id, start, end: end >= start ? end : null };
  }).filter(job => Number.isFinite(job.start));
  const from = Math.min(...[runStart, ...jobs.map(job => job.start)].filter(Number.isFinite));
  const to = Math.max(...jobs.map(job => job.end ?? job.start), from);
  return {
    from: Number.isFinite(from) ? from : null,
    to: Number.isFinite(to) ? to : null,
    queueMs: detail.attempt === 1 && runStart >= queueFrom ? runStart - queueFrom : null,
    jobs,
  };
}

const DAY_MS = 86400000;

export function analyticsScope({ records, events, execution, github, summaries, projectId, dayCount, now, repository }) {
  const earliest = (Math.floor(now / DAY_MS) + 1 - dayCount) * DAY_MS;
  const within = value => {
    if (!dayCount) return true;
    const time = typeof value === 'string' ? Date.parse(value) : NaN;
    return time >= earliest && time <= now;
  };
  const allTasks = (records ?? []).filter(row => row.record_type === 'task');
  const tasks = allTasks.filter(task => (!projectId || summaries?.get(task.id)?.project_id === projectId) && within(task.created_at));
  if (!projectId && !dayCount) return {
    tasks, records, events, sessionBindings: execution?.session_bindings, github, within, taskIds: null,
  };

  const taskIds = new Set(tasks.map(task => task.id));
  const scopedRecords = records?.filter(row => taskIds.has(row.record_type === 'task' ? row.id : row.task_id));
  const matching = indexRepositoryTaskReferences(tasks, summaries, scopedRecords, repository);
  const allowedPull = pull => !projectId || matching.has(activityHref('pulls', activityId('pulls', pull)));
  const allowedRun = run => !projectId || tasksForActivity(matching, 'runs', activityId('runs', run), run.pull_requests).length > 0;
  const filterGroup = (group, check) => group ? { ...group, items: group.items?.filter(check) } : undefined;
  return {
    tasks,
    records: scopedRecords,
    events: events?.filter(row => taskIds.has(row.task_id)),
    sessionBindings: execution?.session_bindings?.filter(row => taskIds.has(row.task_id)),
    github: github && { ...github,
      pulls: filterGroup(github.pulls, pull => allowedPull(pull) && (within(pull.created_at) || within(pull.merged_at))),
      ci: filterGroup(github.ci, run => allowedRun(run) && within(run.created_at)),
    },
    within,
    taskIds,
  };
}

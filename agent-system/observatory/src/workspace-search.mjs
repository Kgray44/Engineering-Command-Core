import { activityHref, activityId, activityState } from './github-activity.mjs';
import { taskEvidenceHref, taskHref } from './task-workspace.mjs';

export function workspaceSearchIndex({ destinations, tasks, summaries, catalog, github, evidence, repository }) {
  const projects = new Map((catalog?.projects ?? []).map(project => [project.id, project]));
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const entries = [];
  const add = (kind, id, title, href, parts = []) => {
    if (!title || !href) return;
    entries.push({
      key: kind + ':' + id, kind, id: String(id), title, href,
      context: [...new Set(parts.filter(Boolean).map(String))].join(' · '),
    });
  };
  for (const [id, label, href] of destinations) add('Go to', id, label, href);
  for (const project of projects.values()) {
    const parent = projects.get(project.parent_project_id);
    add(parent ? 'Subproject' : 'Project', project.id, project.name, '#projects/' + project.id,
      [parent?.name, project.status, project.repositories?.join(', ')]);
  }
  for (const category of catalog?.categories ?? []) {
    add('Category', category.id, category.name, '#projects?category=' + encodeURIComponent(category.id));
  }
  for (const task of tasks) {
    const project = projects.get(summaries.get(task.id)?.project_id);
    add('Task', task.id, task.title, taskHref(task.id), [project?.name, task.repository || repository, task.state, task.id]);
  }
  for (const item of evidence) {
    const task = taskById.get(item.task_id);
    if (!task) continue;
    add(item.artifact?.kind === 'report' || item.kind === 'report' ? 'Report' : 'Evidence',
      item.id, item.title ?? item.id, taskEvidenceHref(task.id, item.id),
      [task.title, item.kind, item.result, item.criterion_id, item.attempt_id, item.revision]);
  }
  for (const [kind, group] of [['pulls', github?.pulls], ['runs', github?.ci]]) {
    for (const item of group?.items ?? []) {
      const id = activityId(kind, item);
      if (!id) continue;
      const href = activityHref(kind, id);
      const sourcedName = item.title || item.label;
      const ref = item.head_ref || item.branch;
      add(kind === 'pulls' ? 'Pull request' : 'CI run', id, item.title || item.label, href,
        [repository, '#' + id, item.workflow, ref, item.revision, activityState(kind, item)]);
      if (ref) add('Branch', kind + ':' + id, ref, href, [repository, sourcedName, '#' + id]);
      if (/^[a-f\d]{40}$/i.test(item.revision ?? '') && repository) {
        const query = kind === 'pulls' ? '?pr=' + id : '';
        add('Commit', item.revision + query, item.revision, '#commits/' + item.revision + query,
          [repository, sourcedName]);
      }
    }
  }
  if (/^[a-f\d]{40}$/i.test(github?.main?.revision ?? '') && repository) {
    add('Commit', github.main.revision, github.main.revision, '#commits/' + github.main.revision, [repository, 'main']);
  }
  return [...new Map(entries.map(entry => [entry.key, entry])).values()];
}

export function searchWorkspace(entries, query, limit = 18) {
  const search = query.trim().toLowerCase();
  if (!search) return entries.filter(entry => entry.kind === 'Go to').slice(0, limit);
  const words = search.split(/\s+/);
  return entries.map(entry => {
    const title = entry.title.toLowerCase();
    const identifier = entry.id.toLowerCase();
    const text = [title, identifier, entry.kind.toLowerCase(), entry.context.toLowerCase()].join(' ');
    if (!words.every(word => text.includes(word))) return null;
    const score = identifier === search || '#' + identifier === search ? 0
      : title === search ? 1 : title.startsWith(search) ? 2
        : words.every(word => title.includes(word)) ? 3 : 4;
    return { entry, score };
  }).filter(Boolean).sort((a, b) => a.score - b.score).slice(0, limit).map(result => result.entry);
}

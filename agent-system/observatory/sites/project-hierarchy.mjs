import { uuid } from './application-config.mjs';
import { storedCategoryProjectId } from '../src/workspace-icon-manifest.mjs';

const isId = value => typeof value === 'string' && uuid.test(value);
const nullableId = value => value === null || isId(value);
const success = (body, status = 200) => ({ status, body });
const fail = (status, error) => success({ error }, status);
const hexColor = /^#[a-f\d]{6}$/i;
const categoryColumns = 'id, name, description, icon, color, position, version';
const projectScope = "owner_id = ? AND namespace = ? AND json_extract(metadata, '$.parent_project_id') IS ? AND json_extract(metadata, '$.category_id') IS ?";
export const hierarchyError = error => String(error?.message).includes('Invalid project hierarchy');

export async function readProjectCategories(db, owner, namespace) {
  const { results } = await db.prepare('SELECT ' + categoryColumns +
    ' FROM project_categories WHERE owner_id = ? AND namespace = ? ORDER BY position, id').bind(owner, namespace).all();
  return results;
}

function cleanCategory(fields, previous = {}) {
  if (!fields || Array.isArray(fields) || typeof fields !== 'object') throw Error('Category fields required');
  const value = { name: previous.name, description: previous.description ?? '', icon: previous.icon ?? '', color: previous.color ?? '' };
  const limits = { name: 100, description: 2000, icon: 16, color: 7 };
  for (const [key, content] of Object.entries(fields)) {
    if (!Object.hasOwn(limits, key) || typeof content !== 'string' || (content.length > limits[key] && !(key==='icon' && storedCategoryProjectId(content)))) throw Error('Invalid category field: ' + key);
    value[key] = content.trim().normalize('NFC');
    if (key !== 'description' && /\p{Cc}/u.test(value[key])) throw Error('Invalid category field: ' + key);
  }
  if (!value.name || (value.color && !hexColor.test(value.color))) throw Error('Category needs a name and a valid optional #RRGGBB color');
  return value;
}

export async function hierarchyOperation({ db, owner, namespace, body }) {
  if (!['category_create', 'category_update', 'category_reorder', 'project_reorder'].includes(body.op)) return null;
  if (body.op === 'category_create' || body.op === 'category_update') {
    const create = body.op === 'category_create';
    if (!isId(body.id)) return fail(400, 'Invalid category ID');
    if (!create && (!Number.isSafeInteger(body.expected_version) || body.expected_version < 1)) return fail(400, 'Expected category version required');
    const current = await db.prepare('SELECT ' + categoryColumns + ' FROM project_categories WHERE owner_id = ? AND namespace = ? AND id = ?')
      .bind(owner, namespace, body.id).first();
    if (!create && !current) return fail(404, 'Category not found');
    let fields;
    try { fields = cleanCategory(body.fields, create ? undefined : current); }
    catch (error) { return fail(400, error.message); }
    const { name, description, icon, color } = fields;
    if (create && current) {
      return Object.entries(fields).every(([key, value]) => value === current[key])
        ? success({ category: current }) : fail(409, 'Category identity already used');
    }
    try {
      const row = create
        ? await db.prepare('INSERT INTO project_categories (owner_id, namespace, id, name, name_key, description, icon, color, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING ' + categoryColumns)
          .bind(owner, namespace, body.id, name, name.toLowerCase(), description, icon, color, Date.now()).first()
        : await db.prepare('UPDATE project_categories SET name = ?, name_key = ?, description = ?, icon = ?, color = ?, version = version + 1 WHERE owner_id = ? AND namespace = ? AND id = ? AND version = ? RETURNING ' + categoryColumns)
          .bind(name, name.toLowerCase(), description, icon, color, owner, namespace, body.id, body.expected_version).first();
      return row ? success({ category: row }, create ? 201 : 200) : fail(409, 'Category name, identity, or version changed');
    } catch (error) {
      if (String(error?.message).includes('UNIQUE constraint failed')) return fail(409, 'Category name already used');
      throw error;
    }
  }

  const categories = body.op === 'category_reorder';
  const ids = categories ? body.category_ids : body.project_ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every(isId) || new Set(ids).size !== ids.length) {
    return fail(400, 'Provide the complete ordered list of unique IDs');
  }
  const parent = body.parent_project_id ?? null;
  const category = body.category_id ?? null;
  if (!categories && (!nullableId(parent) || !nullableId(category) || (parent && category))) return fail(400, 'Invalid reorder scope');

  // Verify exact scope membership in the write; concurrent moves invalidate the entire reorder.
  const table = categories ? 'project_categories' : 'projects';
  const where = categories ? 'owner_id = ? AND namespace = ?' : projectScope;
  const scoped = categories ? [owner, namespace] : [owner, namespace, parent, category];
  const order = '(SELECT key FROM requested WHERE value = ' + table + '.id)';
  const set = categories ? 'position = ' + order : "metadata = json_set(metadata, '$.position', " + order + '), updated_at = ?';
  const { results } = await db.prepare(
    'WITH requested AS (SELECT key, value FROM json_each(?)) ' +
    'UPDATE ' + table + ' SET ' + set + ', version = version + 1 ' +
    'WHERE ' + where + ' AND id IN (SELECT value FROM requested) ' +
    'AND (SELECT COUNT(*) FROM ' + table + ' WHERE ' + where + ') = (SELECT COUNT(*) FROM requested) ' +
    'AND (SELECT COUNT(*) FROM ' + table + ' WHERE ' + where + ' AND id IN (SELECT value FROM requested)) = (SELECT COUNT(*) FROM requested) RETURNING id'
  ).bind(JSON.stringify(ids), ...(categories ? [] : [new Date().toISOString()]), ...scoped, ...scoped, ...scoped).all();
  return results.length === ids.length ? success({ ordered: true }) : fail(409, 'Reorder scope changed. Reload before retrying.');
}

const progressKeys = {
  projects: ['total', 'planned', 'active', 'paused', 'archived'],
  tasks: ['total', 'active', 'blocked', 'ready', 'verifying', 'failed', 'completed', 'accepted'],
  milestones: ['total', 'accepted'],
  integrations: ['tracked', 'merged', 'deployed'],
};
const emptyProgress = () => Object.fromEntries(Object.entries(progressKeys).map(([group, keys]) =>
  [group, Object.fromEntries(keys.map(key => [key, 0]))]));
const addProgress = (into, source) => {
  for (const [group, keys] of Object.entries(progressKeys)) for (const key of keys) {
    into[group][key] += source[group]?.[key] ?? 0;
  }
};

export function projectHierarchy(projects, categories, directProgress) {
  const byId = new Map(projects.map(project => [project.id, project]));
  const groups = new Map(categories.map(category => [category.id, { ...category, progress: emptyProgress() }]));
  const totals = new Map();
  const childCounts = new Map();
  const direct = new Map();
  for (const project of projects) {
    const progress = directProgress(project);
    direct.set(project.id, progress);
    const aggregate = emptyProgress();
    addProgress(aggregate, progress);
    aggregate.projects.total = 1;
    aggregate.projects[project.status] = 1;
    totals.set(project.id, aggregate);
    const parent = project.parent_project_id;
    if (parent) childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1);
  }
  const queue = projects.filter(project => !childCounts.get(project.id));
  for (let index = 0; index < queue.length; index++) {
    const project = queue[index];
    const aggregate = totals.get(project.id);
    const parent = byId.get(project.parent_project_id);
    if (parent) {
      addProgress(totals.get(parent.id), aggregate);
      const remaining = childCounts.get(parent.id) - 1;
      childCounts.set(parent.id, remaining);
      if (remaining === 0) queue.push(parent);
    } else if (groups.has(project.category_id)) {
      addProgress(groups.get(project.category_id).progress, aggregate);
    }
  }
  const breadcrumbs = project => {
    const path = [];
    const seen = new Set([project.id]);
    for (let parent = byId.get(project.parent_project_id); parent && !seen.has(parent.id); parent = byId.get(parent.parent_project_id)) {
      seen.add(parent.id);
      path.push({ id: parent.id, name: parent.name });
    }
    return path.reverse();
  };
  return {
    categories: [...groups.values()],
    project: row => ({ ...row, progress: direct.get(row.id), aggregate_progress: totals.get(row.id) }),
    breadcrumbs,
    effectiveCategory: row => byId.get(breadcrumbs(row)[0]?.id)?.category_id ?? row.category_id,
  };
}

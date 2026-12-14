const routes = { pulls: 'pull-requests', runs: 'ci-runs' };
const pullSections = new Set(['changes', 'reviews', 'work', 'identity']);
const positive = value => Number.isSafeInteger(value) && value > 0;

export function activityId(kind, item) {
  const candidate = kind === 'pulls' ? item.number : item.id;
  if (Number.isSafeInteger(candidate) && candidate > 0) return candidate;
  // Older shared snapshots included the canonical URL but no numeric field.
  const route = kind === 'pulls' ? 'pull' : 'actions/runs';
  const prefix = 'https://github.com/Kgray44/Aetherwake/' + route + '/';
  const raw = typeof item.url === 'string' && item.url.startsWith(prefix) ? item.url.slice(prefix.length) : '';
  const id = /^\d+$/.test(raw) ? Number(raw) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function activityHref(kind, id, { job, section } = {}) {
  if (!Object.hasOwn(routes, kind)) return '#';
  const path = '#' + routes[kind] + (id ? '/' + id : '');
  if (id && kind === 'runs' && positive(job)) return path + '?job=' + job;
  if (id && kind === 'pulls' && pullSections.has(section)) return path + '?section=' + section;
  return path;
}

export function parseActivityHref(hash) {
  const [path, query] = hash.split('?');
  const matched = /^#(pull-requests|ci-runs)(?:\/([1-9]\d*))?$/.exec(path);
  if (!matched) return null;
  const id = matched[2] ? Number(matched[2]) : null;
  if (id !== null && !positive(id)) return null;
  const kind = matched[1] === routes.pulls ? 'pulls' : 'runs';
  if (hash === path) return { kind, id };
  if (!id || hash !== path + '?' + query) return null;
  const job = kind === 'runs' ? /^job=([1-9]\d*)$/.exec(query)?.[1] : null;
  if (positive(Number(job))) return { kind, id, job: Number(job) };
  const section = kind === 'pulls' && query.startsWith('section=') && query.slice(8);
  return pullSections.has(section) ? { kind, id, section } : null;
}

export function githubItemHref(kind, id, repository = 'Kgray44/Aetherwake') {
  return 'https://github.com/' + repository + '/' + (kind === 'pulls' ? 'pull/' : 'actions/runs/') + id;
}

export function newestActivity(kind, items) {
  const date = item => {
    const value = Date.parse(item.created_at);
    return Number.isFinite(value) ? value : -Infinity;
  };
  return [...items].sort((a, b) =>
    (date(b) - date(a)) || ((activityId(kind, b) ?? 0) - (activityId(kind, a) ?? 0)));
}

export function activityState(kind, row) {
  if (kind === 'pulls') return row.merged === true || row.merged_at ? 'merged' : row.state;
  return row.conclusion || row.status || row.state;
}

export function activityGroup(kind, row) {
  return kind === 'pulls' ? row.base_ref : (row.workflow || row.label);
}

export function searchActivity(kind, items, { query = '', state = '', group = '', oldest = false, sort = '', trigger = '', review = 'any' } = {}) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const selected = items.filter(item => {
    if (state && activityState(kind, item) !== state) return false;
    if (kind === 'pulls' && review !== 'any' && pullReviewRequestStatus(item) !== review) return false;
    if (group && activityGroup(kind, item) !== group) return false;
    if (trigger && item.event !== trigger) return false;
    const contents = [activityId(kind, item), item.label, item.title, item.author, item.head_ref,
      item.base_ref, item.branch, item.workflow, item.event, activityState(kind, item), item.revision,
      item.run_number, ...(item.pull_requests ?? []).map(value => '#' + (value.number ?? value))].join(' ').toLowerCase();
    return terms.every(term => contents.includes(term));
  });
  if(kind==='pulls'&&sort==='updated') {
    const updated=item=>{
      const updated=Date.parse(item.updated_at), created=Date.parse(item.created_at);
      return Number.isFinite(updated)?updated:Number.isFinite(created)?created:-Infinity;
    };
    return newestActivity(kind, selected).sort((a,b)=>updated(b)-updated(a));
  }
  const ordered = newestActivity(kind, selected);
  return (kind==='pulls'&&sort ? sort==='oldest' : oldest) ? ordered.reverse() : ordered;
}

export function pullRepositoryTotals(group) {
  const totals = group?.totals;
  if (!['available', 'stale'].includes(totals?.status)) return null;
  const { total, open, merged, closed } = totals;
  if (![total, open, merged, closed].every(value => Number.isSafeInteger(value) && value >= 0) ||
      open + merged + closed !== total) return null;
  return { total, open, merged, closed, observedAt: totals.observed_at,
    stale: group.status === 'stale' || totals.status === 'stale' };
}

export function runRepositoryTotal(group) {
  const total = group?.repository_total;
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

export function taskActivityHref(uri, repository = 'Kgray44/Aetherwake') {
  if (typeof uri !== 'string') return null;
  let url;
  try { url = new URL(uri); } catch { return null; }
  if (url.origin !== 'https://github.com' || url.username || url.password) return null;
  const prefix = '/' + repository + '/';
  if (!url.pathname.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const path = url.pathname.slice(prefix.length);
  const pull = /^pull\/([1-9]\d*)(?:\/(?:files|commits|checks))?\/?$/i.exec(path);
  const run = /^actions\/runs\/([1-9]\d*)(?:\/(?:job|attempts)\/[1-9]\d*)?\/?$/i.exec(path);
  const id = Number(pull?.[1] ?? run?.[1]);
  return Number.isSafeInteger(id) ? activityHref(pull ? 'pulls' : 'runs', id) : null;
}

export function pullReviewRequestStatus(pull) {
  const state = activityState('pulls', pull);
  if (pull.draft === true || state === 'closed' || state === 'merged') return 'not_applicable';
  if (state !== 'open' || pull.draft !== false ||
      !Number.isSafeInteger(pull.requested_review_count) || pull.requested_review_count < 0) return 'unknown';
  return pull.requested_review_count > 0 ? 'requested' : 'none';
}

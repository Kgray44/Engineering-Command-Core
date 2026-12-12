const validDates = new Set(['day', 'week', 'month', 'all', 'custom']);

export const dates = [
  ['day', 'Last 24 hours'], ['week', 'Last 7 days'], ['month', 'Last 30 days'],
  ['all', 'All time'], ['custom', 'Custom range'],
];

export const outcomes = [
  ['passed', 'Passed'], ['failed', 'Failed'], ['repair_required', 'Repair required'], ['rejected', 'Rejected'],
  ['blocked', 'Blocked'], ['interrupted', 'Interrupted'], ['cancelled', 'Cancelled'],
  ['inconclusive', 'Inconclusive'], ['superseded', 'Superseded'],
];

const statuses = Object.fromEntries([
  ...outcomes, ['active', 'Running'], ['running', 'Running'], ['verifying', 'Running'],
  ['queued', 'Queued'], ['scheduled', 'Scheduled'], ['externally_blocked', 'Externally blocked'],
  ['waiting_for_storage', 'Waiting for checkout space'], ['storage_wait', 'Waiting for checkout space'],
  ['report_pending', 'Report pending'], ['worker_stopped_reporting', 'Worker stopped reporting · no verdict recorded'],
]);

const tones = {
  passed: 'passed', active: 'running', running: 'running', verifying: 'running',
  repair_required: 'failed', rejected: 'rejected', failed: 'failed',
  externally_blocked: 'blocked', blocked: 'blocked', interrupted: 'blocked', queued: 'proposed', scheduled: 'proposed',
  waiting_for_storage: 'blocked', storage_wait: 'blocked', report_pending: 'proposed', worker_stopped_reporting: 'blocked',
};

export const triggerOptions = [
  ['manual', 'Manual'], ['automatic', 'Automatic'], ['reverification', 'Repair reverification'],
  ['diagnostic', 'Diagnostic'],
];

export const defaultDashboardFilters = {
  range: 'all', start: '', end: '', project_id: '', subproject_id: '',
  q: '', state: '', trigger: '', severity: '', worker: '', sort: 'newest', page: 1,
};

export function readDashboardFilters(taskId) {
  try {
    const saved = JSON.parse(sessionStorage.getItem('ecc.verifier.filters:' + (taskId ?? 'all'))) ?? {};
    const result = { ...defaultDashboardFilters };
    for (const key of Object.keys(result)) {
      if (typeof saved[key] === typeof result[key]) result[key] = saved[key];
    }
    if (!validDates.has(result.range)) result.range = 'all';
    if (!Number.isSafeInteger(result.page) || result.page < 1) result.page = 1;
    return result;
  } catch {
    return { ...defaultDashboardFilters };
  }
}

export function rememberDashboardFilters(taskId, filters) {
  try {
    sessionStorage.setItem('ecc.verifier.filters:' + (taskId ?? 'all'), JSON.stringify(filters));
  } catch {
    // Browsing without session storage still supports all filters within the dashboard.
  }
}

export function dateWindow(filters, now) {
  const hours = { day: 24, week: 24 * 7, month: 24 * 30 }[filters.range];
  if (hours) return { from: now - hours * 3_600_000 };
  if (filters.range !== 'custom') return {};
  if (!filters.start || !filters.end) return null;
  const from = new Date(filters.start + 'T00:00:00').valueOf();
  const end = new Date(filters.end + 'T00:00:00');
  const to = end.setDate(end.getDate() + 1) - 1;
  return Number.isFinite(from) && Number.isFinite(to) && from < to ? { from, to } : null;
}

export function normalizeStatus(value) {
  return typeof value === 'string' ? value.replaceAll('-', '_') : '';
}

export function titleCase(value) {
  if (typeof value !== 'string' || !value) return 'Unreported';
  const words = value.replace(/[_-]+/g, ' ');
  return words[0].toUpperCase() + words.slice(1);
}

export function statusLabel(value) {
  return statuses[normalizeStatus(value)] ?? titleCase(value);
}

export function statusTone(value) {
  return tones[normalizeStatus(value)] ?? 'unavailable';
}

export function triggerLabel(value) {
  return Object.fromEntries(triggerOptions)[value] ?? titleCase(value);
}

export function timeOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

export function when(value) {
  const at = timeOf(value);
  return at === null ? 'Unreported' : new Date(at).toLocaleString(undefined, {
    dateStyle: 'medium', timeStyle: 'short',
  });
}

export function elapsed(value) {
  if (!Number.isFinite(value) || value < 0) return 'Unreported';
  const seconds = Math.floor(value / 1000);
  if (seconds < 1) return value === 0 ? '0s' : '<1s';
  const secondsOfMinute = seconds % 60;
  const minutes = Math.floor(seconds / 60);
  const minutesOfHour = minutes % 60;
  const hours = Math.floor(minutes / 60);
  if (hours) return hours.toLocaleString() + 'h ' + minutesOfHour + 'm';
  return minutes ? minutes + 'm ' + secondsOfMinute + 's' : secondsOfMinute + 's';
}

export function amount(value) {
  return Number.isFinite(value) ? value.toLocaleString() : '—';
}

export function proportion(value) {
  return Number.isFinite(value) ? value.toLocaleString(undefined, {
    style: 'percent', maximumFractionDigits: 1,
  }) : '—';
}

export function shortId(value) {
  return typeof value === 'string' && value ? value.slice(0, 12) : 'Unreported';
}

export function scopeLabel(item) {
  return [item.project_name, item.subproject_name].filter(Boolean).join(' / ');
}

export function queryString(params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== '' && value != null) query.set(key, value);
  }
  return query.toString();
}

export async function verifierRequest({ headers, params, body, signal }) {
  const suffix = params ? '?' + queryString(params) : '';
  const response = await fetch('/api/verifier/v1' + suffix, {
    method: body ? 'POST' : 'GET',
    headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw Object.assign(Error(data?.error ?? 'Verification request failed.'), { status: response.status });
  }
  return data;
}

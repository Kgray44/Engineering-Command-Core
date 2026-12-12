const recordViews = {
  blockers: ['Blocked Tasks', 'task'],
  project: ['Project Tasks', 'task'],
  projects: ['Projects', 'project'],
  'task-search': ['Tasks', 'task'],
  'task-failures': ['Failed Tasks', 'task'],
  'recent-pulls': ['Pull requests', 'pull'],
  verification: ['Verifier runs', 'verifier'],
  attention: ['Needs attention', 'event'],
};

const activityGroups = [
  ['Tasks', 'tasks', 'tasks', 'task', 'id'],
  ['Verifier', 'verifier_runs', 'verifierRuns', 'verifier', 'id'],
  ['Delivery', 'delivery_operations', 'delivery', 'delivery', 'task_id'],
  ['GitHub CI', 'github_ci', 'ci', 'ci-run', 'id'],
];

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function row(source, record) {
  const fullTitle = (record.title ?? record.name ?? '').trim();
  if (!fullTitle) return null;
  const clean = fullTitle.replace(/\s+[—–-]\s+continuation$/i, '');
  const split = clean.match(/^([^:]{4,32}):\s+(.+)$/u);
  const description = record.steps?.join(' · ') || split?.[2];
  return {
    source: source.id,
    title: split?.[1] ?? clean,
    fullTitle,
    ...(description && { description }),
    status: record.outcome ?? record.state ?? null,
  };
}

function distinguishRows(rows) {
  const labels = new Map();
  for (const [id, item] of rows) {
    const label = [item.title, item.description].join(' ').trim().toLowerCase();
    const matching = labels.get(label) ?? [];
    matching.push({ id, item });
    labels.set(label, matching);
  }
  for (const matching of labels.values()) {
    if (matching.length < 2) continue;
    for (const { id, item } of matching) {
      item.title = item.fullTitle;
      const sameTitle = matching.some(other => other.item !== item &&
        other.item.fullTitle.toLowerCase() === item.fullTitle.toLowerCase());
      if (sameTitle) item.description = 'Record ' + id.replace(/^task_/, '');
      else delete item.description;
    }
  }
  return [...rows.values()];
}

export function askVisual(kind, data, evidence, sources) {
  if (!data) return null;
  const records = new Map(evidence.map(entry => [entry.id,entry.record]));
  const rows = list => {
    const items = new Map();
    for (const source of list) {
      if (items.has(source.canonicalId)) continue;
      const item = row(source, records.get(source.id));
      if (item) items.set(source.canonicalId, item);
      if (items.size === 6) break;
    }
    return distinguishRows(items);
  };
  if (kind === 'running-work') {
    const groups = activityGroups.map(([label,key,collection,type,id]) => {
      const members = new Set(data[collection].map(record => String(record[id])));
      return {label,count:count(data.summary[key]),items:rows(sources.filter(source =>
        source.type === type && members.has(source.canonicalId)))};
    });
    return {kind:'activity',label:'Work in progress',groups};
  }
  if (kind === 'verifier-overview') {
    const outcomes = [['Passed','passed'],['Failed','failed'],['Blocked','blocked'],['Interrupted','interrupted']]
      .map(([label,key]) => ({label,tone:key,count:count(data.summary[key])})).filter(item => item.count > 0);
    if (outcomes.length > 1) return {kind:'outcomes',label:'Recorded Verifier outcomes',outcomes};
  }
  if (recordViews[kind]) {
    const [label,type] = recordViews[kind];
    const items = rows(sources.filter(source => source.type === type));
    if (items.length > 1 || kind==='task-failures'&&items.length===1) {
      return {kind:'records',label,groups:[{label:kind==='task-failures'&&items.length===1?'Failed Task':label,items}]};
    }
  }
  return null;
}

export function visualReferences(visual) {
  return visual?.groups?.flatMap(group => group.items.map(item => item.source)) ?? [];
}

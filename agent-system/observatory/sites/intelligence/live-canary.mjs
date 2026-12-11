import { applyMigrations, openPartition } from '../sqlite-runtime.mjs';
import { registerTaskIntelligence } from '../task-intelligence.mjs';
import { bindIntelligenceScope, createCapabilityRegistry } from './index.mjs';
import { createOpenAIProvider } from './provider.mjs';
import { createIntelligenceService } from './service.mjs';
import { DEFAULT_SETTINGS, createIntelligenceStore } from './store.mjs';
import { ROUTABLE_MODELS } from './pricing.mjs';

async function credential() {
  if (process.env.ECC_INTELLIGENCE_OPENAI_API_KEY) return process.env.ECC_INTELLIGENCE_OPENAI_API_KEY;
  if (!process.stdin.isTTY) throw Error('Set the runtime secret or run this canary in an interactive terminal.');
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdout.write('Enter the authorized OpenAI credential. Input is hidden.\n');
  return new Promise((resolve, reject) => {
    let key = '';
    function read(chunk) {
      const end = chunk.search(/[\r\n\x03]/);
      key += end < 0 ? chunk : chunk.slice(0, end);
      if (end < 0) return;
      process.stdin.off('data', read);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      if (chunk[end] === '\x03' || !key.trim()) reject(Error('Canary canceled.'));
      else resolve(key.trim());
    }
    process.stdin.on('data', read);
    process.stdin.resume();
  });
}

const key = await credential();
const { DB, sqlite } = openPartition(':memory:');
try {
  applyMigrations(sqlite);
  const scope = bindIntelligenceScope({ applicationId: 'synthetic', repository: 'fixture/console', owner: 'fixture-owner', namespace: 'live' });
  const category = crypto.randomUUID();
  const project = crypto.randomUUID();
  const subproject = crypto.randomUUID();
  const taskId = 'task_' + crypto.randomUUID();
  sqlite.prepare('INSERT INTO project_categories (owner_id,namespace,id,name,name_key,position) VALUES (?,?,?,?,?,0)')
    .run(scope.owner, scope.namespace, category, 'Engineering workspace', 'engineering workspace');
  const putProject = sqlite.prepare('INSERT INTO projects (owner_id,namespace,id,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)');
  const timestamp = new Date().toISOString();
  putProject.run(scope.owner, scope.namespace, project, 'active',
    JSON.stringify({ name: 'Operations console', category_id: category }), timestamp, timestamp);
  putProject.run(scope.owner, scope.namespace, subproject, 'active',
    JSON.stringify({ name: 'CI run timeline', parent_project_id: project }), timestamp, timestamp);
  sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record,project_id) VALUES (?,?,?,?,?,?)')
    .run(scope.owner, scope.namespace, taskId, timestamp,
      JSON.stringify({ title: 'Deduplicate CI timeline events', objective: 'Introduce stable CI event identity', state: 'proposed' }), subproject);
  const registry = createCapabilityRegistry();
  registerTaskIntelligence(registry);
  const service = createIntelligenceService({ registry });
  const store = createIntelligenceStore(DB, scope);
  await store.update({ ...DEFAULT_SETTINGS, enabled: true, consent: true, monthlyLimit: 200000,
    enabledGroups: { task: true }, enabledCapabilities: Object.fromEntries(registry.list().map(item => [item.id, true])) }, 0, registry);
  const provider = createOpenAIProvider({ apiKey: key });
  const models = await Promise.all(ROUTABLE_MODELS.map(async id => [id, (await provider.health({ model: { id } })).state]));
  console.log(JSON.stringify({ modelAccess: Object.fromEntries(models) }));
  const selected = process.argv.slice(2);
  const intent = 'Fix repeated CI run messages stacking in the timeline. Establish stable event identity, then make the interface render one row per event. Preserve the existing run history. Add browser proof.';
  for (const { id } of registry.list().filter(item => !selected.length || selected.includes(item.id))) {
    const subject = id === 'INT-13' ? { intent: 'Choose an icon for the CI run timeline category', iconType: 'category' }
      : { intent, projectId: subproject };
    const result = await service.analyze({ db: DB, scope, provider, capability: id, subject });
    console.log(JSON.stringify({ capability: id, state: result.state, model: result.model,
      sources: result.sources?.length, fields: result.value ? Object.keys(result.value) : undefined }));
    if (result.state !== 'READY') process.exitCode = 1;
  }
  const usage = await store.usage(Date.now());
  console.log(JSON.stringify({ accounting: usage.breakdown, microdollarsReservedOrEstimated: usage.used }));
} finally {
  sqlite.close();
}

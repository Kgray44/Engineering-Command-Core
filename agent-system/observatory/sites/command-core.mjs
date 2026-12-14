import { bindIntelligenceScope, createCapabilityRegistry } from './intelligence/index.mjs';
import { resolvePriceCard } from './intelligence/pricing.mjs';
import { createOpenAIProvider } from './intelligence/provider.mjs';
import { intelligenceRoute } from './intelligence/routes.mjs';
import { createIntelligenceService } from './intelligence/service.mjs';
import { registerCommandIntelligence } from './command-intelligence.mjs';
import { scheduleEngineeringKnowledge } from './engineering-knowledge.mjs';
import { searchEngineeringLessons } from './engineering-memory.mjs';
import { createIntelligenceStore } from './intelligence/store.mjs';
import { registerExecutionCapabilities } from './intelligence/execution.mjs';
import { createExecutionRuntime } from './execution-runtime.mjs';
import { executionIntelligencePath, executionScope } from './execution-routes.mjs';
import { registerTaskIntelligence } from './task-intelligence.mjs';
import { registerVerifierIntelligence } from './verifier-intelligence-capabilities.mjs';
import { applicationId, repositoryName, uuid } from './application-config.mjs';
import { readBounded } from './github.mjs';
import { projectOperation } from './projects.mjs';
import { ciAccess } from './ci-controls.mjs';
import { integrationAccess, reviewDeliveryAccess } from './integration-runs.mjs';
import {inventoryOperations} from './automatic-delivery-inventory.mjs';
import {automaticVerifierClaimOperation} from './automatic-verifier-runtime.mjs';
import {leaseQualificationOperation} from './automatic-delivery-qualification.mjs';
import { deliveryPolicy } from './delivery-policy.mjs';
import { collectLandedObservation, landedObservationReader } from './landed-observation.mjs';
import { generationTransferOperations } from './delivery-generation-worker.mjs';
import { MAX_SYNC_BYTES } from './sync.mjs';
import { isTaskWorkerKey } from './task-engine.mjs';
import { readProjectActivity, readPendingProjectReviews } from './project-activity.mjs';
import { readDataHealth } from './data-health.mjs';
import { workspaceSettings } from './workspace-settings.mjs';
import { taskExecutionCapacity } from '../task-execution-capacity.mjs';
import { sha256 } from './task-telemetry.mjs';
import { createWorker } from './worker.mjs';

const identityHeader = 'oai-authenticated-user-id';
const stagingWorkerOps = new Set(['claim', 'report', 'worker_pulse', 'recover_worker_candidate']);
const environmentKeys = [
  'OBSERVATORY_VERIFIER_WORKER_KEY', 'OBSERVATORY_DELIVERY_WORKER_KEY',
  'OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID', 'OBSERVATORY_AUTOMATIC_DELIVERY_SINCE', 'OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE',
  'OBSERVATORY_AUTOMATIC_DELIVERY_VERIFIER_GRANT', 'OBSERVATORY_DELIVERY_GENERATIONS_ENABLED', 'OBSERVATORY_AUTOMATIC_DELIVERY_LEASE_MODE', 'OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS', 'OBSERVATORY_AUTOMATIC_VERIFIER_BOOTSTRAP_ENABLED', 'OBSERVATORY_AUTOMATIC_POOL_LANE_RULESET_ID', 'OBSERVATORY_AUTOMATIC_DELIVERY_POOL_PUBLICATION_ENABLED',
  'ECC_LANDED_RECEIPT_COLLECTION_ENABLED',
  'DB', 'OBSERVATORY_TASK_ENGINE_OWNER_ID', 'OBSERVATORY_TASK_WORKER_KEY', 'OBSERVATORY_CI_OWNER_ID', 'OBSERVATORY_CODEX_CLOUD','OBSERVATORY_CODEX_SELECTORS',
  'OBSERVATORY_INTEGRATION_MERGE_OWNER_ID', 'OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID',
  'OBSERVATORY_INTEGRATION_SOURCE_REPAIR_OWNER_ID', 'OBSERVATORY_INTEGRATION_TRANSFER_ENABLED', 'GITHUB_READ_TOKEN', 'GITHUB_PROPOSAL_TOKEN',
  'GITHUB_ACTIONS_TOKEN', 'GITHUB_INTEGRATION_MERGE_TOKEN', 'GITHUB_INTEGRATION_PUBLISH_TOKEN',
];
const secrets = environmentKeys.filter(key => key.endsWith('_KEY') || key.endsWith('_TOKEN'));
const toolSchema = {
  type: 'object', additionalProperties: false, required: ['application_id', 'request'],
  properties: { application_id: { type: 'string', pattern: applicationId.source }, verification: { type: 'string' },
    request: { type: 'object', required: ['op'], properties: {
      op: { enum: ['list', 'get', 'create', 'update', 'milestone', 'register_task', 'link_task', 'milestone_link', 'milestone_gate', 'reorder', 'reorder_milestones', 'move_task', 'remove_milestone_gate', 'category_create', 'category_update', 'category_reorder', 'project_reorder'] },
      id: { type: 'string', format: 'uuid', description: 'Project or category UUID' },
      category_id: { type: ['string', 'null'], format: 'uuid', description: 'List filter or root reorder scope; null means uncategorized.' },
      parent_project_id: { type: ['string', 'null'], format: 'uuid', description: 'Sibling reorder scope; omit for root Projects.' },
      category_ids: { type: 'array', items: { type: 'string', format: 'uuid' }, description: 'Complete category order in this application.' },
      project_ids: { type: 'array', items: { type: 'string', format: 'uuid' }, description: 'Complete order of Projects in the selected sibling group, including archived Projects.' },
      expected_version: { type: 'integer', minimum: 1, description: 'Current row version for optimistic updates' },
      status: { enum: ['planned', 'active', 'paused', 'archived', 'verified', 'integrated', 'accepted'] },
      milestone_id: { type: 'string', format: 'uuid' },
      milestone_ids: { type: 'array', items: { type: 'string', format: 'uuid' } },
      source_project_id: { type: 'string', format: 'uuid' },
      expected_gate_event_id: { type: 'integer', minimum: 1 },
      task_id: { type: 'string', description: 'Canonical Task ID' },
      operation_id: { type: 'string', format: 'uuid', description: 'Stable request UUID for Task registration' },
      name: { type: 'string', description: 'Milestone title' },
      acceptance: { type: 'string', description: 'Milestone acceptance requirements' },
      fields: { type: 'object', description: 'Project metadata (shared icon ID, optional #RRGGBB color or empty string, nullable category_id and parent_project_id UUIDs), category metadata (name, description, shared icon ID, color), or canonical Task registration fields. Subprojects inherit the root category.' },
    } } },
};
const response = (body, status = 200) => Response.json(body, {
  status, headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
});
const error = (message, status) => response({ error: message }, status);

function scopedEnvironment(env, binding) {
  return Object.fromEntries(environmentKeys.map(key => [key, env[binding]?.[key] ?? env[binding + '_' + key]]));
}

export function createCommandCore({ applications, portfolio = { id: 'engineering', name: 'Engineering' },
  legacyApplication, connectorApplication, trustedIdentity, trustedWorkerIngress, intelligenceProvider, intelligenceRegistrars = [], intelligencePriceCard, ...workerOptions }) {
  if (typeof trustedIdentity !== 'function') throw Error('Verified request identity adapter required');
  if (!Array.isArray(applications) || !applications.length || !applicationId.test(portfolio.id)) throw Error('Invalid portfolio');
  const registry = createCapabilityRegistry();
  registerTaskIntelligence(registry);
  registerCommandIntelligence(registry,{readOptions:()=>({memorySearch:searchEngineeringLessons})});
  registerVerifierIntelligence(registry);
  registerExecutionCapabilities(registry);
  for (const register of intelligenceRegistrars) register(registry);
  const intelligence = createIntelligenceService({ registry, priceCard: resolvePriceCard(intelligencePriceCard) });
  const execution = createExecutionRuntime({service:intelligence,store:(db,scope)=>createIntelligenceStore(db,scope,intelligence.priceCard)});
  const providerFor = (env,namespace) => intelligenceProvider ?? createOpenAIProvider({
    apiKey: namespace === 'live' ? env.ECC_INTELLIGENCE_OPENAI_API_KEY : undefined,
  });
  const byId = new Map();
  const byOrigin = new Map();
  const bindings = new Set();
  const repositories = new Set();
  for (const config of applications) {
    const { id, name, repository, origin, binding } = config;
    if (typeof id !== 'string' || !applicationId.test(id) || typeof name !== 'string' || !name ||
      typeof repository !== 'string' || !repositoryName.test(repository) || repository.endsWith('/.') || repository.endsWith('/..') ||
      typeof binding !== 'string' || !/^[A-Z][A-Z0-9_]{0,47}$/.test(binding) ||
      typeof origin !== 'string' || !/^(?:https:\/\/|http:\/\/127\.0\.0\.1:)/.test(origin) || new URL(origin).origin !== origin ||
      byId.has(id) || byOrigin.has(origin) || bindings.has(binding) || repositories.has(repository.toLowerCase())) {
      throw Error('Invalid or duplicate application configuration');
    }
    bindings.add(binding);
    repositories.add(repository.toLowerCase());
    const application = Object.freeze({ id, name, repository, portfolio_id: portfolio.id });
    const worker = createWorker({ ...workerOptions, browserCIMutations: !trustedWorkerIngress,
      assets: config.assets ?? workerOptions.assets, application, executionEnabled:execution.enabled,
      executionInference:execution.inference(undefined) });
    const runtime = { application, worker, binding, origin };
    byId.set(id, runtime);
    byOrigin.set(origin, runtime);
  }
  if (legacyApplication !== undefined && !byId.has(legacyApplication)) throw Error('Unknown legacy application');
  if (connectorApplication !== undefined && !byId.has(connectorApplication)) throw Error('Unknown connector application');

  function resolve(env, owner, runtime) {
    if (!runtime) return null;
    const scoped = scopedEnvironment(env, runtime.binding);
    if (scoped.OBSERVATORY_TASK_ENGINE_OWNER_ID !== owner) return null;
    if (trustedWorkerIngress) {
      const deliveryKey=scoped.OBSERVATORY_DELIVERY_WORKER_KEY;
      if (isTaskWorkerKey(deliveryKey) && ![scoped.OBSERVATORY_TASK_WORKER_KEY,scoped.OBSERVATORY_VERIFIER_WORKER_KEY].includes(deliveryKey)) {
        scoped.deliveryPolicyMetadata={...integrationAccess(scoped,owner,'live'),ci_enabled:ciAccess(scoped,owner,null).enabled};
      }
      delete scoped.GITHUB_INTEGRATION_MERGE_TOKEN;
      delete scoped.GITHUB_ACTIONS_TOKEN;
      delete scoped.OBSERVATORY_INTEGRATION_TRANSFER_ENABLED;
      delete scoped.GITHUB_PROPOSAL_TOKEN;
      delete scoped.GITHUB_INTEGRATION_PUBLISH_TOKEN;
    }
    return scoped;
  }

  async function checkPartition(env, runtime, scoped) {
    if (!scoped.DB) return false;
    const local=scopedEnvironment(env,runtime.binding);
    for (const other of byId.values()) {
      if (other === runtime) continue;
      const peer = scopedEnvironment(env, other.binding);
      if (scoped.DB === peer.DB || secrets.some(key => local[key] && secrets.some(otherKey => local[key] === peer[otherKey]))) {
        return false;
      }
    }
    const binding = await scoped.DB.prepare('SELECT application_id, repository, portfolio_id FROM application_partition WHERE singleton = 1 AND NOT EXISTS (SELECT 1 FROM migration_receipt)')
      .bind().first();
    return binding?.application_id === runtime.application.id && binding?.repository === runtime.application.repository &&
      binding?.portfolio_id === portfolio.id;
  }

  async function project(runtime, scoped, owner, verification, body) {
    if (verification !== undefined && (typeof verification !== 'string' || !uuid.test(verification))) {
      return { status: 400, body: { error: 'Invalid verification namespace' } };
    }
    const namespace = verification ? 'verification:' + verification : 'live';
    return projectOperation({ db: scoped.DB, owner, namespace, application: runtime.application, body,
      registerTask: (projectId, task) => runtime.worker.registerProjectTask({ env: scoped, owner, namespace, body: task, projectId }),
    });
  }

  async function workerRequest(request, env, context, runtime, url) {
    if (!trustedWorkerIngress || !await trustedWorkerIngress(request, env, context)) {
      return error('Worker ingress authorization required', 401);
    }
    const owner = scopedEnvironment(env, runtime.binding).OBSERVATORY_TASK_ENGINE_OWNER_ID;
    const scoped = owner && resolve(env, owner, runtime);
    const workerKey = request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
    if (!scoped || !isTaskWorkerKey(workerKey)) return error('Executor authorization required',403);
    const digest=await sha256(workerKey);
    const isExecutor=isTaskWorkerKey(scoped.OBSERVATORY_TASK_WORKER_KEY) &&
      digest===await sha256(scoped.OBSERVATORY_TASK_WORKER_KEY);
    const isVerifier=!isExecutor && isTaskWorkerKey(scoped.OBSERVATORY_VERIFIER_WORKER_KEY) &&
      digest===await sha256(scoped.OBSERVATORY_VERIFIER_WORKER_KEY);
    const isDelivery=!isExecutor && !isVerifier && isTaskWorkerKey(scoped.OBSERVATORY_DELIVERY_WORKER_KEY) &&
      digest===await sha256(scoped.OBSERVATORY_DELIVERY_WORKER_KEY);
    if (!isExecutor && !isVerifier && !isDelivery) return error('Executor authorization required',403);
    if (request.method !== 'POST') return error('Method not allowed', 405);
    if (request.headers.has('origin') || request.headers.has('sec-fetch-site')) return error('Worker client required', 403);
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return error('Expected JSON', 415);
    }
    if (!await checkPartition(env, runtime, scoped)) return error('Application partition unavailable', 503);
    let message;
    try { message = JSON.parse(await readBounded(request.body, MAX_SYNC_BYTES)); }
    catch { return error('Invalid or oversized RPC request', 400); }
    if (message?.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof message.id)) return error('Invalid RPC envelope', 400);
    if (message.method === 'server/discover') {
      return response({ jsonrpc: '2.0', id: message.id, result: { supportedVersions: ['2026-07-28'] } });
    }
    const { name, arguments: args } = message.params ?? {};
    if (message.method !== 'tools/call' || args?.application_id !== runtime.application.id) {
      return error('Worker application scope required', 403);
    }
    const { application_id: _applicationId, ...params } = args;
    const deliveryOp=params.request?.op;
    if (isDelivery && name==='delivery_v1' && params.verification===undefined &&
      !request.headers.has('x-observatory-verification') &&
      (['delivery_tick','integration_claim','integration_begin','integration_report',leaseQualificationOperation].includes(deliveryOp) ||
        generationTransferOperations.has(deliveryOp) || inventoryOperations.has(deliveryOp))) {
      params.delivery_key=workerKey;
      // Mutation credentials are passed only into the separately authenticated delivery call.
      const full=scopedEnvironment(env,runtime.binding);
      scoped.ECC_GITHUB_CHECKS_APP_PEM=env.ECC_GITHUB_CHECKS_APP_PEM;
      scoped.ECC_GITHUB_CHECKS_APP_ID=env.ECC_GITHUB_CHECKS_APP_ID;
      scoped.ECC_GITHUB_CHECKS_INSTALLATION_ID=env.ECC_GITHUB_CHECKS_INSTALLATION_ID;
      const policy=scoped.deliveryPolicyMetadata;
      if (policy?.merge_enabled) scoped.GITHUB_INTEGRATION_MERGE_TOKEN=full.GITHUB_INTEGRATION_MERGE_TOKEN;
      if (policy?.publish_enabled) scoped.GITHUB_INTEGRATION_PUBLISH_TOKEN=full.GITHUB_INTEGRATION_PUBLISH_TOKEN;
      if (policy?.ci_enabled) scoped.GITHUB_ACTIONS_TOKEN=full.GITHUB_ACTIONS_TOKEN;
      if (policy?.transfer_enabled) scoped.OBSERVATORY_INTEGRATION_TRANSFER_ENABLED='true';
    } else if (isVerifier && name === 'verifier_v1' && ['claim','claim_task',automaticVerifierClaimOperation,'report','events','heartbeat','interrupt','storage_wait','storage_resume','cleanup_eligibility'].includes(params.request?.op)) {
      params.verifier_key=workerKey;
    } else if (isExecutor && name === 'task_engine_v1' && stagingWorkerOps.has(params.request?.op)) {
      params.worker_key = workerKey;
    } else if (isExecutor && name === 'sync_task_telemetry') {
      if (typeof params.task_id !== 'string' || params.verification !== undefined &&
          (typeof params.verification !== 'string' || !uuid.test(params.verification))) return error('Invalid Task telemetry scope', 400);
      const namespace = params.verification ? 'verification:' + params.verification : 'live';
      const task = await scoped.DB.prepare('SELECT task_id FROM proposals WHERE owner_id = ? AND namespace = ? AND task_id = ? AND engine IS NOT NULL')
        .bind(owner, namespace, params.task_id).first();
      if (!task) return error('Task unavailable in this application', 404);
    } else return error('Worker scope does not allow this operation', 403);
    const forwarded = new Request(new URL('/mcp', url), {
      method: 'POST', headers: { [identityHeader]: owner, 'content-type': 'application/json' },
      body: JSON.stringify({ ...message, params: { name, arguments: params } }),
    });
    return runtime.worker.fetch(forwarded, scoped, context);
  }

  return {
    async fetch(request, env, context) {
      const url = new URL(request.url);
      if (url.pathname === '/healthz' && request.method === 'GET') return response({ status: 'ready', service: 'engineering-command-core' });
      const originRuntime = byOrigin.get(url.origin);
      if (!originRuntime) return error('Application origin unavailable', 404);
      try {
        if (trustedWorkerIngress && url.pathname === '/worker/mcp') return await workerRequest(request, env, context, originRuntime, url);
        const owner = await trustedIdentity(request, env, context);
        if (!owner) return error('Authenticated caller required', 401);
        const headers = new Headers(request.headers);
        headers.set(identityHeader, owner);
        request = new Request(request, { headers });
        if (url.pathname === '/mcp') {
          if (request.method !== 'POST') return error('Method not allowed', 405);
          const origin = request.headers.get('origin');
          if ((origin !== null && origin !== url.origin) ||
              ![null, 'none', 'same-origin'].includes(request.headers.get('sec-fetch-site'))) return error('Cross-origin request rejected', 403);
          if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return error('Expected JSON', 415);
          let message;
          try { message = JSON.parse(await readBounded(request.body, MAX_SYNC_BYTES)); }
          catch { return error('Invalid or oversized RPC request', 400); }
          const allowed = [...byId.values()].filter(app => resolve(env, owner, app));
          if (!allowed.length) return error('Application access denied', 403);
          if (message?.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof message.id)) return error('Invalid RPC envelope', 400);
          const rpc = result => response({ jsonrpc: '2.0', id: message.id, result });
          const reject = (code, messageText) => response({ jsonrpc: '2.0', id: message.id, error: { code, message: messageText } });
          const named = message.params?.name;
          const args = message.params?.arguments ?? {};
          if (trustedWorkerIngress && (named==='delivery_v1'||named==='verifier_v1'&&
            (args.request?.op===automaticVerifierClaimOperation||Object.hasOwn(args,'verifier_key'))))
            return error('Worker ingress authorization required',403);
          const forward = (runtime, scoped, payload) => runtime.worker.fetch(new Request(url, {
            method: 'POST', headers: request.headers, body: JSON.stringify(payload),
          }), scoped, context);
          if (message.method === 'tools/list') {
            const app = allowed[0];
            const original = await (await forward(app, resolve(env, owner, app), message)).json();
            const collectionEnabled=resolve(env,owner,originRuntime)?.ECC_LANDED_RECEIPT_COLLECTION_ENABLED==='true';
            const existing = original.result.tools.filter(tool=>tool.name!=='landed_ci_v1'||collectionEnabled)
              .map(tool => ({ ...tool, inputSchema: { ...tool.inputSchema,
                ...(tool.name==='landed_ci_v1'?{required:[...tool.inputSchema.required,'application_id']}:{}),
                properties: { ...tool.inputSchema.properties, application_id: toolSchema.properties.application_id },
              } }));

            return rpc({ tools: [...existing, { name: 'projects_v1', description: 'List and manage scoped engineering Projects, categories, and subprojects', inputSchema: toolSchema },
              { name: 'delivery_policy_v1', description: 'Read the live saved repository delivery settings for an explicit application: automatic CI, pull requests, merge, and optional pre-PR completion check. Returns defaults only when nothing has been saved, with version, repository capabilities, and current readiness. Supply an exact Task ID for its scoped blocker. Does not change settings.',
                inputSchema: { type: 'object', additionalProperties: false, required: ['application_id'],
                  properties: { application_id: toolSchema.properties.application_id, task_id:{type:'string'} } } },
              { name: 'list_applications', description: 'List engineering applications assigned to the authenticated caller',
                inputSchema: { type: 'object', additionalProperties: false, properties: {} } }] });
          }
          if (message.method !== 'tools/call') return forward(allowed[0], resolve(env, owner, allowed[0]), message);
          if (typeof args !== 'object' || !args || Array.isArray(args)) return reject(-32602, 'Invalid tool arguments');
          if (named === 'list_applications') {
            if (Object.keys(args).length) return reject(-32602, 'Unexpected arguments');
            const structuredContent = { portfolio, applications: allowed.map(app => app.application) };
            return rpc({ structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] });
          }
          const { application_id: selected, ...params } = args;
          const compatible = !['projects_v1','landed_ci_v1','delivery_policy_v1'].includes(named) && originRuntime.application.id === legacyApplication;
          if (selected === undefined && !compatible || selected !== undefined && (typeof selected !== 'string' || !applicationId.test(selected))) {
            return reject(-32602, 'Explicit application identity required');
          }
          const runtime = byId.get(selected ?? legacyApplication);
          const scoped = resolve(env, owner, runtime);
          if (!scoped) return error('Application access denied', 403);
          if (!await checkPartition(env, runtime, scoped)) return error('Application partition unavailable', 503);
          if (named==='delivery_policy_v1') {
            if (Object.keys(params).some(key=>key!=='task_id') || request.headers.has('x-observatory-verification'))
              return reject(-32602, 'Only an explicit live application is accepted');
            const { status, body } = await deliveryPolicy({db:scoped.DB,owner,namespace:'live',
              repository:runtime.application.repository,worker:false,body:{op:'delivery_policy',task_id:params.task_id},observeReadiness:true,
              verifierConfigured:isTaskWorkerKey(scoped.OBSERVATORY_VERIFIER_WORKER_KEY)&&scoped.OBSERVATORY_VERIFIER_WORKER_KEY!==scoped.OBSERVATORY_TASK_WORKER_KEY,
              access:{...integrationAccess(scoped,owner,'live'),ci_enabled:ciAccess(scoped,owner,null).enabled,
                ...reviewDeliveryAccess(scoped,owner,'live')}});
            const structuredContent = { status, application_id:runtime.application.id, repository:runtime.application.repository,
              ...(status === 200 ? {source:body.version?'saved':'defaults'} : {}), ...body };
            return rpc({ structuredContent, content:[{type:'text',text:JSON.stringify(structuredContent)}], isError:status>=400 });
          }
          if (named==='landed_ci_v1') {
            if(runtime!==originRuntime||params.verification!==undefined||request.headers.has('x-observatory-verification')||
              scoped.ECC_LANDED_RECEIPT_COLLECTION_ENABLED!=='true')return error('Application landed observation unavailable',403);
            // The owner-facing observation has no route to a delivery mutation
            // credential. Share only the repository-scoped Checks App material.
            const collection={DB:scoped.DB,OBSERVATORY_TASK_ENGINE_OWNER_ID:owner,ECC_LANDED_RECEIPT_COLLECTION_ENABLED:'true',
              ECC_GITHUB_CHECKS_APP_PEM:env.ECC_GITHUB_CHECKS_APP_PEM,ECC_GITHUB_CHECKS_APP_ID:env.ECC_GITHUB_CHECKS_APP_ID,
              ECC_GITHUB_CHECKS_INSTALLATION_ID:env.ECC_GITHUB_CHECKS_INSTALLATION_ID};
            return forward(runtime,collection,{...message,params:{name:named,arguments:params}});
          }
          if (named === 'projects_v1') {
            if (Object.keys(params).some(key => !['verification', 'request'].includes(key))) return reject(-32602, 'Invalid Projects arguments');
            const result = await project(runtime, scoped, owner, params.verification, params.request);
            const structuredContent = { status: result.status, ...result.body };
            return rpc({ structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }], isError: result.status >= 400 });
          }
          return forward(runtime, scoped, { ...message, params: { name: named, arguments: params } });
        }
        const scoped = resolve(env, owner, originRuntime);
        if (!scoped) return error('Application access denied', 403);
        if (url.pathname === '/api/applications' && request.method === 'GET') {
          const applications = [...byId.values()].filter(app => resolve(env, owner, app))
            .map(app => ({ ...app.application, origin: app.origin }));
          return response({ portfolio, applications });
        }
        if (!await checkPartition(env, originRuntime, scoped)) return error('Application partition unavailable', 503);
        if (url.pathname === '/api/activity') {
          if (request.method !== 'GET') return error('Method not allowed', 405);
          const verification = request.headers.get('x-observatory-verification');
          if (verification !== null && !uuid.test(verification)) return error('Invalid verification namespace', 400);
          const namespace = verification ? 'verification:' + verification : 'live';
          const [project_events, pending_project_reviews] = await Promise.all([
            readProjectActivity(scoped.DB, owner, namespace), readPendingProjectReviews(scoped.DB, owner, namespace),
          ]);
          return response({ project_events, pending_project_reviews });
        }
        if (url.pathname === '/api/settings/data') {
          if (request.method !== 'GET') return error('Method not allowed', 405);
          const verification = request.headers.get('x-observatory-verification');
          if (verification !== null && !uuid.test(verification)) return error('Invalid verification namespace', 400);
          const namespace = verification ? 'verification:' + verification : 'live';
          return response(await readDataHealth(scoped.DB, {
            owner, namespace, applicationId: originRuntime.application.id, revision: workerOptions.sourceRevision,
          }));
        }
        if (url.pathname === '/api/settings/discovery') {
          if (request.method !== 'GET') return error('Method not allowed', 405);
          if (connectorApplication && connectorApplication !== originRuntime.application.id) return error('Connector discovery is on the shared Site', 404);
          const message = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
          const discovery = new Request(originRuntime.origin + '/mcp', {
            method: 'POST', headers: { [identityHeader]: owner, 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(message),
          });
          const tools = await originRuntime.worker.fetch(discovery, scoped, context);
          if (!tools.ok) return error('Connector discovery unavailable', tools.status);
          const catalog = (await tools.json()).result?.tools;
          if (!Array.isArray(catalog)) return error('Connector discovery unavailable', 503);
          const names = catalog.filter(tool => tool.name !== 'landed_ci_v1' ||
            scoped.ECC_LANDED_RECEIPT_COLLECTION_ENABLED === 'true').map(tool => tool.name);
          return response({ tools: [...new Set(['list_applications', 'projects_v1', 'delivery_policy_v1', ...names])] });
        }
        if (url.pathname === '/api/settings') {
          const verification = request.headers.get('x-observatory-verification');
          if (verification !== null && !uuid.test(verification)) return error('Invalid verification namespace', 400);
          const namespace = verification ? 'verification:' + verification : 'live';
          let body;
          if (request.method === 'POST') {
            if (request.headers.get('origin') !== url.origin || ![null, 'same-origin'].includes(request.headers.get('sec-fetch-site'))) {
              return error('Same-origin request required', 403);
            }
            if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
              return error('Expected JSON', 415);
            }
            try { body = JSON.parse(await readBounded(request.body, 4096)); }
            catch { return error('Invalid settings payload', 400); }
          } else if (request.method !== 'GET') return error('Method not allowed', 405);
          const connector = connectorApplication ? byId.get(connectorApplication) : originRuntime;
          const facts = {
            application: originRuntime.application,
            revision: workerOptions.sourceRevision ?? null,
            database_verified_at: new Date().toISOString(),
            connections: {
              github: {
                credential_configured: Boolean(scoped.GITHUB_READ_TOKEN || scoped.GITHUB_PROPOSAL_TOKEN),
                integration_read_credential_configured: Boolean(scoped.GITHUB_READ_TOKEN),
              },
              codex: { credential_configured: isTaskWorkerKey(scoped.OBSERVATORY_TASK_WORKER_KEY) },
              chatgpt: {
                discovery_here: connector === originRuntime,
                ...(connector !== originRuntime && resolve(env, owner, connector) ? { connector_origin: connector.origin } : {}),
              },
            },
            capacity: taskExecutionCapacity,
            integration: integrationAccess(scoped, owner, namespace),
          };
          const result = await workspaceSettings({ db: scoped.DB, owner, namespace, body, facts });
          return response(result.body, result.status);
        }
        if (url.pathname === '/api/status' && request.method === 'GET') {
          return response({ status: 'ready', application: originRuntime.application, revision: workerOptions.sourceRevision ?? null,
            ...(workerOptions.siteSourceRevision && { site_source_revision: workerOptions.siteSourceRevision }) });
        }
        if (url.pathname === '/api/landed-ci/v1') {
          if (owner!==scoped.OBSERVATORY_TASK_ENGINE_OWNER_ID || request.headers.has('x-observatory-verification') ||
              scoped.ECC_LANDED_RECEIPT_COLLECTION_ENABLED!=='true') return error('Application landed observation unavailable',403);
          if (request.method!=='POST') return error('Method not allowed',405);
          if (request.headers.get('origin')!==url.origin ||
              ![null,'none','same-origin'].includes(request.headers.get('sec-fetch-site'))) return error('Same-origin request required',403);
          if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') return error('Expected JSON',415);
          let body;
          try { body=JSON.parse(await readBounded(request.body,MAX_SYNC_BYTES)); }
          catch { return error('Invalid landed observation request',400); }
          const repository=originRuntime.application.repository;
          const result=await collectLandedObservation({db:scoped.DB,owner,namespace:'live',repository,body,enabled:true,
            read:()=>landedObservationReader({env,repository,fetcher:workerOptions.fetcher??fetch})});
          if (result.status===200 && !result.body.replayed && ['passed','failed'].includes(result.body.state))
            await scheduleEngineeringKnowledge(context,scoped.DB,executionScope(originRuntime.application,owner,'live'),'delivery_outcomes');
          return response(result.body,result.status);
        }
        if (url.pathname === '/api/intelligence') {
          const verification = request.headers.get('x-observatory-verification');
          if (verification !== null && !uuid.test(verification)) return error('Invalid verification namespace', 400);
          const namespace = verification ? 'verification:' + verification : 'live';
          const scope = bindIntelligenceScope({
            applicationId: originRuntime.application.id, repository: originRuntime.application.repository, owner, namespace,
          });
          // The inference secret stays at this owner-facing composition boundary.
          const provider = providerFor(env,namespace);
          return await intelligenceRoute({ request, db: scoped.DB, scope, service: intelligence, provider,
            readContext: namespace === 'live' ? { fetcher: workerOptions.fetcher ?? fetch, readToken: scoped.GITHUB_READ_TOKEN }
              : intelligenceProvider?.synthetic ? { fetcher: workerOptions.fetcher } : undefined,
          });
        }
        if (url.pathname === '/api/projects' || url.pathname.startsWith('/api/projects/')) {
          let body;
          if (request.method === 'GET') {
            body = url.pathname === '/api/projects'
              ? { op: 'list', ...(url.searchParams.has('category_id') ? { category_id: url.searchParams.get('category_id') || null } : {}) }
              : { op: 'get', id: url.pathname.slice('/api/projects/'.length) };
          }
          else if (request.method === 'POST' && url.pathname === '/api/projects') {
            if (request.headers.get('origin') !== url.origin || ![null, 'same-origin'].includes(request.headers.get('sec-fetch-site'))) {
              return error('Same-origin request required', 403);
            }
            if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return error('Expected JSON', 415);
            try { body = JSON.parse(await readBounded(request.body, MAX_SYNC_BYTES)); }
            catch { return error('Invalid Projects payload', 400); }
          } else return error('Method not allowed', 405);
          const result = await project(originRuntime, scoped, owner, request.headers.get('x-observatory-verification') ?? undefined, body);
          return response(result.body, result.status);
        }
        if (url.pathname === executionIntelligencePath && request.method==='POST') {
          const verification = request.headers.get('x-observatory-verification');
          if (verification !== null && !uuid.test(verification)) return error('Invalid verification namespace',400);
          const namespace = verification ? 'verification:' + verification : 'live';
          return originRuntime.worker.fetch(request, scoped, context, execution.inference(providerFor(env,namespace)));
        }
        return originRuntime.worker.fetch(request, scoped, context);
      } catch {
        return error('Engineering data temporarily unavailable. Read current state before retrying writes.', 503);
      }
    },
  };
}

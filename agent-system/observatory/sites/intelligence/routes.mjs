import { uuid } from '../application-config.mjs';
import { readBounded } from '../github.mjs';
import { ROUTABLE_MODELS } from './pricing.mjs';
import { createIntelligenceStore } from './store.mjs';

const known = (body, keys) => Object.keys(body).every(key => keys.includes(key));
const answer = (body, status = 200) => Response.json(body, { status, headers: {
  'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
} });

export async function intelligenceRoute({ request, db, scope, service, provider, readContext, adapters }) {
  const url = new URL(request.url);
  const store = createIntelligenceStore(db, scope, service.priceCard);
  if (request.method === 'GET' && !url.search) {
    const settings = await store.settings();
    await store.prune(Date.now(), settings);
    return answer({ settings, configured: provider.configured, synthetic: provider.synthetic === true,
      capabilities: service.registry.list(), models: ROUTABLE_MODELS, usage: await store.usage(Date.now()),
      budgetScope: 'This application database and verification namespace' });
  }
  if (request.method !== 'POST') return answer({ error: 'Method not allowed' }, 405);
  if (request.headers.get('origin') !== url.origin ||
      ![null, 'same-origin'].includes(request.headers.get('sec-fetch-site'))) {
    return answer({ error: 'Same-origin request required' }, 403);
  }
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return answer({ error: 'Expected JSON' }, 415);
  }
  let body;
  try { body = JSON.parse(await readBounded(request.body, 24000)); } catch {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) return answer({ error: 'Invalid intelligence input' }, 400);
  if ((body.op === 'analyze' || body.op === 'get_result') &&
      known(body, ['op', 'capability', 'subject', 'operationId', 'escalation', 'resultId']) &&
      (body.operationId === undefined || typeof body.operationId === 'string' && uuid.test(body.operationId)) &&
      (body.escalation === undefined || typeof body.escalation === 'string' && body.escalation.length < 80) &&
      (body.op === 'analyze' ? body.resultId === undefined : typeof body.resultId === 'string' && uuid.test(body.resultId))) {
    return answer(await service.analyze({ db, scope, provider, capability: body.capability, subject: body.subject,
      readContext, adapters, operationId: body.operationId, escalation: body.escalation, signal: request.signal, resultId: body.resultId }));
  }
  if (body.op === 'update_settings' && known(body, ['op', 'settings', 'revision'])) {
    const updated = await store.update(body.settings, body.revision, service.registry);
    if (!updated) return answer({ error: 'Invalid settings or settings changed. Reload and review before saving.' }, 409);
    await store.prune(Date.now(), body.settings);
    return answer({ settings: await store.settings() });
  }
  if (body.op === 'test_connection' && known(body, ['op', 'model'])) {
    return answer(await service.health({ scope, provider, modelId: body.model, signal: request.signal }));
  }
  if (body.op === 'feedback' && known(body, ['op', 'resultId', 'value']) &&
      typeof body.resultId === 'string' && uuid.test(body.resultId) && ['helpful', 'unhelpful'].includes(body.value)) {
    const updated = await store.feedback(body.resultId, body.value, Date.now());
    return updated ? answer({ saved: true }) : answer({ error: 'Result unavailable' }, 404);
  }
  return answer({ error: 'Invalid intelligence operation' }, 400);
}

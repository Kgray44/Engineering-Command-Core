import { intelligenceState as state, invokeCapability } from './index.mjs';
import { selectModel, PRICE_CARD, ROUTABLE_MODELS, upperCharge, observedCharge } from './pricing.mjs';
import { createIntelligenceStore } from './store.mjs';
import { digest, isApprovedImage, redactPayload, redactText, utf8Size } from './security.mjs';
import { PROVIDER_ATTEMPTS } from './provider.mjs';

const DAY = 86400000;
const active = (policy, definition) => policy.enabled && policy.consent &&
  policy.enabledGroups[definition.group] === true && policy.enabledCapabilities[definition.id] === true;
const enabledData = (policy, definition) => (!definition.visual || policy.visual) && (!definition.restricted || policy.restricted);
const scopeKey = scope => JSON.stringify(scope);
const aliases = sources => sources.map(({ id, type, canonicalId, revision }) => [id, type, canonicalId, revision]);

function estimateAccounting(result, rates, ceiling, synthetic) {
  if (synthetic) return { charge: 0, held: 0, attempts: [] };
  const attempts = Array.isArray(result.attempts) ? result.attempts : [];
  let charge = 0;
  let held = 0;
  let observed = false;
  for (const attempt of attempts) {
    if (attempt.billing === 'none') continue;
    const estimate = observedCharge(attempt.usage, rates);
    if (estimate === null) held += ceiling;
    else {
      observed = true;
      charge += estimate;
      if (attempt.usage.cacheWriteTokens === null) {
        held += Math.ceil((rates.write - rates.input) * Math.max(0, attempt.usage.inputTokens - (attempt.usage.cachedTokens ?? 0)));
      }
    }
  }
  if (!Array.isArray(result.attempts)) held = ceiling * PROVIDER_ATTEMPTS;
  return { charge: observed ? charge : null, held, attempts };
}

export function createIntelligenceService({ registry, clock = Date.now, priceCard = PRICE_CARD }) {
  const pending = new Map();
  const healthAttempts = new Map();
  async function prepare({ definition, db, scope, subject, signal, policy, model, readContext, adapters, synthetic, requestedAt, retrievalPlan, planningUnavailable }) {
    try {
      // The preparation and admission checks use the same UTF-8 envelope measurement.
      const textSize = (input, refs) => utf8Size(JSON.stringify([input, refs, definition.prompt, definition.outputSchema])) + 1024;
      const fitsTextInput = (input, refs) => textSize(redactPayload(input), refs) <= model.inputTokens;
      const snapshot = await definition.prepare({ db, scope, subject, signal, policy, readContext, adapters, requestedAt, fitsTextInput, retrievalPlan, planningUnavailable, privacy: {
        visual: policy.visual, restricted: policy.restricted, synthetic,
      } });
      if (!snapshot || !Array.isArray(snapshot.sources) || snapshot.sources.length > 40 ||
          !snapshot.sources.every(ref => ref && ['id', 'type', 'canonicalId', 'revision'].every(key =>
            typeof ref[key] === 'string' && ref[key].length > 0 && ref[key].length <= 250) &&
            /^[A-Za-z][A-Za-z0-9_.:-]{0,179}$/.test(ref.id) && redactText(ref.id) === ref.id) ||
          new Set(snapshot.sources.map(ref => ref.id)).size !== snapshot.sources.length) {
        return state('SOURCE_UNAVAILABLE');
      }
      const images = snapshot.images ?? [];
      if (!Array.isArray(images) || images.length > 4 || (images.length && (!definition.visual || !policy.visual ||
          !images.every(image => isApprovedImage(image, snapshot.sources) && (synthetic || image.synthetic !== true))))) return state('DATA_RESTRICTED');
      const prepared = {
        ...snapshot, input: redactPayload(snapshot.input), images,
        sources: snapshot.sources.map(({ id, type, canonicalId, revision }) => ({ id, type, canonicalId, revision })),
        coverage: (planningUnavailable ? 'Evidence planner was unavailable. ' : '') +
          (typeof snapshot.coverage === 'string' ? redactText(snapshot.coverage) : 'Selected evidence'),
      };
      // For bounded short-context text, count UTF-8 bytes plus framing, and reserve conservatively for low-detail images.
      const estimatedInput = textSize(prepared.input, prepared.sources.map(ref => ref.id)) + images.length * 4096;
      if (estimatedInput > model.inputTokens) return state('NOT_ELIGIBLE');
      const fingerprint = await digest([scope, definition.stage ? [definition.id, definition.stage] : definition.id, definition.promptVersion, definition.schemaVersion, model,
        priceCard.version, priceCard.rates[model.id], policy.revision, aliases(prepared.sources), prepared.input,
        await Promise.all(images.map(image => digest([image.ref, image.dataUrl]))), ...(planningUnavailable ? [true] : [])]);
      return { prepared, fingerprint, estimatedInput };
    } catch {
      return state(signal?.aborted ? 'CANCELLED' : 'SOURCE_UNAVAILABLE');
    }
  }

  async function analyze({ db, scope, provider, capability, subject, operationId = null, escalation = null, signal, resultId = null, cacheOnly = false, readContext, adapters }) {
    if (signal?.aborted) return state('CANCELLED');
    const definition = registry.get(capability);
    if (!definition || !definition.validateSubject(subject)) return state('NOT_ELIGIBLE');
    const store = createIntelligenceStore(db, scope, priceCard);
    const policy = await store.settings();
    if (!active(policy, definition)) return state('DISABLED');
    if (!enabledData(policy, definition)) return state('DATA_RESTRICTED');
    const model = selectModel(policy, definition, escalation);
    if (!model) return state('NOT_ELIGIBLE');
    const context = { db, scope, subject, signal, policy, readContext, adapters, synthetic: provider?.synthetic === true };
    let retrievalPlan;
    let retrievalPlanResultId;
    if (definition.planner) {
      const planner = definition.planner;
      const planModel = selectModel(policy, planner, null);
      if (!planModel) return state('NOT_ELIGIBLE');
      const original = resultId ? await store.resultPlan(resultId, capability, clock()) : null;
      if (resultId && !original?.planType) return state('STALE');
      if (original?.planType === 'null') retrievalPlanResultId = null;
      else {
        const plan = await runDefinition({ ...context, definition: planner, model: planModel, requestedAt: clock() }, {
          store, provider, capability, operationId: cacheOnly || resultId ? null : 'plan:' + (operationId ?? crypto.randomUUID()),
          resultId: original?.planId ?? null, cacheOnly: cacheOnly || Boolean(resultId),
        });
        if (plan.state !== 'READY' && !['INVALID_OUTPUT', 'UNAVAILABLE', 'TIMEOUT'].includes(plan.state)) return plan;
        retrievalPlan = plan.value;
        retrievalPlanResultId = plan.id ?? null;
      }
    }
    return runDefinition({ ...context, definition, model, requestedAt: clock(), retrievalPlan,
      retrievalPlanResultId, planningUnavailable: retrievalPlanResultId === null }, {
      store, provider, capability, operationId, resultId, cacheOnly,
    });
  }

  async function runDefinition(context, { store, provider, capability, operationId, resultId, cacheOnly }) {
    const { definition, policy, model, signal, scope, retrievalPlanResultId } = context;
    const snapshot = await prepare(context);
    if (snapshot.state) return snapshot;
    const { prepared, fingerprint, estimatedInput } = snapshot;
    const now = clock();
    const readCached = async cached => {
      if (!cached) return null;
      if ((await store.settings()).revision !== policy.revision) return state('STALE');
      const { retrievalPlanResultId: _planId, ...result } = JSON.parse(cached.result_json);
      if (resultId === null && !cacheOnly) await store.cacheHit({ capability, fingerprint, now, model: result.model });
      return { ...result, cached: true };
    };
    if (resultId) return await readCached(await store.lookup(fingerprint, now, resultId)) ?? state('STALE');
    if (!operationId) {
      const cached = await readCached(await store.lookup(fingerprint, now));
      if (cached) return cached;
    } else {
      const existing = await store.byOperation(operationId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) return state('NOT_ELIGIBLE');
        if (existing.result_json && existing.expires_at > now) return readCached(existing);
        return state(existing.state === 'READY' ? 'STALE' : existing.state);
      }
    }
    if (cacheOnly) return state('NOT_ELIGIBLE');
    if (!provider?.configured) return state('NOT_CONFIGURED');
    if (signal?.aborted) return state('CANCELLED');
    const key = JSON.stringify([scope, fingerprint, operationId]);
    if (pending.has(key)) return pending.get(key);
    const run = async () => {
      await store.recover(now);
      await store.prune(now, policy);
      const id = crypto.randomUUID();
      const rates = priceCard.rates[model.id];
      const ceiling = upperCharge(rates, estimatedInput, model.maxOutputTokens);
      const reservation = provider.synthetic ? 0 : ceiling * PROVIDER_ATTEMPTS;
      const claim = await store.reserve({ id, operationId, capability, fingerprint, model, now, estimate: reservation, policy,
        planning: definition.stage === 'plan' });
      if (!claim) {
        if (!operationId) {
          const cached = await readCached(await store.lookup(fingerprint, clock()));
          if (cached) return cached;
        }
        const existing = operationId && await store.byOperation(operationId);
        if (existing) {
          if (existing.fingerprint !== fingerprint) return state('NOT_ELIGIBLE');
          if (existing.result_json && existing.expires_at > clock()) return readCached(existing);
          return state(existing.state === 'READY' ? 'STALE' : existing.state);
        }
        if (await store.active(fingerprint, clock())) return state('RUNNING');
        if ((await store.settings()).revision !== policy.revision) return state('STALE');
        const usage = await store.usage(now);
        const applicationUsed = usage.breakdown.reduce((sum, row) => sum + row.estimatedCharge + row.uncertainCharge + row.reserved, 0);
        return state(usage.used + reservation > policy.monthlyLimit ||
          applicationUsed + reservation > (policy.applicationLimit ?? policy.monthlyLimit) ? 'BUDGET_EXHAUSTED' : 'RATE_LIMITED');
      }
      const called = await invokeCapability({ definition, prepared, model, provider, signal,
        sanitizeOutput: value => redactPayload(value, 0, false) }).catch(() => state('INVALID_OUTPUT'));
      const completed = clock();
      const { usage, attempts: _attempts, ...result } = called;
      const reviewed = result.state === 'READY' && !signal?.aborted ? await prepare(context) : null;
      const current = await store.settings();
      const samePolicy = current.revision === policy.revision;
      const unchanged = reviewed?.fingerprint === fingerprint;
      const updatedPresentation = samePolicy && reviewed?.prepared && !unchanged
        ? definition.presentChangedAnswer?.(result.presentation, prepared, reviewed.prepared) : null;
      const accepted = samePolicy && (unchanged || updatedPresentation);
      const outcome = result.state === 'READY' && !accepted ? 'STALE' : result.state;
      const details = outcome === 'READY'
        ? { ...result, ...(updatedPresentation && { presentation: updatedPresentation }),
          id, capability, state: outcome, cached: false, createdAt: new Date(completed).toISOString(),
          schemaVersion: definition.schemaVersion, promptVersion: definition.promptVersion } : null;
      const accounting = estimateAccounting(called, rates, ceiling, provider.synthetic === true);
      const storedResult = details && (retrievalPlanResultId === undefined ? details : { ...details, retrievalPlanResultId });
      const committed = await store.settle(id, { ...accounting, usage, latency: completed - now, state: outcome,
        now: completed, result: storedResult, expires: details ? completed + policy.resultDays * DAY : null });
      if (!committed || signal?.aborted) return state(signal?.aborted ? 'CANCELLED' : 'STALE');
      return outcome === 'READY' ? details : state(outcome);
    };
    const operation = run();
    pending.set(key, operation);
    try { return await operation; }
    finally { pending.delete(key); }
  }

  async function health({ scope, provider, modelId, signal }) {
    if (!provider?.configured) return state('NOT_CONFIGURED');
    if (!ROUTABLE_MODELS.includes(modelId)) return state('NOT_ELIGIBLE');
    const now = clock();
    for (const [key, record] of healthAttempts) if (now - record.at > 15000) healthAttempts.delete(key);
    const key = scopeKey(scope);
    if (healthAttempts.has(key)) return state('RATE_LIMITED');
    healthAttempts.set(key, { at: now });
    const result = await provider.health({ model: { id: modelId }, signal });
    return state(result.state, { model: modelId, synthetic: provider.synthetic === true });
  }

  return Object.freeze({ analyze, health, registry, priceCard });
}

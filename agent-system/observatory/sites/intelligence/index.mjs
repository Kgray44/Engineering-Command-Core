import { compileSchema } from './schema.mjs';

export const MODEL_TIERS = Object.freeze(['routine', 'analytical', 'complex', 'exceptional']);
export const INTELLIGENCE_STATES = Object.freeze([
  'NOT_CONFIGURED', 'DISABLED', 'NOT_ELIGIBLE', 'QUEUED', 'RUNNING', 'READY', 'STALE', 'SUPERSEDED',
  'RATE_LIMITED', 'BUDGET_EXHAUSTED', 'DATA_RESTRICTED', 'SOURCE_UNAVAILABLE', 'REFUSED',
  'INVALID_OUTPUT', 'FAILED', 'CANCELLED', 'TIMEOUT', 'UNAVAILABLE',
]);
const opaqueAlias = /^[A-Za-z][A-Za-z0-9_.:-]{0,179}$/;
const providerErrors = new Set([
  'NOT_CONFIGURED', 'NOT_ELIGIBLE', 'RATE_LIMITED', 'REFUSED', 'INVALID_OUTPUT', 'FAILED',
  'CANCELLED', 'TIMEOUT', 'UNAVAILABLE',
]);
const validateSource = compileSchema({
  type: 'object', additionalProperties: false, required: ['id', 'type', 'canonicalId', 'revision'],
  properties: Object.fromEntries(['id', 'type', 'canonicalId', 'revision'].map(key =>
    [key, { type: 'string', minLength: 1, maxLength: 250 }])),
});

export function bindIntelligenceScope({ applicationId, repository, owner, namespace }) {
  if (typeof applicationId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(applicationId) ||
      typeof repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
      typeof owner !== 'string' || !owner || owner.length > 250 || typeof namespace !== 'string' ||
      !/^(live|verification:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(namespace)) {
    throw new TypeError('Invalid server intelligence scope');
  }
  return Object.freeze({ applicationId, repository, owner, namespace });
}

function freezeSchema(schema) {
  for (const value of Object.values(schema)) if (value && typeof value === 'object') freezeSchema(value);
  return Object.freeze(schema);
}

export function createCapabilityRegistry() {
  const capabilities = new Map();
  function compile(definition) {
    const { id, label, group, tier, prompt, promptVersion, schemaVersion, subjectSchema, outputSchema, prepare } = definition;
    if (!/^INT-\d{2}$/.test(id) || !label || !/^[a-z][a-z-]+$/.test(group) || !MODEL_TIERS.includes(tier) ||
        typeof prompt !== 'string' || !prompt.trim() || ![promptVersion, schemaVersion].every(n => Number.isSafeInteger(n) && n > 0) ||
        typeof prepare !== 'function' || outputSchema?.type !== 'object' || subjectSchema?.type !== 'object') {
      throw new TypeError('Invalid intelligence capability');
    }
    const envelope = freezeSchema({
      type: 'object', additionalProperties: false, required: ['data', 'refs'], properties: {
        data: structuredClone(outputSchema),
        refs: { type: 'array', maxItems: 40, items: { type: 'string', minLength: 1, maxLength: 250 } },
      },
    });
    return Object.freeze({
      ...definition, outputSchema: envelope, validateOutput: compileSchema(envelope, true),
      validateSubject: compileSchema(structuredClone(subjectSchema)),
    });
  }
  return Object.freeze({
    register(definition) {
      if (capabilities.has(definition.id)) throw new Error('Duplicate intelligence capability: ' + definition.id);
      const { planner, ...answer } = definition;
      const registered = compile({ ...answer, ...(planner && { planner: compile({ ...planner,
        id: answer.id, label: answer.label, group: answer.group, subjectSchema: answer.subjectSchema, stage: 'plan',
      }) }) });
      capabilities.set(registered.id, registered);
      return registered;
    },
    get: id => capabilities.get(id),
    list: () => [...capabilities.values()].map(({ id, label, group, tier, visual }) => ({ id, label, group, tier, visual: visual === true })),
  });
}

export function createMockProvider(reply = { state: 'UNAVAILABLE' }) {
  return Object.freeze({
    configured: true,
    synthetic: true,
    health: async () => ({ state: 'READY', synthetic: true }),
    generate: async request => typeof reply === 'function' ? reply(request) : structuredClone(reply),
  });
}

export function intelligenceState(state, details = {}) {
  return { ...details, state, advisory: true };
}

export async function invokeCapability({ definition, prepared, model, provider, signal, sanitizeOutput = value => value }) {
  if (!provider?.configured) return intelligenceState('NOT_CONFIGURED');
  if (signal?.aborted) return intelligenceState('CANCELLED');
  if (!prepared || !Array.isArray(prepared.sources) || prepared.sources.length > 40 ||
      !prepared.sources.every(ref => validateSource(ref) && opaqueAlias.test(ref.id)) ||
      new Set(prepared.sources.map(ref => ref.id)).size !== prepared.sources.length) {
    return intelligenceState('SOURCE_UNAVAILABLE');
  }
  let reply;
  try {
    reply = await provider.generate({
      instruction: definition.prompt, input: prepared.input, images: prepared.images,
      sources: prepared.sources.map(ref => ref.id), schemaName: definition.id.replace('-', '_') + (definition.stage === 'plan' ? '_plan' : ''),
      schema: definition.outputSchema, model, signal,
    });
  } catch {
    return intelligenceState(signal?.aborted ? 'CANCELLED' : 'UNAVAILABLE');
  }
  const accounting = { usage: reply?.usage, attempts: reply?.attempts, synthetic: provider.synthetic === true };
  if (reply?.state && reply.state !== 'READY') {
    return intelligenceState(providerErrors.has(reply.state) ? reply.state : 'UNAVAILABLE', accounting);
  }
  const output = reply?.output;
  const manifest = new Map(prepared.sources.map(ref => [ref.id, ref]));
  if (!definition.validateOutput(output) || output.refs.some(id => !manifest.has(id))) {
    return intelligenceState('INVALID_OUTPUT', accounting);
  }
  const value = sanitizeOutput(output.data);
  if (!definition.validateOutput({ data: value, refs: output.refs }) ||
      (definition.acceptOutput && definition.acceptOutput(value, prepared, output.refs) !== true)) {
    return intelligenceState('INVALID_OUTPUT', accounting);
  }
  const refs = [...new Set([...output.refs, ...(definition.referenceIds?.(value, prepared) ?? [])])];
  if (refs.some(id => !manifest.has(id))) return intelligenceState('INVALID_OUTPUT', accounting);
  const sources = refs.map(id => manifest.get(id));
  return intelligenceState('READY', {
    value, sources: definition.presentSources?.(sources, prepared) ?? sources, coverage: prepared.coverage,
    model: model.id, tier: model.tier, ...accounting,
    ...(definition.present ? { presentation: sanitizeOutput(definition.present(value, prepared)) } : {}),
  });
}

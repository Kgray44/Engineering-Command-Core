// Standard, short-context USD per million tokens. Versioned independently of routing.
export const PRICE_CARD = Object.freeze({
  version: 'openai-standard-2026-12-10',
  rates: Object.freeze({
    'gpt-6-luna': Object.freeze({ input: 0.10, cached: 0.01, write: 0.125, output: 0.50 }),
    'gpt-6.1-terra': Object.freeze({ input: 1, cached: 0.05, write: 1.25, output: 5 }),
    'gpt-6.2-sol': Object.freeze({ input: 2, cached: 0.10, write: 2.50, output: 10 }),
    'gpt-6.2-astra': Object.freeze({ input: 8, cached: 0.40, write: 10, output: 40 }),
  }),
});
export function resolvePriceCard(card = PRICE_CARD) {
  if (!card || typeof card.version !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(card.version) ||
      !card.rates || Object.keys(card.rates).length !== Object.keys(PRICE_CARD.rates).length) {
    throw new Error('Invalid Intelligence pricing version');
  }
  const rates = Object.fromEntries(Object.keys(PRICE_CARD.rates).map(model => {
    const rate = card.rates[model];
    const fields = ['input', 'cached', 'write', 'output'];
    if (!rate || !fields.every(field => Number.isFinite(rate[field]) && rate[field] >= 0 && rate[field] <= 1000) ||
        rate.cached > rate.input || rate.write < rate.input) throw new Error('Invalid Intelligence pricing rate');
    return [model, Object.freeze(Object.fromEntries(fields.map(field => [field, rate[field]])))];
  }));
  return Object.freeze({ version: card.version, rates: Object.freeze(rates) });
}
const defaults = {
  routine: { id: 'gpt-6-luna', effort: 'none', inputTokens: 12000, maxOutputTokens: 900 },
  analytical: { id: 'gpt-6.1-terra', effort: 'low', inputTokens: 24000, maxOutputTokens: 2200 },
  complex: { id: 'gpt-6.2-sol', effort: 'low', inputTokens: 40000, maxOutputTokens: 3200 },
  exceptional: { id: 'gpt-6.2-astra', effort: 'medium', inputTokens: 60000, maxOutputTokens: 4500 },
};
export const DEFAULT_MODELS = Object.freeze(Object.fromEntries(Object.entries(defaults).map(([tier, model]) =>
  [tier, Object.freeze({ ...model, tier })])));
export const ROUTABLE_MODELS = Object.freeze(Object.keys(PRICE_CARD.rates));

// One microdollar per dollar-per-million token. Reserve using the higher cache-write rate.
export const upperCharge = (rates, input, output) => Math.ceil(Math.max(rates.input, rates.write) * input + rates.output * output);
export function observedCharge(usage, rates) {
  if (usage?.inputTokens == null || usage.outputTokens == null) return null;
  const cached = usage.cachedTokens ?? 0;
  const writes = usage.cacheWriteTokens;
  return Math.ceil((usage.inputTokens - cached - (writes ?? 0)) * rates.input + cached * rates.cached +
    (writes ?? 0) * rates.write + usage.outputTokens * rates.output);
}

export function selectModel(settings, capability, escalation) {
  let tier = capability.tier;
  if (escalation) {
    if (!settings.escalation || !Array.isArray(capability.escalateFor) || !capability.escalateFor.includes(escalation)) return null;
    tier = tier === 'routine' ? 'analytical' : tier === 'analytical' ? 'complex' : 'exceptional';
  }
  if (tier === 'exceptional' && !settings.escalation) return null;
  const base = DEFAULT_MODELS[tier];
  const id = settings.routing === 'explicit' ? settings.models[tier] : base.id;
  if (!ROUTABLE_MODELS.includes(id)) return null;
  const expensive = ROUTABLE_MODELS.indexOf(id) > ROUTABLE_MODELS.indexOf(base.id);
  if (expensive && !settings.escalation) return null;
  const effort = base.effort === 'none' && ROUTABLE_MODELS.indexOf(id) >= 2 ? 'low' : base.effort;
  const inputTokens = Math.max(base.inputTokens, capability.inputTokens ?? base.inputTokens);
  const maxOutputTokens = Math.max(base.maxOutputTokens, capability.maxOutputTokens ?? base.maxOutputTokens);
  return { ...base, id, effort, inputTokens, maxOutputTokens, escalated: Boolean(escalation || expensive) };
}

import { MODEL_TIERS } from './index.mjs';
import { DEFAULT_MODELS, PRICE_CARD, ROUTABLE_MODELS } from './pricing.mjs';

const scopeWhere = 'application = ? AND repository = ? AND owner = ? AND namespace = ?';
const scopeValues = scope => [scope.applicationId, scope.repository, scope.owner, scope.namespace];
const day = 86400000;
export const monthOf = now => new Date(now).toISOString().slice(0, 7);
const maxBudget = 1000000000;
export const DEFAULT_SETTINGS = Object.freeze({
  enabled: false, consent: false, enabledGroups: {}, enabledCapabilities: {},
  monthlyLimit: 15000000, applicationLimit: null, routing: 'automatic',
  models: Object.fromEntries(MODEL_TIERS.map(tier => [tier, DEFAULT_MODELS[tier].id])),
  escalation: false, visual: false, restricted: false, resultDays: 90, usageDays: 365,
});

function validSettings(settings, registry) {
  if (!settings || typeof settings !== 'object' ||
      Object.keys(settings).length !== Object.keys(DEFAULT_SETTINGS).length ||
      !Object.keys(DEFAULT_SETTINGS).every(key => Object.hasOwn(settings, key))) return false;
  const booleans = ['enabled', 'consent', 'escalation', 'visual', 'restricted'];
  const flags = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, enabled]) => allowed.includes(key) && typeof enabled === 'boolean');
  const bounded = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  const ids = registry.list();
  // Permit retained flags for capabilities removed in a rollback, with bounded keys.
  const known = (value, knownIds, pattern) => flags(value, [...knownIds, ...Object.keys(value ?? {}).filter(key => pattern.test(key))]) &&
    Object.keys(value).length <= 100;
  return booleans.every(key => typeof settings[key] === 'boolean') &&
    (!settings.enabled || settings.consent) &&
    known(settings.enabledGroups, ids.map(item => item.group), /^[a-z][a-z-]{1,30}$/) &&
    known(settings.enabledCapabilities, ids.map(item => item.id), /^INT-\d{2}$/) &&
    bounded(settings.monthlyLimit, 0, maxBudget) &&
    (settings.applicationLimit === null || bounded(settings.applicationLimit, 0, maxBudget)) &&
    ['automatic', 'explicit'].includes(settings.routing) && settings.models && typeof settings.models === 'object' &&
    Object.keys(settings.models).length === MODEL_TIERS.length &&
    MODEL_TIERS.every(tier => ROUTABLE_MODELS.includes(settings.models[tier])) &&
    bounded(settings.resultDays, 1, 365) && bounded(settings.usageDays, 31, 730);
}

export function createIntelligenceStore(db, scope, priceCard = PRICE_CARD) {
  const scopeArgs = scopeValues(scope);
  const scoped = (sql, ...args) => db.prepare(sql).bind(...scopeArgs, ...args);
  async function settings() {
    const record = await scoped('SELECT revision, document FROM intelligence_settings WHERE ' + scopeWhere).first();
    return record ? { revision: record.revision, ...JSON.parse(record.document) }
      : { revision: 0, ...structuredClone(DEFAULT_SETTINGS) };
  }
  async function update(next, revision, registry) {
    if (!validSettings(next, registry) || !Number.isSafeInteger(revision) || revision < 0) return null;
    const document = JSON.stringify(next);
    if (revision === 0) return scoped('INSERT OR IGNORE INTO intelligence_settings VALUES (?, ?, ?, ?, 1, ?) RETURNING revision', document).first();
    return db.prepare('UPDATE intelligence_settings SET revision = revision + 1, document = ? WHERE ' + scopeWhere +
      ' AND revision = ? RETURNING revision').bind(document, ...scopeArgs, revision).first();
  }
  async function recover(now) {
    await db.prepare("UPDATE intelligence_requests SET state = 'FAILED', finished_at = ?, held = reserved, reserved = 0 WHERE " +
      scopeWhere + " AND state = 'RUNNING' AND started_at < ?").bind(now, ...scopeArgs, now - 600000).run();
  }
  async function prune(now, policy) {
    await scoped("DELETE FROM intelligence_requests WHERE " + scopeWhere + " AND state <> 'RUNNING' AND started_at < ?",
      now - policy.usageDays * day).run();
    await scoped('UPDATE intelligence_requests SET result_json = NULL WHERE ' + scopeWhere +
      ' AND result_json IS NOT NULL AND (expires_at <= ? OR started_at < ?)', now, now - policy.resultDays * day).run();
  }
  const byOperation = id => scoped('SELECT id, state, fingerprint, result_json, expires_at FROM intelligence_requests WHERE ' +
    scopeWhere + ' AND operation_id = ?', id).first();
  const lookup = (key, now, id = null) => scoped('SELECT id, result_json FROM intelligence_requests WHERE ' + scopeWhere +
    " AND fingerprint = ? AND state = 'READY' AND result_json IS NOT NULL AND expires_at > ? AND (? IS NULL OR id = ?) ORDER BY finished_at DESC LIMIT 1",
    key, now, id, id).first();
  const active = (key, now) => scoped("SELECT id FROM intelligence_requests WHERE " + scopeWhere +
    " AND fingerprint = ? AND (state = 'RUNNING' OR (held > 0 AND started_at > ?)) LIMIT 1", key, now - 60000).first();

  async function reserve({ id, operationId, capability, fingerprint, model, now, estimate, policy, planning = false }) {
    const month = monthOf(now);
    // A single conditional write serializes admission in D1, SQLite and the existing Sites bridge.
    return db.prepare(`INSERT OR IGNORE INTO intelligence_requests
      (id, application, repository, owner, namespace, capability, fingerprint, operation_id, month,
       started_at, state, mode, model, price_version, escalated, reserved)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RUNNING', 'inference', ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM intelligence_settings WHERE ${scopeWhere} AND revision = ?)
      AND (SELECT COALESCE(SUM(reserved + held + COALESCE(charge, 0)), 0)
        FROM intelligence_requests WHERE namespace = ? AND month = ?) + ? <= ?
      AND (SELECT COALESCE(SUM(reserved + held + COALESCE(charge, 0)), 0)
        FROM intelligence_requests WHERE ${scopeWhere} AND month = ?) + ? <= ?
      AND (SELECT COUNT(*) FROM intelligence_requests WHERE ${scopeWhere} AND state = 'RUNNING') < 2
      AND (SELECT COUNT(*) FROM intelligence_requests WHERE ${scopeWhere} AND mode = 'inference' AND started_at > ?
        AND COALESCE(operation_id LIKE 'plan:%', 0) = ?) < 12
      AND NOT EXISTS (SELECT 1 FROM intelligence_requests WHERE ${scopeWhere} AND fingerprint = ? AND held > 0 AND started_at > ?)
      AND (? IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM intelligence_requests WHERE ${scopeWhere} AND fingerprint = ? AND state = 'READY' AND result_json IS NOT NULL AND expires_at > ?))
      RETURNING id`).bind(id, ...scopeArgs, capability, fingerprint, operationId, month, now, model.id,
      priceCard.version, Number(model.escalated), estimate, ...scopeArgs, policy.revision, scope.namespace, month,
      estimate, policy.monthlyLimit, ...scopeArgs, month, estimate, policy.applicationLimit ?? policy.monthlyLimit,
      ...scopeArgs, ...scopeArgs, now - 60000, Number(planning), ...scopeArgs, fingerprint, now - 60000,
      operationId, ...scopeArgs, fingerprint, now).first();
  }
  async function usage(now) {
    const { results } = await scoped(`SELECT capability, model,
      SUM(mode = 'inference') AS requests, SUM(mode = 'cache') AS cacheHits,
      SUM(state NOT IN ('RUNNING', 'READY', 'STALE')) AS failures, SUM(escalated) AS escalations,
      SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens, SUM(cached_tokens) AS cachedTokens,
      SUM(reasoning_tokens) AS reasoningTokens, SUM(COALESCE(charge, 0)) AS estimatedCharge,
      SUM(held) AS uncertainCharge, SUM(reserved) AS reserved, SUM(
        mode = 'inference' AND state <> 'RUNNING' AND (input_tokens IS NULL OR output_tokens IS NULL)) AS missingUsage,
      ROUND(AVG(latency)) AS averageLatencyMs, SUM(COALESCE(json_array_length(attempts), 0)) AS attempts
      FROM intelligence_requests WHERE ${scopeWhere} AND month = ? GROUP BY capability, model`, monthOf(now)).all();
    const budget = await db.prepare(`SELECT COALESCE(SUM(reserved + held + COALESCE(charge, 0)), 0) AS used
      FROM intelligence_requests WHERE namespace = ? AND month = ?`).bind(scope.namespace, monthOf(now)).first();
    return { month: monthOf(now), application: scope.applicationId, used: budget.used, breakdown: results, pricing: priceCard.version };
  }
  return {
    settings, update, recover, prune, byOperation, lookup, active, reserve, usage,
    resultPlan(resultId, capability, now) {
      return scoped(`SELECT json_extract(result_json, '$.retrievalPlanResultId') AS planId,
        json_type(result_json, '$.retrievalPlanResultId') AS planType FROM intelligence_requests WHERE ${scopeWhere}
        AND id = ? AND capability = ? AND state = 'READY' AND expires_at > ?`, resultId, capability, now).first();
    },
    cacheHit({ capability, fingerprint, model, now }) {
      return db.prepare(`INSERT INTO intelligence_requests (id, application, repository, owner, namespace, capability,
        fingerprint, month, started_at, finished_at, state, mode, model, price_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'READY', 'cache', ?, ?)`).bind(crypto.randomUUID(), ...scopeArgs,
        capability, fingerprint, monthOf(now), now, now, model, priceCard.version).run();
    },
    settle(id, { state, now, charge, held, usage, latency, attempts, result, expires }) {
      return db.prepare(`UPDATE intelligence_requests SET state = ?, finished_at = ?, reserved = 0, charge = ?, held = ?,
        input_tokens = ?, output_tokens = ?, cached_tokens = ?, reasoning_tokens = ?, latency = ?, attempts = ?,
        result_json = ?, expires_at = ? WHERE ${scopeWhere} AND id = ? AND state = 'RUNNING' RETURNING id`)
        .bind(state, now, charge, held, usage?.inputTokens ?? null, usage?.outputTokens ?? null, usage?.cachedTokens ?? null,
          usage?.reasoningTokens ?? null, latency, JSON.stringify(attempts), result && JSON.stringify(result), expires,
          ...scopeArgs, id).first();
    },
    feedback(id, value, now) {
      return db.prepare('UPDATE intelligence_requests SET feedback = ? WHERE ' + scopeWhere +
        ' AND id = ? AND result_json IS NOT NULL AND expires_at > ? RETURNING id').bind(value, ...scopeArgs, id, now).first();
    },
  };
}

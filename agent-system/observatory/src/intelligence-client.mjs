const messages = {
  NOT_CONFIGURED: 'Connect OpenAI in Intelligence settings to generate suggestions.',
  DISABLED: 'Enable this capability in Intelligence settings to generate suggestions.',
  BUDGET_EXHAUSTED: 'The monthly Intelligence budget has been reached.',
  RATE_LIMITED: 'Intelligence is busy. Try again shortly.',
  RUNNING: 'Analysis is already running. Request the result again in a moment.',
  STALE: 'The evidence or settings changed. Generate again using the current inputs.',
  DATA_RESTRICTED: 'The current privacy settings restrict this analysis.',
  SOURCE_UNAVAILABLE: 'The scoped source material is unavailable.',
  REFUSED: 'The provider declined this request.',
  INVALID_OUTPUT: 'The analysis did not pass validation. You can edit the Task directly or generate again.',
  TIMEOUT: 'The provider took too long to respond.',
  CANCELLED: 'Generation canceled.',
  NOT_ELIGIBLE: 'This request is outside the configured limits.',
};

export const intelligenceMessage = state => messages[state] ?? 'Intelligence is temporarily unavailable.';

export async function intelligenceRequest(body, headers, signal) {
  const response = await fetch('/api/intelligence', {
    method: body ? 'POST' : 'GET', signal, cache: 'no-store',
    headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error ?? 'Intelligence settings are unavailable.');
  return result;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { bindIntelligenceScope, createCapabilityRegistry, createMockProvider, invokeCapability } from './index.mjs';

test('feature-owned schema and scoped mock have the same advisory result contract', async () => {
  const registry = createCapabilityRegistry();
  registry.register({
    id: 'INT-02', label: 'CI interpretation', group: 'execution', tier: 'analytical',
    prompt: 'Summarize the evidence.', promptVersion: 1, schemaVersion: 1,
    subjectSchema: { type: 'object', additionalProperties: false, required: ['run'],
      properties: { run: { type: 'string' } } },
    outputSchema: { type: 'object', additionalProperties: false, required: ['summary'],
      properties: { summary: { type: 'string', maxLength: 100 } } },
    prepare: ({ scope, subject }) => ({
      input: { conclusion: 'failure' },
      sources: [{ id: 'run', type: 'ci-run', canonicalId: subject.run, revision: 'attempt-2' }],
      coverage: scope.applicationId,
    }),
  });
  const definition = registry.get('INT-02');
  assert.equal(definition.validateSubject({ run: '1234', namespace: 'live' }), false);
  const scope = bindIntelligenceScope({ applicationId: 'sample', repository: 'ecc/sample', owner: 'owner', namespace: 'live' });
  const prepared = await definition.prepare({ scope, subject: { run: '1234' } });
  const model = { id: 'synthetic', tier: 'analytical', maxOutputTokens: 500, effort: 'low' };
  const mock = createMockProvider(request => ({
    output: { data: { summary: 'A check failed.' }, refs: [request.sources[0]] },
  }));
  const result = await invokeCapability({ definition, prepared, model, provider: mock });
  assert.equal(result.state, 'READY');
  assert.equal(result.advisory, true);
  assert.deepEqual(result.sources, prepared.sources);
  assert.equal(result.value.summary, 'A check failed.');
  const forged = createMockProvider({ output: { data: { summary: 'A check failed.' }, refs: ['other-run'] } });
  assert.equal((await invokeCapability({ definition, prepared, model, provider: forged })).state, 'INVALID_OUTPUT');
  const malformed = createMockProvider({ output: { data: { summary: true }, refs: ['run'] } });
  assert.equal((await invokeCapability({ definition, prepared, model, provider: malformed })).state, 'INVALID_OUTPUT');
});

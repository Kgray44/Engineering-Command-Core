# ECC Intelligence service contract

Import server contracts from `agent-system/observatory/sites/intelligence/index.mjs`. Each feature package exports a function that registers its own capabilities. Register it once when constructing the shared Worker. Use ECC's authenticated application, repository, owner and verification namespace to bind scope after partition validation. Browser requests may supply a capability ID and its validated subject only. Keep application and permission checks in the trusted read adapter.

```js
export function registerExecutionIntelligence(registry) {
  registry.register({
    id: 'INT-02', label: 'CI interpretation', group: 'execution',
    tier: 'analytical', promptVersion: 1, schemaVersion: 1,
    prompt: 'Summarize observed failures. Mark unverified explanations as hypotheses.',
    subjectSchema: {
      type: 'object', additionalProperties: false, required: ['runId'],
      properties: { runId: { type: 'string', pattern: '^[0-9]+$' } },
    },
    outputSchema: {
      type: 'object', additionalProperties: false, required: ['summary'],
      properties: { summary: { type: 'string', maxLength: 1000 } },
    },
    async prepare({ db, scope, subject, signal }) {
      const run = await readScopedRun({ db, scope, subject, signal });
      if (!run) return null;
      return {
        input: { conclusion: run.conclusion },
        sources: [{ id: 'primary', type: 'ci-run', canonicalId: run.id, revision: run.attemptRevision }],
        coverage: 'Exact run and attempt',
      };
    },
  });
}
```

Use feature-owned, strict JSON object schemas. Set `additionalProperties: false` and list every property as required in output objects. Represent absent values using nullable types or empty arrays. The registry wraps model output as `{ data, refs }`. References are scoped aliases into the request manifest. The service resolves them to canonical source identities. Feature-specific entity IDs in `data` require an `acceptOutput(value, prepared)` check against the trusted projection. Keep trusted invariants in that check and update versions when changing schemas or prompts.

The shared provider contract is `{ configured, health({model, signal}), generate(request) }`. Requests carry a trusted instruction, minimized JSON input, source aliases, registered schema and name, model routing (`id`, `tier`, `effort`, `maxOutputTokens`) and optional abort signal. A feature that needs images opts in using `visual: true` and provides validated, approved image evidence from its server read adapter. Provider results return `{ output: { data, refs }, usage? }` or a normalized intelligence state. Provider adapters supply accounting when available, including tokens and individual attempts. Feature modules consume the shared service through scoped analysis. They do not call the provider directly.

Use `createMockProvider(({ sources }) => ({ output: { data: { summary: 'Fixture' }, refs: sources } }))` in synthetic qualification. The mock and real adapters go through the same output and evidence validation. Check `result.state` before using `result.value`. Results are advisory and separate from Task Engine, Verifier and integration authority. Missing credentials, disabled settings or provider failures leave the current workflows usable.

Run the executable contract example with `node --test sites/intelligence/contract.test.mjs` from `agent-system/observatory`.

The Core package owns the shared Worker inference route, common intelligence storage and the first intelligence migration. Define peer capabilities in separate files and add them through registration. Coordinate journal edits and shared application composition in the integration PR.

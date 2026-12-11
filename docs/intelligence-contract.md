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

## Shared Worker integration

Pass feature registrars in `createCommandCore({ intelligenceRegistrars: [registerExecutionIntelligence, …] })` or add a registrar import at the shared composition root when merging the feature. Keep definitions within each package. `createCommandCore({ intelligenceProvider: createMockProvider(...), … })` and the same fixture option on `startStage` inject a synthetic provider without environment credentials.

The private same-origin route is `/api/intelligence`. A GET returns `settings`, `configured`, `synthetic`, `capabilities`, `models` and `usage`. For POST send one of the following JSON objects. Use the existing verification header where required.

| Operation | Body fields |
| --- | --- |
| Analyze or reuse current result | `op: 'analyze'`, `capability`, `subject` |
| Deliberate regeneration | Same fields plus a fresh `operationId` UUID. Reuse it to retry the same operation. |
| Explicit eligible escalation | Same fields plus an `escalation` reason accepted by the capability’s `escalateFor` rule and settings |
| Read a current result | `op: 'get_result'`, `resultId`, `capability`, original `subject` and original escalation when used |
| Record feedback | `op: 'feedback'`, `resultId`, `value` of `helpful` or `unhelpful` |
| Test a configured model | `op: 'test_connection'`, `model` |
| Save settings | `op: 'update_settings'`, `settings` (document without revision), `revision` |

A ready result contains `id`, `state`, `advisory`, `value`, `sources`, `coverage`, `model`, `tier`, `synthetic`, `cached`, `createdAt`, `schemaVersion` and `promptVersion`. Capability modules can contribute a trusted display projection through `present(value, prepared)` and bind server-validated selection references through `referenceIds(value, prepared)`. A stale or unavailable analysis returns its state without a recommendation.

`createIntelligenceService({ registry })` is available from `sites/intelligence/service.mjs`. Internal callers pass already scoped `db`, `scope`, `provider`, `capability` and `subject` to `analyze`. When authorized code only needs an existing result, `cacheOnly: true` revalidates the fingerprint and can return fresh cache data without provider calls or reservations. The server can pass trusted request-local `adapters` and `readContext` into a feature’s `prepare` hook. Those objects remain server-side. Copy only the intended minimized projection into `prepared.input`. The browser cannot set either object.

Use opaque source aliases and keep exact canonical IDs and revisions in the manifest. The live read context carries the existing scoped read credential only in the live namespace. In verification only injected synthetic adapters are available. `prepare` receives `privacy.visual`, `privacy.restricted` and `privacy.synthetic`. A visual capability returns bounded approved entries as `images: [{ ref, dataUrl, approved: true, synthetic?: true }]`. Each `ref` must map to a visual source alias. Use approved PNG, JPEG or WebP data URLs. Pure fixtures must set `synthetic: true` so a production provider rejects them.

The Core package owns migration `0025_intelligence`, the route, accounting and provider. Coordinate later journal appends and shared application composition through the protected integration PR. See [owner setup and qualification](intelligence-core-and-task.md).

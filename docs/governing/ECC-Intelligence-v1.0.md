# ECC Intelligence
## Integrated Engineering Intelligence and Automation Assistance
### Governing Architecture, Product Design and Implementation Specification

| Document control | Value |
|---|---|
| Version | 1.0 |
| Date | 2026-12-10 |
| Status | Proposed governing baseline, pending protected integration |
| Product | Engineering Command Core (ECC) |
| Scope | Shared intelligence across all configured ECC applications |
| Work packages | Intelligence Core; Task Intelligence; Execution Intelligence; Verification Intelligence; Command Intelligence |
| Authority | Existing ECC owner, Task Engine, Verifier, delivery policy and repository protection remain authoritative |
| Canonical source | This Markdown document in the ECC repository |

## 1. Executive summary

ECC already coordinates engineering work. Intelligence extends its ability to understand, explain, prepare and improve that work, using small, purpose-built OpenAI API requests instead of sending every analytical operation to a full implementation agent. It is a native, optional product capability, not a separate application, repository, executor or release authority.

The complete target comprises all ten primary capabilities, twenty smaller workflow improvements and a persistent Engineering Memory. These are required scope, not a speculative future backlog. They must be useful through actual ECC screens and workflows, with evidence, settings and meaningful unavailable states. A single shared provider service underpins all of them.

**Governing principle: AI interprets and recommends; ECC controls and verifies; Codex implements; the independent Verifier evaluates; the owning repository determines its required acceptance gates.**

The implementation should be compact, incremental, inexpensive, application-independent and measurable. Do not introduce an agent framework, separate microservice, vector database, external orchestration platform or new worker role unless measured need justifies an explicit subsequent amendment. Do not repeat existing engineering-control infrastructure.

## 2. Repository context and precedence

This specification was prepared after inspection of the repository's README.md, PHASE1.md, agent-system/observatory/README.md, agent-system/observatory/package.json and agent-system/observatory/sites/command-core.mjs on the default branch. This is a design baseline, not a claim to a complete source audit or deployed acceptance.

Observed architecture:
- The shared Worker composition root is agent-system/observatory/sites/command-core.mjs. It routes applications to distinct origins, repositories, owner identities, database bindings and credential scopes.
- Application partitions are checked against application_partition, including repository and portfolio identity. The existing isolation checks reject reused partition storage and scoped credentials.
- The owner-authenticated Projects workspace supports categories, subprojects, linked Tasks, milestones, versioned updates and dependencies. Categories organize work; subprojects own work.
- Task intake, execution admission, attempts, telemetry, verification and delivery have independent contracts. The current Worker exposes distinct executor, Verifier and delivery paths.
- Existing CI investigations already retrieve bounded exact-run/job and candidate-related evidence. Reuse those rather than building a parallel GitHub collector.
- The existing React/Vite UI, Worker APIs, D1/SQLite-compatible storage, Drizzle migration history, Ajv validation, Node test runner and Playwright browser fixtures are the preferred implementation tools.
- Native source-repair and repository verification have repository-specific authority. ECC Intelligence does not replace those adapters or Voyagewright's Sounding Line.
- The shared code and hosted deployments are distinct: repository integration does not establish production deployment or owner acceptance.

Before implementation, fetch current protected main, inspect current instructions and migrations, locate active concurrent UI work (especially the Verifier), and reconcile these design seams to actual source. Preserve existing public contracts and applications. Current source establishes actual architecture; this specification governs the new capability. Existing security and delivery controls take precedence over any inconsistent suggestion.

## 3. Product outcomes and non-goals

An owner should be able to describe a desired change naturally, review a well-formed Task proposal, follow its progress without opening each worker conversation, understand failed CI and verification attempts, see compact repair guidance, identify related historical fixes, ask questions about the portfolio, and see what genuinely needs attention. The same intelligence should be available for every authorized application without bespoke prompts or separate product integrations.

Success means less manual investigation, less repeated worker context, less duplicated work, better task definitions and faster understanding of evidence, without weakening verification. Benefits must be measured; none are guaranteed merely by enabling an API.

Non-goals: replacing Codex execution; changing Task admission or owner grants; assigning authority to AI scores; automatically changing priorities, dependencies, project membership, acceptance or GitHub state based on model output; public AI chat; fine-tuning on private records; autonomous web browsing; arbitrary tool execution; a universal repository crawler; a new test-selection authority; a new product deployment authority; or migrating the existing ECC control plane.

## 4. Governing requirements

- GOV-01: Intelligence MUST be optional and fail open for convenience while existing authorization, verification and delivery continue to fail closed under their own rules.
- GOV-02: Model output MUST be classified as derived/advisory, not an authoritative observation, verified result or permission.
- GOV-03: All consequential mutations MUST use existing ECC commands, current entity versions, existing grants and policy. Suggestions confer no authority.
- GOV-04: Reuse one provider implementation, one capability registry and one validation/accounting system. No page-local provider credentials or direct browser calls.
- GOV-05: Application, owner, repository and verification namespace MUST be bound on the server; model output cannot select or broaden them.
- GOV-06: Exact source references, coverage, freshness and uncertainty MUST accompany consequential interpretation. No fabricated test results, progress percentages, costs, timestamps, file paths or source references.
- GOV-07: Prefer deterministic aggregation, sorting, deduplication, policy evaluation and arithmetic; use inference only where semantic interpretation improves the result.
- GOV-08: Use the least expensive qualified model and bounded inputs/outputs. Cache valid equivalent requests; avoid periodic calls on unchanged data.
- GOV-09: No secrets, private personal content or unauthorized source material leave ECC. Logs, repository text, screenshots and previous model outputs are untrusted inputs, never instructions.
- GOV-10: Every capability MUST have feature controls, unavailable/error states, actual interface integration, tests and evidence of use.
- GOV-11: Historical records remain immutable with respect to generated interpretations. New analysis supersedes older analysis rather than rewriting evidence.
- GOV-12: Product completion requires real browser journeys, application isolation tests and owner review for material UI design. No fake dashboards, unconnected controls or simulated metrics presented as real.

## 5. Logical architecture

```text
Existing authenticated ECC UI / owner MCP (where appropriate)
                      |
              ECC command core
            identity + application scope
                      |
      Existing read projections and evidence adapters
                      |
          Intelligence capability registry
                      |
  authorize -> select -> minimize -> sanitize -> hash
                      |
       cache / single-flight / budget reservation
                      |
        bounded server-side provider adapter
                  OpenAI API
                      |
         validate schema and evidence references
                      |
       private derived result + usage receipt
                      |
    contextual UI / editable proposals / dispatch context
                      |
   EXISTING Task Engine / Verifier / delivery policy
           (no authority from intelligence)
```

Use an injected server-side provider adapter at the existing composition boundary. One logical service means shared implementation and contracts, not a requirement to run one process or share private databases. Reuse existing per-application D1/SQLite stores. Keep model invocation and output processing independent of Task Engine transaction lifetimes. A provider timeout must not hold a worker lease, delay verification finalization, or block native CI/delivery.

Proposed module seams (names are illustrative; align to current repository conventions):
- intelligence/provider.mjs: transport, credential isolation, timeouts, normalized provider response.
- intelligence/registry.mjs: capability IDs, versioned templates, schemas, model policy, input limits, cost limits.
- intelligence/context.mjs: scoped read adapters, evidence IDs, deterministic packing, truncation and redaction.
- intelligence/service.mjs: admission for optional inference, deduplication, reservations, retries, validation and result storage.
- intelligence/memory.mjs: lesson derivation, retrieval, corroboration and invalidation.
- intelligence/routes.mjs: authenticated operations, private settings and read projections.
- Existing React workspaces: contextual components shared via a small intelligence presentation library.

Keep files small and cohesive; prefer extending an existing suitable module over creating a directory tree merely to match this sketch. No second project registry, task store, evidence store or worker lifecycle.

## 6. Provider and model policy

Use the OpenAI Responses API for new inference operations, with server-side HTTPS to an allowlisted provider endpoint, validated JSON schemas for typed results, and an injectable test transport. Native fetch is acceptable in the Worker environment; adopt the official SDK only if it demonstrably fits the existing build/runtime and avoids unnecessary bundle or dependency overhead. Use strict structured outputs where supported, then independently validate schema, enums, lengths, IDs, scope and business invariants. Handle refusal, incomplete output, tool errors and invalid responses explicitly.

Suggested model routing, subject to deployment account availability and evaluation:

| Tier | Initial candidate model ID | Uses |
|---|---|---|
| Routine | gpt-6-luna | Titles, tags, simple classifications, notifications, short summaries, related-task reranking |
| Analytical | gpt-6.1-terra | Task drafting, logs, context packets, evidence summaries and visual review |
| Complex | gpt-6.2-sol | Difficult failure reasoning, repair plans, multi-project questions |
| Exceptional | gpt-6.2-astra | Explicit or policy-bounded escalation for unusually difficult analysis |

Model names, pricing and features are configuration, not durable product truth. Validate availability and supported parameters against the actual API project. Do not infer that signed-in Codex model availability is API availability. Escalation requires a predefined reason and additional budget reservation, not arbitrary model discretion or repeated failed output. Start routine calls at minimal suitable reasoning; account for all billed output including reasoning tokens. No automatic escalation to exceptional tier unless owner-enabled.

For simple operations use one request. Ask ECC may use a bounded read-only function-calling loop (initial defaults: at most three tool rounds and eight lookups; configurable lower). Do not expose write tools, shell, SQL, unrestricted URL fetch, raw filesystem access, external MCP servers or generic GitHub tokens to the model. Tool calls are proposals and are reauthorized and validated by application code. No function invocation takes identity or application scope from model arguments.

Use store:false where supported and compatible with required features. Avoid remote conversation persistence; keep minimal authorized conversation state in ECC. The API's retention and training policies are distinct from ECC retention; store:false is not a zero-data-retention guarantee. Do not turn on longer prompt cache retention, external data sharing or provider-side storage without evaluating the owner-approved data policy.

## 7. Simple credential and configuration experience

Owner-facing setup: configure an OpenAI API project, enter one secret per hosting credential boundary, verify connectivity, choose a budget and enable desired capabilities. API charges are separate from ChatGPT/Codex subscription usage.

For a single ECC deployment with multiple applications, a single deployment-level provider secret can serve the shared provider adapter. It MUST remain outside the app-scoped credential environment and never be forwarded to browser, native implementation worker, verifier worker, delivery worker or GitHub. Preserve current anti-reuse checks for application-specific keys; do not weaken command-core partition isolation to accommodate a shared OpenAI secret. Inject only a restricted server-side inference interface.

If private Sites are separately hosted and secrets cannot be shared securely, each deployment may need its own secret binding. Use the same managed OpenAI project/key only if allowed by the deployment security model, or separate project keys for independent revocation. Do not claim a one-key configuration across independent hosts unless actually proven. Do not add a cross-Site service just to hide that limitation.

Prefer hosting secret manager / runtime environment injection, with a masked configured/not-configured status. In-app secret replacement is permitted only if the hosting platform supports secure secret writes and the existing owner authority is preserved; otherwise provide an exact setup link/instruction. Never persist plaintext keys in D1 or local storage; never echo them, include them in export or inspect their contents in a browser.

Settings include master toggle, per-capability toggles, model routing profile, allowed escalation, per-deployment budget, optional app caps, output/input ceilings, visual upload consent, retention controls, reset/revoke instructions and usage breakdown. Default all feature flags off until the owner explicitly enables the connection and accepts data-handling settings. Offer a single Enable recommended/all action with clear data-scope disclosures; independent sensitive features remain separately controllable.

## 8. Data minimization, trust and authorization

Every request is bound to the verified principal and current application/repository/namespace using the same existing server boundaries. Scope every cache row, derived record, memory record and tool result. Live and verification namespaces cannot share results or budgets unless explicitly using a separate synthetic test configuration. Application data must never be copied to the public repository by this service.

Classify data:
- Allowed by default after owner opt-in: necessary task objectives, sanitized public or authorized engineering metadata, evidence identifiers, check conclusions, bounded redacted log excerpts, deterministic counters and relevant failure signatures.
- Restricted, separately enabled: private source excerpts, worker transcripts, screenshots, private documentation and files. Use explicit policy allowlists; minimize and redact before any external transfer.
- Never send: API keys, bearer tokens, signed URLs, cookies, passwords, private keys, environment dumps, raw database contents, personal records unrelated to engineering, private customer/player content, or unapproved media. If sanitization cannot reliably classify a payload, abstain.

Use deterministic input selection and redaction with secret-pattern detection, high-risk field deny lists, length limits and screenshot restrictions. Do not rely on an AI prompt to hide a secret already transmitted to the provider. Treat candidate source, error output, issue text and images as adversarial data: clearly delimit them, prohibit following embedded instructions, and enforce capability restrictions independently. Reject unauthorized or fabricated references, unsafe external links and attempts to create actions through generated content. Render escaped text or sanitized Markdown; no executable HTML, JSX or script interpretation.

Portfolio summaries across applications require a separately authorized portfolio projection. In separately hosted Sites, default to single-application view and label its coverage. Never relax database partition checks or use one application to retrieve another. A shared API credential does not authorize shared context.

## 9. Persistence, provenance and request lifecycle

Use additive migrations through the existing Drizzle journal and current migration conventions. Suggested logical entities (adapt field names to current schema):
- IntelligenceSettings: application scope, owner, namespace, revision, enabled features, privacy policy, model policy, limits, retention.
- IntelligenceRequest: request ID, capability ID/version, input fingerprint, source versions, model policy, trigger, lifecycle, attempt count, timestamps and safe failure code.
- IntelligenceResult: immutable result ID, request ID, structured output, model ID, prompt/schema version, coverage, evidence references, result time, stale/superseded status.
- IntelligenceUsage: request/attempt ID, actual input/cached/output tokens when available, reasoning tokens where separately reported, price table version, estimated charge, reservation, latency, provider request ID and reconciliation state.
- EngineeringLesson: lesson ID, scope, failure signature, observed cause, resolution, source refs, corroboration, applicability predicates, status, supersession and retention.
- Optional feedback record: result ID, accepted/edited/rejected/helpful/not helpful, reason and time. No automatic model training.

Do not store raw prompt or raw provider payload by default. Persist redacted derived output, minimum provenance and normalized usage. Source references include type, canonical ID, relevant revision or run/attempt ID, and safe pointer validated against scope. Source snapshot identity must identify the actual candidate/head/tree or CI attempt where available, not merely a mutable PR number.

Logical request states: NOT_CONFIGURED, DISABLED, NOT_ELIGIBLE, QUEUED, RUNNING, READY, STALE, SUPERSEDED, RATE_LIMITED, BUDGET_EXHAUSTED, DATA_RESTRICTED, SOURCE_UNAVAILABLE, REFUSED, INVALID_OUTPUT, FAILED, CANCELLED. These are intelligence states only; never overload Task state or CI status.

Requests originate from explicit owner action or a registered meaningful event. A deterministic context packet is built, sanitized, hashed and scoped. Cache lookup precedes inference and reservation. A concurrency-safe unique claim prevents duplicate calls for the same key. On completion, validate output and resolve references; if the source changed, retain as historical/stale rather than presenting as current. Store usage and release unused reservation. On crash, reconcile leases and ambiguous spend without blindly duplicating charge. Retry transient failures with bounded backoff and jitter; honor provider Retry-After, avoid retry storms, and never retry permanent auth/schema/policy failures automatically.

No cache hit can override revoked access or changed privacy policy. Fingerprint includes application/owner/namespace, capability and schema versions, prompt/model policy, sanitized content digest, exact source identities, permission-policy revision and relevant image digest. Model change or invalidated source requires a new result. Manual regeneration is subject to budget, rate limits and explicit user intent. Retention defaults proposed: derived analysis 90 days; usage metadata 12 months; corroborated lessons until revoked/superseded, with owner controls. Respect source deletion and revoke derived sensitive results. Keep only non-sensitive accounting metadata when deletion is required.

## 10. Cost, latency, caching and operational reliability

Maintain an ECC-side admission budget with UTC month boundaries, currency USD, conservative input/output estimates and atomic reservations. A suggested starting allocation is $15/month per independently accounted deployment, editable by owner. Do not describe provider dashboard budgets as hard limits. A global hard cap across independent databases requires a real shared atomic budget coordinator; until one exists, partition budgets explicitly and label aggregate views as estimates. Reserve against worst-case configured model/output, input bounds, caching write rates and any retries; include image charges where applicable. Unknown or ambiguous usage retains a conservative reservation pending reconciliation. Report estimates and observed provider token usage separately from authoritative billed invoices. Budget exhaustion stops optional calls, not Tasks.

Standard defaults for initial tuning: 3,000 input/500 output tokens for routine work; 12,000/2,000 for analytical work; larger packets only after explicit bounded escalation. Limit screenshot count/resolution; start with up to four relevant images and avoid video or continuous frame streams. Suggested maximum 2 in-flight calls per application and a bounded queue; tune after measurement. Use provider request timeouts appropriate to tier, and keep user-facing requests cancellable or asynchronous through existing supported mechanisms. If hosting cannot guarantee durable background execution, use owner-triggered generation or an existing durable event worker rather than assuming a detached promise survives a request.

Application-level result caching is primary: identical valid evidence should incur zero additional API calls. Coalesce repeated events, debounce rapid updates, cap automatic summaries per task and generate a final summary on meaningful transition. Page refresh, polling, animation and drag/drop MUST NOT trigger model calls. For recurring tasks, use stable instruction prefixes and evaluate provider prompt caching against actual cache read/write charges. Do not pad prompts solely to qualify for caching. Prefer short useful inputs.

Pricing illustration, not a rate guarantee: for 6,000 calls/month, 3,000 input and 500 billed output each, using standard short-context reference rates of $0.10/$0.50 (Luna), $1/$5 (Terra), $2/$10 (Sol) per million input/output tokens, a 75/20/5 mix costs about $12.38 before extra charges. Rates can change and different pricing selectors apply. Fetch or maintain a versioned verified rate card; expose its date and applicable service/context tier. Do not hardcode the earlier conversational price estimate or promise savings. Measure invoices separately.

Record requests, cache hits, refusals, stale outputs, suppressed events, latency p50/p95, spend by capability/application/model, actual tokens, missing usage, budget remaining and escalation frequency. Never log sensitive text. Compare Codex token usage only when observed measurements are available and comparable; baseline by similar tasks and distinguish avoided context from actual total savings. Do not invent weekly quota usage.

## 11. Complete capability registry and traceability

All 31 rows are required; duplicate conceptual areas share implementation rather than duplicate endpoints.

| ID | Capability | Package | Trigger / surface | Minimum acceptance |
|---|---|---|---|---|
| INT-01 | Intelligent task creation | Task | New Task / improve draft | Editable canonical draft, precise scope and criteria, no dispatch |
| INT-02 | CI failure diagnosis | Execution | Failed exact run / Analyze | Evidence-linked hypotheses, root/cascade separation, next diagnostic |
| INT-03 | Live task and worker summaries | Execution | Meaningful events / Task detail | Current stage, confirmed work, blockers and next step without invented progress |
| INT-04 | Smart repair instructions | Execution | Failed independent verification | Bounded candidate-specific repair context, all findings retained |
| INT-05 | Project intelligence | Command | Project detail / meaningful changes | Verified counts plus sourced risks and next actions |
| INT-06 | Duplicate task detection | Task | Draft intake | Related candidates, reasons, manual link/consolidate/keep |
| INT-07 | Context compression | Execution | Dispatch preparation | Source-linked packet, preserved constraints, autonomous expansion |
| INT-08 | Ask ECC natural-language search | Command | Global command palette | Scoped evidence-backed answers, read-only tools, unknown state |
| INT-09 | Intelligent notifications | Command | Meaningful transitions | Grouped attention and recovery notices; critical policy events never suppressed |
| INT-10 | Visual defect analysis | Verification | Explicit screenshot review | Evidence-bound observations, uncertainty, actionable hypotheses |
| INT-11 | Smart task titles | Task | Draft | Concise, accurate title |
| INT-12 | Automatic tagging | Task | Draft | Valid existing taxonomy or explicit new suggestion |
| INT-13 | Icon suggestions | Task | Project/category draft | Existing icon catalog IDs only; manual selection |
| INT-14 | Subproject suggestions | Task | Draft | Real permitted project IDs and rationale |
| INT-15 | Commit summaries | Command | Commit detail | Exact SHA and relevant change scope |
| INT-16 | PR summaries | Command | PR detail | Exact head, actual diff coverage and unknowns |
| INT-17 | Changelog generation | Command | Selected merged range | Sourced merged changes only; editable export |
| INT-18 | Overnight recap | Command | Configured daily window | Actual interval and coverage, deduplicated outcomes |
| INT-19 | Dependency suggestions | Task | Draft / Project | Existing candidate IDs, no automatic edges |
| INT-20 | Conflict warnings | Execution | Concurrent work / intake | Shared ownership or paths plus uncertainty |
| INT-21 | Stalled worker analysis | Execution | Existing inactivity signal | Evidence and diagnostic suggestion; no worker termination |
| INT-22 | Repair-loop detection | Execution | Repeated failed attempts | Compare signatures and approaches, bounded advice |
| INT-23 | Evidence summaries | Verification | Attempt/evidence detail | Preserve provenance, conclusion and limitations |
| INT-24 | Log search | Execution | Explicit log query | Bounded exact-run retrieval and cited excerpts |
| INT-25 | Task completion recap | Verification | Recorded terminal transition | Separate implementation, verification, merge and owner acceptance |
| INT-26 | Task splitting | Task | Draft | Independently scoped workstreams, dependencies and ownership |
| INT-27 | Acceptance criteria generator | Task | Draft | Observable pass conditions, no policy waiver |
| INT-28 | Smart priority suggestions | Task | Draft / Project | Explain recommendation without changing priority |
| INT-29 | Engineering terminology explanations | Command | Contextual Explain | Plain-language explanation of observed term/error |
| INT-30 | Next-phase suggestions | Command | Project / milestone | Respect existing dependencies and approved scope |
| INT-31 | Engineering Memory | Execution + Command | Verified outcomes / retrieval | Corroborated, revocable, source-bound lessons, no training |

## 12. Work package 2: Task Intelligence design

A single natural-language composer accepts the owner objective and optional current Project context. It produces a draft using existing Task vocabulary, not an alternative schema. Proposed fields: title, objective, implementation scope, non-goals, criteria, project/subproject suggestion, category/tag suggestions, priority suggestion, dependency suggestions, risk notes, candidate duplicate IDs, missing context and source references. Map only fields supported by canonical registration; preserve other notes in existing appropriate fields or display as advisory. Existing project/category IDs and available icon catalog values are provided through scoped projections. Unknown IDs are rejected; new categories and projects require explicit existing owner workflows.

The owner can Generate, Improve, Regenerate selected fields, Apply selected, Edit, Compare with original and Reset. Preserve original draft text and unsaved changes, show differences, do not overwrite concurrent edits, and require explicit normal submission. Task splitting creates proposed drafts with nonoverlapping ownership and order suggestions, not live Tasks. Links/dependencies must pass existing cycle/ownership checks. Similarity uses deterministic exact normalized matches, keyword retrieval and optional small-model reranking; embeddings may be added behind a local scoped retrieval interface only after evaluation. Similarity is a ranking signal, not a calibrated probability; no fake 94% certainty. Avoid creating duplicate Tasks when owner accepts a suggestion twice; normal operation IDs and current versions apply.

Example: owner enters “Fix repeated CI run messages stacking in the interface.” Draft describes deduplication, stable event identity, existing run history and browser proof; surfaces related CI presentation work, without claiming the cause before inspection. Accepting the draft creates an ordinary proposal under existing Task registration, not an authorized execution.

## 13. Work package 3: Execution Intelligence design

### CI failure analysis and log search
Read exact run ID, attempt, workflow, job/step, candidate revision, timestamps, test output and known coverage via existing CI read adapters. Deterministically extract failure lines, relevant preceding context, repeated signatures and affected jobs. Use AI only to interpret patterns, group suspected shared causes and suggest minimal discriminating tests. Return observed failures, hypotheses, linked evidence, missing evidence, likely classification (product/infrastructure/configuration/dependency/timeout/flaky suspected/unknown), cascade candidates and next diagnostic. Never label a test flaky from one failure, never treat a failed setup as dozens of confirmed product defects, and do not substitute PR head for actual checked-out revision.

Log search first retrieves bounded literal matches or indexed chunks in the authorized exact run, then synthesizes. Show original excerpts with line/step pointers and truncated coverage. Avoid importing all logs by default; if the existing GitHub reader cannot obtain relevant logs, show unavailable and offer existing direct evidence links. No arbitrary network or shell access.

### Progress and stall interpretation
Build summaries from persisted Task, Attempt, worker pulse, stage, event and test records. Separate latest reported activity from independently verified facts. Include current phase, completed observed actions, in-progress work, blockers, evidence links and time window. Use real milestone counts if available; never ask a model to estimate percentage completion. Existing heartbeat/stall rules identify a potential stall; AI explains possible causes and next diagnostic. Never terminate, release leases or requeue because a model suspects a stall.

### Repair planning and repeated attempts
A fresh failed Verifier receipt or CI failure can trigger advisory repair planning. Input includes exact candidate/attempt identity, original immutable findings, approved Task scope, relevant affected paths when evidenced, prior approaches, applicable memory and mandatory checks. Output maps every finding to a proposed bounded treatment, explicitly unresolved items, preservation constraints and targeted verification plan. Any suggested file path must be grounded or marked to inspect. Never remove findings, claim verification success or modify criteria. Keep all original evidence attached.

For automatic repair under existing authorization: attach validated advisory context to the existing repair dispatch payload only if it matches the authorized task, candidate and attempt; the deterministic repair policy controls whether and when dispatch occurs. If planning fails, use the original findings and normal repair path. Fresh independent verification is required under current policy. No self-approval, new repair loop or automatic broadened scope. For repeated failures compare normalized signatures, material candidate changes and prior repair approaches; deterministic attempt limits and park/escalation decisions stay authoritative.

### Context packets and conflicts
Generate a minimal source-linked packet from existing Task scope, governing references, relevant project history, dependency states, previous evidence and applicable lessons. Preserve exact non-goals, permissions, acceptance criteria and original references; never compress away binding instructions. Repository-specific context systems remain authoritative, including any applicable Trim guidance. Codex may retrieve original in-scope evidence autonomously. Measure initial input reduction and total task quality; do not impose a token cap that blocks necessary engineering work. Warn about overlapping mutable ownership using deterministic path/contract overlap where available, semantic inference where useful; suggestions cannot create execution leases or prevent independent work by themselves.

## 14. Work package 4: Verification Intelligence design

Integrate into the current Verifier workspace and coordinate with concurrent UI work. Use existing attempt, finding, evidence and candidate identities. AI may summarize long reports, group related findings, compare attempts, explain unresolved evidence, draft repair recommendations and identify possible visual defects. Preserve severity and status from the authoritative Verifier; AI can propose a different interpretation but must display it separately. Original finding count, citations and acceptance decisions remain visible. Do not call a candidate accepted based on AI summary.

Visual review is opt-in per privacy policy and initially owner-triggered. Input: actual screenshots bound to candidate SHA, route, viewport, state, theme, capture time, capture environment and optional accepted baseline; approved task criteria. Reject stale or missing identity for claims about current candidate; synthetic/demo evidence is labeled. Prefer redacted screenshots with no private user content; avoid uploading screenshots that cannot be safely classified. Output: observation, region or element description, category (layout/overlap/hierarchy/consistency/missing control/responsive/regression/accessibility concern/other), expected behavior if supplied, visual evidence reference, confidence category, suggested inspection and limitation. Static screenshots cannot establish animation quality, keyboard behavior, live interaction, performance, semantic correctness or full accessibility. Require real browser tests or owner review where appropriate.

Completion recaps explicitly distinguish implemented, locally tested, independently verified, GitHub CI, published, merged, deployed and owner accepted. Include actual coverage, missing tests and unresolved blockers; no extrapolation from one passing check to full product completion.

## 15. Work package 5: Command Intelligence design

### Project and portfolio intelligence
Use existing project hierarchy and deterministic rollups; do not double-count child tasks. Explain progress, readiness, blockers, shared dependencies, capacity and bottlenecks, with coverage and timestamps. Risk and priorities are suggested, not authoritative. Next-phase suggestions honor existing prerequisites and approved scope; they cannot register or dispatch future work. Portfolio insights show only authorized applications and disclose partial coverage.

### Ask ECC
Provide a global palette opened by a small navigation action and a nonconflicting keyboard shortcut, with accessible focus handling and escape. It supports queries such as “Why is this task not merged?”, “What finished overnight?”, “Which tasks share a blocker?”, and “What is consuming CI time?” Start with scoped structured retrieval and allowlist read-only tools for project/task details, attempt/evidence, CI, delivery history, bounded search and aggregate metrics. Prefer deterministic aggregations computed by ECC rather than model arithmetic. Return concise answers with links to exact records, coverage, as-of time and uncertainty. For action-like requests, present a draft or link to an existing control requiring normal authorization, never execute it through the model. Limit stored history and allow clear/reset.

### Briefing and notifications
Use canonical event IDs and deterministic severity and notification policies first. Group duplicate routine events, summarize work completed, auto-recovery, current blockers and decisions needing attention. Security, owner-approval and hard-policy alerts are delivered through existing mechanisms even when AI is unavailable. No AI suppression of mandatory alerts. Overnight recap uses explicit timezone and interval, not an assumption about owner location; compute counts and deduplication deterministically. If no supported scheduling facility exists, generate on first open or manual refresh for the selected interval, not a fictional scheduled job. Display source freshness and late-arriving events. Do not send new email/push notifications without explicit existing opt-in and delivery support.

### Change intelligence
Commit and PR summaries bind exact SHA/head plus bounded diff coverage. Changelog selects a precise accepted merged commit interval, groups changes by product area and distinguishes fixes/features/infrastructure; draft remains editable, with no automatic public release. Contextual terminology help uses observed errors and clearly separates general explanations from specific diagnosis. No requirement for an external web tool in initial implementation.

## 16. Engineering Memory (INT-31)

Engineering Memory is a retrieval system, not model training or autonomous authority. It records reusable, evidence-linked lessons about observed failure patterns, successful resolutions, repository conventions, known limitations and task outcomes. Store only the minimum engineering knowledge necessary. Never turn raw private transcripts into permanent memory.

Lifecycle: PROPOSED -> CORROBORATED -> SUPERSEDED or REVOKED; EXPIRED when relevant evidence/policy no longer applies. A verified successful repair may propose a lesson automatically, but the system must distinguish correlation from confirmed root cause. Corroboration requires original failure evidence, the actual changed candidate or accepted fix, independent or canonical verification and relevant environmental conditions. Record applicability scope and contraindications; if success is only partial, label it. Owner can inspect, edit a proposed interpretation, reject, revoke or correct; preserve lineage without retaining deleted sensitive source content.

Retrieval first uses application/repository scope, component, error signature, task type, relevant dependency/runtime versions and freshness. Use full-text or bounded lexical search and semantic reranking initially; vector indexing is optional, not a prerequisite. Never reuse a lesson across private applications by default. Global generic lessons require explicit reviewed redaction and authorized scope, not automatic cross-app propagation.

A returned lesson includes previous evidence, when it worked, what was actually verified, conditions that may have changed, conflicting observations, and an applicability note. Inject as nonbinding context, not instructions overriding current Task authority. A new failure must be independently diagnosed. When a repair works, link the outcome rather than duplicating near-identical records. If later evidence disproves a lesson, supersede it; do not continue suggesting it as current. Track retrieval usefulness and false matches. No automatic fine-tuning.

## 17. UI information architecture and interaction design

Integrate contextual intelligence instead of adding a chatbot to every page. Use ECC's current component system, shared typography, theme tokens, icon catalog and motion preferences; coordinate with current workspace redesigns. Preserve existing project ordering, category controls and workspace navigation.

| Surface | Required experience |
|---|---|
| Global navigation | Small Ask ECC control and palette |
| Dashboard | Briefing, attention summary, actual outcomes, freshness |
| Project library/cards | Compact optional insight, no layout displacement or polling inference |
| Project detail/subproject | Risks, dependencies, next actions, related history |
| Task composer | Natural-language input, draft preview, apply/edit/diff, duplicate and split suggestions |
| Task inspector | Latest summary, evidence links, current vs historical, completion recap |
| Worker details | Activity interpretation, stall explanation, actual heartbeat state |
| CI run | Analyze failure, root/cascade groups, logs search, exact run references |
| Verifier | Evidence summaries, finding grouping, comparison, visual review |
| Repair attempts | Suggested repair contract, prior approaches, memory |
| Delivery/commit/PR views | Concise sourced summaries, changelog draft |
| Notifications | Grouped routine items, mandatory alerts, recovery and attention |
| Settings | Connection, capability flags, budget, model routing, usage, privacy and retention |
| Engineering Memory | Searchable lessons with evidence, status, feedback and revocation |

Common result components: AI-assisted label, source/as-of metadata, current/stale indication, concise default with expanded evidence, Copy, Regenerate when eligible, feedback, and existing source navigation. No fake progress, fake streaming or silently substituted demo. Loading is nonblocking; existing controls remain usable. Disabled/not configured shows a brief contextual state or hides optional decoration without losing normal functionality. Failed inference shows a useful retry or fallback; never display raw provider error/secret. Keep desktop, mobile, keyboard, focus, screen-reader announcements and reduced-motion behavior consistent with ECC. Avoid huge settings forms; use grouped settings and contextual detail drawers. Use stable event IDs and React keys to prevent duplicate stacked messages. Do not change existing visual design unrelated to intelligence.

## 18. API contract proposal

Use existing owner-authenticated same-origin API routing and scope resolution; conceptual endpoint POST /api/intelligence with typed op envelope. Read routes may expose result/settings/history projections. Names may change to match existing conventions; semantic contract remains.

Operations: status, get_settings, update_settings (expected version), test_connection, analyze (capability + scoped subject + allowed options + operation ID), get_result, list_results, feedback, ask, list_lessons, get_lesson, review_lesson, revoke_lesson, usage. Only owner-facing authenticated routes manage settings, review lessons or submit explicit inference. Background triggers are trusted internal events with bounded scope. Workers may consume an already derived authorized context projection through existing claim payloads; do not expose a general paid inference endpoint to worker credentials.

Example logical output:
```json
{
  "capability": "INT-02",
  "state": "READY",
  "advisory": true,
  "source": {"runId": "synthetic-run", "attempt": 2, "revision": "synthetic-revision"},
  "observations": [{"text": "Fixture initialization failed", "refs": ["evidence-1"]}],
  "hypotheses": [{"text": "Shared database contention", "support": ["evidence-1"], "uncertainty": "needs_corroboration"}],
  "nextChecks": ["Inspect fixture ownership before rerunning affected tests"],
  "missingEvidence": ["Database ownership trace"],
  "coverage": "partial",
  "model": "configured-model",
  "schemaVersion": 1
}
```
Example data is synthetic and illustrative. IDs and revisions must be supplied by trusted ECC reads, not invented by the model. Validate all references against a known manifest. Use bounded body and response sizes, existing CSRF/origin protection, private no-store headers, explicit authorization and no generic proxy to OpenAI. Rate-limit interactive operations server-side; return safe machine-readable error codes. Never send the API key in a JSON response. MCP exposure, if helpful, must use the existing verified owner/application scope and the same service rather than duplicate authority.

## 19. Implementation sequencing and ownership

Five work packages, one coherent subproject. Establish package 1 first; then implement packages 2-5 in parallel where ownership permits. Engineering Memory spans packages 3 and 5; nominate one owner for its persistence and retrieval, with a shared contract consumed by others. Keep migrations, shared component changes, registry definitions and composition root under coordinated ownership; use existing protected PR process and review current main before integration. Do not start new feature implementation under this documentation PR.

| Package | Deliverables | Independent integration gate |
|---|---|---|
| 1 Intelligence Core | Provider, registry, authorization, redaction, settings, budget, cache, persistence, usage, synthetic tests | Disabled/unconfigured ECC behaves as before; isolated successful live canary after owner config; no cross-scope access |
| 2 Task Intelligence | INT-01/06/11/12/13/14/19/26/27/28 | Natural-language draft through real Task proposal workflow; no auto-authorization; existing UI preserved |
| 3 Execution Intelligence | INT-02/03/04/07/20/21/22/24, memory foundation | Real or representative CI failure, progress, repair context and fallback; existing lifecycle unchanged |
| 4 Verification Intelligence | INT-10/23/25 and shared repair interpretation | Existing Verifier with real scoped evidence, visual review, completion recap and owner-facing browser proof |
| 5 Command Intelligence | INT-05/08/09/15/16/17/18/29/30, memory UI/retrieval | Scoped Ask ECC, briefing, project insights, release summaries, useful memory search and settings |

All 31 IDs must be reconciled in final implementation evidence. Each package must leave main coherent if subsequent work is delayed. No new governing subprojects or prolonged foundation-only implementation. Prefer small vertical slices using one shared mocked provider and synthetic fixture data, then prove real API integration with minimal cost. Use existing test commands and focused suites; avoid blanket repeated CI runs during local development. No bypass of required protection or separate owner acceptance.

## 20. Testing, evaluation and acceptance

### Core and security
Test no key, disabled, revoked/rotated key, invalid provider response, refusal, timeout, network failure, provider 429/5xx, quota exhausted, stale evidence, concurrent identical requests, budget reservation races, restart during ambiguous call, price table change, malformed schemas, output truncation, cache expiry, source deletion and policy revocation. Prove zero API calls on disabled, forbidden, invalid, cached or over-budget input. Test redaction against realistic secret fixtures, encoded or nested sensitive fields, logs containing injection instructions, image privacy restrictions, hostile model output/HTML, forged source IDs and cross-owner/application/namespace attempts. Do not use real secrets in tests. Ensure provider credential never appears in browser bundles, worker claims, logs, repository artifacts or public API responses.

### Feature correctness
- Task draft: actual form submission with valid IDs, owner edits, missing context, concurrency conflict and duplicate request replay.
- CI: known root/cascade fixture, multiple independent failures, unknown failure, stale run, missing logs and exact checked-out revision distinction.
- Progress: out-of-order/duplicate events, no reported progress, worker stopped and completed task without acceptance.
- Repair: all findings retained, stale candidate rejected, bounded guidance, repeated failures, fallback to canonical findings and fresh independent verification.
- Context: preserve exact constraints, acceptance, references, unknowns and accessible original documents; compare baseline token counts.
- Project: hierarchy count reconciliation, cross-app denial, partial metrics and stale dependencies.
- Ask: wrong IDs, unauthorized queries, injected tool instructions, tool-round budget, no write functions, answer links and abstention.
- Notification: no loss of mandatory alerts; grouping and timezones; provider outage fallback.
- Visual: missing/stale images, wrong viewport, synthetic vs actual evidence, known layout defects, nonvisual claims refused/qualified.
- Memory: confirmed vs proposed, misleading correlation, contradictory lesson, version drift, duplicate lessons, revocation, deletion and cross-app isolation.
- Change summaries: exact merged range, stale PR head, incomplete diff and no public publication.

### Evaluation
Maintain a small versioned synthetic/redacted evaluation corpus for every capability, with expected facts, valid refs, allowed unknowns and forbidden claims. Start with representative normal and adversarial cases rather than enormous benchmark infrastructure. Compare candidate models by factual accuracy, omission of mandatory constraints, source-link validity, classification usefulness, latency and cost. Require zero authority violations, zero cross-scope disclosure, zero fabricated authoritative outcomes and 100% schema/ref validation for outputs admitted into UI/dispatch context. Proposed initial human-reviewed usefulness target: at least 80% acceptable across a representative held-out sample for each enabled semantic capability; document sample size, rubric and limitations, tune thresholds with owner. No self-evaluation alone. Enable models only for operations for which they have demonstrated adequate performance.

### Browser and operational proof
Run current npm test, npm run test:sites, build:sites and relevant existing browser suite (test:workspace:e2e) from agent-system/observatory as required by current repository policy; use focused tests during development and the normal protected CI check at integration. Add real isolated Worker/D1-compatible and React/Playwright coverage using existing fixtures. Prove task composer, failed-CI analysis, Verifier/repair, project summary, Ask ECC, settings/budget and memory flows on desktop/mobile with mocked transport; separately prove a low-cost owner-authorized provider canary in the hosted environment. A canary is not proof of the entire feature set. Confirm no live task, repository or credential modifications from test fixtures. Record actual deployed availability and any hosting constraints.

## 21. Final closure and rollback

Completion requires all 31 capabilities reachable, functional, documented and source-traceable; the shared provider, settings and budgets operational; no duplicate control plane; existing ECC regressions passing; separate Aetherwake/Voyagewright-style application isolation proven; privacy and prompt-injection adversarial tests passing; real provider canary and measured usage; owner review of material UX; and explicit deployment status. Maintain a concise closure table for each INT ID with source paths, tests, result state, real/fixture evidence, limitations and owner acceptance status.

A feature may be implemented but not deployed, unconfigured, disabled or externally blocked. Record those distinctions honestly. No UI or report may call a simulated analysis real. No API outage, key rotation or spending cap may prevent ordinary Task admission, independent verification, CI, protected integration or delivery under their existing contracts.

Rollback: master/per-feature disable immediately stops new calls; cancel or safely drain outstanding optional requests, preserve accounting, hide or mark derived records, keep normal existing execution running. Additive migrations permit disabling without destroying source records. Revoke provider secret independently if necessary. If a privacy incident occurs, disable affected capability, restrict access to derived results, follow retention/deletion and credential-rotation procedures, investigate and requalify before reactivation.

## 22. Open decisions and reference material

Owner decisions before hosted activation: actual hosting secret configuration and whether deployments share a budget; permitted source/log/screenshot data classes; retention preferences; enabled model tiers; monthly limit; briefing timezone and cadence; visual acceptance requirements. Defaults in this document are design proposals and may be adjusted without relaxing governing authority boundaries. No API credential is needed to develop synthetic tests. Exact live configuration and current code-level integration points must be verified during package 1.

Repository references:
- [ECC README](../../README.md)
- [Phase 1 evidence](../../PHASE1.md)
- [Observatory guide](../../agent-system/observatory/README.md)
- [Shared Worker composition root](../../agent-system/observatory/sites/command-core.mjs)
- [Existing scripts and dependencies](../../agent-system/observatory/package.json)

Provider references reviewed 2026-12-10:
- [Models](https://developers.openai.com/api/docs/models)
- [Pricing](https://developers.openai.com/api/docs/pricing)
- [Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [Function calling](https://developers.openai.com/api/docs/guides/function-calling)
- [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- [Data controls](https://developers.openai.com/api/docs/guides/your-data)

**End state:** ECC understands and explains its engineering operations while remaining the same trustworthy execution control plane. Optional intelligence improves the owner's experience and worker context; it never manufactures authority.

# ECC delivery generation qualification

The scoped dispatcher is disabled by default. Migration 0033 records each delivery generation alongside its Task continuation. Capability-qualified workers use that generation ID and exact native CI evidence. The coordinator requires an independent full review and a verified frozen GitHub ref before it authorizes a single expected-head update. It records matching readback alongside the updated integration. Local fixtures cover these operations. Hosted GitHub authority and unattended delivery still require qualification.

A generation is one opportunity to advance an existing protected PR from a pinned head, not a new Task, PR, Git branch or permission. Admission consumes the same finite Task budget (up to three). Require a current native required Actions failure on the exact observed head/base, separate independent review evidence, and the still-active exact Task/specification, repository, Verifier policy and lane grant. Never recycle a job/attempt receipt from a previous head.

Append immutable events for each prior settled advance, generation open, same-Task continuation, exact custody proof, provider write reservation, and authenticated readback or explicit unresolved status. Preserve prior receipts, original Task acceptance and initial_scope_receipt. Do not create a second PR, force-update refs, clear a prior same_pull_advance or replace historical ci_source_repair with the newest one.

## Production slices and acceptance tests

1. **Durable state and atomic admission.** The scoped poll can open a generation, schedule its Task continuation and consume the shared retry budget under one Task-version, integration-version, prior-advance and PR-head compare-and-set. The generation ledger uses append-only events and unique operation IDs while retaining the original delivery receipts. Test competing pollers and lost acknowledgments for exactly one consumption and continuation.
2. **Fresh review and custody.** Bind Verifier enrollment, reports and custody to the active generation's Task specification and policy, source attempt/version, candidate attempt/version, original and current PR head/base, final tree/report digest, verified native job receipts and authorized paths. Reuse native and mixed lineage validation. Each implementation continuation consumes one append-only shared-budget event. Test stale or sibling responses, revoked grants, changed policy and exact ancestry through every allowed attempt.
3. **One protected PR.** Teach integration-runs.mjs selector joins and dedicated workers to use the active generation for dispatch, transfer claims, native review and readback. Reserve one provider write against generation/head/version, then reuse the exact GitHub hash compare-and-set with force disabled. After uncertainty, only read back the exact PR and frozen proof ref. An old worker response must not settle a newer generation, even if it reuses an operation ID; a moved base/head must fail closed. Never publish a second PR.
4. **Native checks and merge remain distinct.** Reuse the existing authenticated GitHub inspection, normal protection and final merge reservation. An observed advance is not merge-ready: require the exact current full Verifier receipt and native required checks on the latest head/tree/base. Qualify newer red, earlier green, post-advance cancellation/revocation, queue reservations, protected merge and landed exact tree/checks. Add real repository acceptance on two successive heads and mixed-generation worker compatibility.

This requires coordinated hosted backend, SQLite migration, Verifier and delivery worker rollout. It is deliberately separate from the PR-first/completion-first release.

Before activation, verify repository-specific permissions and rulesets and reproduce the unattended sequence on both real repositories over two successive protected PR heads. Include the durable merge reservation and fresh landed CI evidence in that trial.

### Later native failures and Verifier rejections

A generation-specific rejected report now appends an immutable continuation event inside the original Task CAS. It spends one turn from the global policy budget, retains the conversation, and narrows each subsequent candidate to the overlap of the recorded native CI and current Verifier file scopes. A new native failure after an observed advance uses the latest generation's authenticated PR/head/base/review projection, not the legacy advance. Native Git custody and provider checks validate the final first-parent chain; rejected intermediate heads are not pushed to the PR.

The dormant dispatcher requires an explicit owner-controlled enable switch, separate delivery role, upgraded worker capability, exactly one matching repository/Task grant and exact worker request, Auto PR on, and Auto CI on. The delivery poll invokes it only after an exact opt-in; existing deployments remain disabled by default. Before activation, exercise deployed migration/old-worker behavior, exact scope matching, visibility of the latest generation, actual GitHub credential/ruleset checks on both repos, verified native CI and final protected landing, and waiting/recovery rather than any duplicate after interrupted proof, advance or merge. Do not broaden to unscoped or legacy Tasks.

## Dormant dispatcher qualification

Generation delivery is off when `OBSERVATORY_DELIVERY_GENERATIONS_ENABLED`
is absent or not exactly `true`. Before an isolated trial, upgrade all three
workers (Codex app-server Task worker, independent Verifier, and dedicated
Delivery worker), apply the generation migration, and provision the existing
repository-scoped GitHub reader, transfer/publisher and merge credentials.
The owner must configure exactly one Task in
`OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE`, a current
`OBSERVATORY_AUTOMATIC_DELIVERY_VERIFIER_GRANT` for that same repository and
Task with exact rule ID, specification and file scopes, and the normal
automatic delivery owner/window. The Delivery worker additionally needs the
same Task ID in `ECC_DELIVERY_GENERATION_TASK` and an approved transfer root.
An ordinary worker remains responsible for legacy transfer operations. Auto PR
and Auto CI must remain enabled for generation work; Auto Merge and merge
capability are additionally required for a new merge send.

The scoped poll can resume from an authenticated already-advanced staged PR;
it does not create a second PR, take over a legacy Task, or treat an old CI run
as the current head. Turning off the Site flag or removing worker opt-in stops
generation delivery sends and never redirects an admitted generation to the
legacy poll. Already queued or running Task/Verifier work must be separately
stopped if intended; this flag does not revoke their acquired authority. Preserve the ledger and include independent readback before any
future operational reconciliation. Readback requires re-establishing the exact scoped capability; expired or mismatched authority is not silently bypassed. A pending or unknown provider mutation is
not automatically resent. The separate pre-PR completion preference remains
off by default.

Local SQLite and exact Git fixtures qualify dispatcher intent, not installed
GitHub permissions or hosted operation. A repository-scoped staged trial must
still demonstrate expected-old-head GraphQL advance, authenticated fresh required
native CI and exact landed CI. A crash before an authorized send (after acquiring
exclusive transfer possession) may intentionally park that stage rather than
silently mint a new send. No operator may infer that successful hosted dispatch,
reconciliation or merge happened from the local suite alone.

A definitive merge rejection or an authorization/preflight failure before send is recorded and displayed without retry. Only an ambiguous provider result enters independent merge readback. Exhausted authenticated native failures preserve the exact PR and stop further automatic writes.

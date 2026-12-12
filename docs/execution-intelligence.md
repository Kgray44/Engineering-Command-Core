# Execution Intelligence and Engineering Memory

Open an existing CI run and choose **Investigate run**. **Analyze failure** groups observed failures and identifies steps skipped after setup failures. **Search logs** investigates a bounded sample from the selected attempt. The panel distinguishes GitHub’s run head, any recorded ECC candidate association, and the checkout revision observed in an identifiable step log. Multiple checkout observations may disagree.

From a Task, choose **Execution intelligence** in the jump navigation and select **Read execution evidence**. The panel shows worker liveness, milestones, prerequisites, independent verification, concurrent overlap, repeated failures, and repair context when available. Milestone links open the exact timeline record. **Search Task logs** searches scoped audit and trace records. The panel reports when raw executor output is unavailable. Analysis buttons interpret the selected evidence. ECC’s ordinary Task and CI views remain available during provider outages.

An authorized Verifier continuation may receive supplemental guidance. ECC checks the immutable Verifier receipt, prior attempt, exact candidate revision, new claim, and specification. Every criterion stays represented. The original report supplies the authoritative findings. Cached advice must pass evidence validation. The ordinary worker claim and independent verification contracts continue to apply.

## Automatic knowledge capture

Apply D1 migration `0031_engineering_knowledge` in each application before enabling the corresponding Worker release. Successful Task, Verifier, delivery, and telemetry operations schedule bounded consumers of the persisted records. Idle worker claims advance historical pages. Per-source cursors and retry deadlines survive interruption, and stable evidence identities make reprocessing safe. **Engineering Memory** displays capture health and last successful processing. The Task’s **Development Notes** shows recorded observations, original evidence links, and supplied context. It also reads older short notes directly from telemetry. Protected merge and landed CI notes use the recorded candidate attempt and the exact landed SHA. An independent cursor backfills saved delivery evidence. A terminal CI note requires a matching native receipt and links to the original GitHub Actions run.

Implementation agents can send a standalone `Development note {"category":"finding","title":"Concise finding","detail":"Optional details"}` message. ECC accepts the earlier `Development note [finding]: …` syntax. The trace validator enforces category, length and privacy controls. Computed notes use canonical Verifier, Task and integration events. Matching, ingestion, and retries require no inference.

On an implementation or Verifier claim, ECC can attach up to three same-project, currently applicable regression observations with their original review IDs. Context for a continuation prioritizes its exact failure evidence. The receipt records what the server included in its response and its UTF-8 size. Actual agent use requires separate evidence. Existing intelligence settings and budgets govern optional model analysis.

## Data and scope

- A CI analysis samples up to six selected steps with the existing GitHub readers. The existing transport reads at most 64 KiB per step and validates the signed download location. ECC minimizes and sanitizes the resulting excerpts, binds them to job and step evidence, and rechecks the run attempt. Suffix-relative coordinates appear next to a job link.
- Generated citations and suggested repair paths must resolve to the prepared evidence. Hypotheses, suspected overlap, and historical applicability remain advisory. Existing execution, authorization, and verification records determine outcomes.
- Passive refresh and worker heartbeat paths make no provider requests. Explicit analysis uses the shared settings, cache, provider, usage and budgets. Workers make cache-only optional reads with a bounded fallback. UI packet sizes are serialized UTF-8 bytes. Observed worker input refers to its current attempt and includes other prompt material.
- Engineering Memory is retrieval from scoped D1 tables. It stores derived descriptions and supporting observations. It excludes raw logs, full prompts, credentials and model training.

## Owner Memory API

The route is `/api/engineering-memory/v1`. Requests use the authenticated application origin and optional existing verification namespace header. POST requires same-origin JSON. The application, owner, repository and namespace are supplied by the server. Responses are private and non-cacheable.

| Method | Operation | Arguments and result |
| --- | --- | --- |
| GET | List or search | Optional `q`, `status`, and `limit`. Returns `{lessons, coverage, health}`. |
| GET | Detail | `id`. Returns `{lesson}`. |
| GET | Task capture | `task_id`. Returns bounded `notes`, capture state, and context receipts. |
| POST | `propose_lesson` | `failure_review_id` and optional `success_review_id`. Derives an interpretation from exact independent review receipts. |
| POST | `review_lesson` | `id`, `expected_version`, and optional `success_review_id`, `applicability`, `contraindications`, `expires_at`, or `replacement_id`. The replacement supersedes the original. |
| POST | `correct_lesson` | `id`, `expected_version`, `operation_id`, `resolution`, and optional `cause`. Creates a distinct proposed interpretation linked to the original. |
| POST | `feedback` | `id`, `expected_version`, `rating`, and optional `operation_id` and `note`. Ratings are `helpful`, `not_helpful`, and `inapplicable`. |
| POST | `revoke_lesson` | `id` and `expected_version`. Removes the lesson from applicability results and retains its lineage. |
| POST | `delete_lesson` | `id` and `expected_version`. Clears derived text, conditions, observations and feedback. A scoped tombstone keeps lineage and prevents recreation. |

For mutation operations, POST a JSON object with an `op` field alongside the arguments. The equivalent POST operations for list and detail are `list_lessons` and `get_lesson`.

Lessons include an identity, version, status, repository and project scope, component, signature, symptoms, cause, resolution, confidence, evidence, contradictions, applicability, contraindications, creation and validation times, expiry, and supersession lineage. Review evidence includes the canonical review, Task, attempt, revision, and link. Following a failed review, a distinct independently passing attempt and changed revision and tree can corroborate the corrected behavior when its review covers the original failed criteria. The original suggestion is stored separately. The specific patch and underlying cause remain unknown when the evidence does not establish them. Later contradictory observations remain visible and suspend automatic recommendations until qualifying evidence addresses them.

Applicability supports `runtime`, `component`, `task_type`, and a `dependencies` name-to-version map. Contraindications use `{key, value}` or `{key:"dependency", name, value}`. Retrieval requires a match for recorded conditions and omits proposed, contradicted, revoked, superseded, expired and deleted lessons. Proposals default to a 90-day retention window. Corroborated lessons can have an owner-configured expiry.

Command Center consumers can call `searchEngineeringLessons({db, scope, query, match, limit, now})` from `sites/engineering-memory.mjs`. Supply server-resolved `scope` with `application_id`, `owner`, `namespace`, and `repository`. `match` can include a `signature`, `project_id`, and known applicability facts. Retrieval ranks lexical and signature matches within a bounded application-specific sample. Related engineering terms refine relevance without requiring embeddings or a provider request. Coverage identifies bounded result sets.

## Qualification

After building the Observatory, run its normal test suites and `sites/execution-intelligence.e2e.mjs`. The browser fixture runs the existing Worker and React screens against isolated SQLite and a synthetic provider. Protected verification includes these tests through the existing staging suites.

# Command Center Intelligence

The existing ECC overview, Projects, pull requests, commit detail and Task views expose the Command Center. Ask ECC opens from the ECC Intelligence row below the page title or with Alt+K. The same row surfaces actions for the current workspace and opens the relevant controls without starting analysis. It works from the current application's records. Engineering Memory uses the application-scoped Memory service and its existing Verifier evidence.

| Capability | Entry | Evidence |
| --- | --- | --- |
| INT-05 Project intelligence | Project detail | Direct Tasks, canonical subtree totals, milestones, dependencies, delivery and observed usage |
| INT-08 Ask ECC | Header | Up to eight typed retrievals, a bounded source manifest and linked records. The same source search works when provider inference is unavailable. |
| INT-09 Intelligent notifications | Overview, Needs attention | Existing Task and integration identities, deterministic ordering, mandatory owner, authorization and policy items, grouped routine events |
| INT-15 Commit summaries | Repository activity | Exact SHA, file coverage and recorded commit metadata |
| INT-16 Pull request summaries | Pull request detail | Exact head and base, bounded changed files, related Tasks, Verifier receipts and CI for the observed head |
| INT-17 Changelog | Repository activity or pull request detail | Owner-selected start and end on main, complete ranges of up to 30 commits, editable draft and copy |
| INT-18 Overnight recap | Overview, Overnight recap | Explicit local start date, times and IANA timezone. Reopened on demand and recomputed from source records. |
| INT-29 Terminology | Task and CI detail | Definitions maintained alongside UI. Existing evidence supplies the diagnosis. |
| INT-30 Next actions | Project detail | Current Project state, milestone gates, status and eligible tracked work |
| INT-31 Engineering Memory | Sidebar and source citations | Search, evidence links, applicability, conflicting observations, versioned feedback, review, supersession, revocation and deletion |

## Data and permissions

The shared Command Core establishes the verified owner, application origin, repository partition and verification namespace before serving Command Center data. The browser supplies exact record IDs or a scoped question. Retrieval uses fixed read operations. Its manifest carries the canonical identity and content fingerprint. The shared Intelligence Core owns model selection, redaction, budgeting, caching and result validation. Model output is advisory. Existing Task, delivery and verification controls provide engineering authority.

The dashboard shows one application. GitHub activity in the briefing is limited to the observed snapshot and locally recorded delivery events. The read window uses an inclusive start and exclusive end. A repeated wall time uses the earliest start and latest end, and a nonexistent clock time requires another selection. Usage reports bounded observed data where available. Changelog ranges use a live repository check for ancestry and complete commit coverage. Owners can copy their drafts.

## Qualification

Run the following in `agent-system/observatory`.

```powershell
node --test sites/command-intelligence.test.mjs
npm run build
node --test sites/command-intelligence.e2e.mjs
```

The browser fixture uses isolated SQLite, actual Command Core authorization, the shared Intelligence Core, the landed Engineering Memory API, synthetic GitHub records and a mocked inference provider. The desktop and mobile journeys cover briefing, cited Ask ECC, Project prerequisites, precise repository revisions, changelog editing, Memory search, correction, revocation and deletion. Hosted use depends on deployment, current migrations and owner provider configuration. Product acceptance remains an owner decision. Set `ECC_COMMAND_CAPTURE` to capture the browser views for review.

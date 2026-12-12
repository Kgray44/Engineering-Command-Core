# Engineering Command Core workspace overhaul

The candidate is based on protected main at `ee3221001ee79d4ded55d13a5a9a7960683bde2f`, including Command Center Intelligence and its Worker transport update. The visual baseline is `bc45d8ee58337bc1958b7ab0ec09e959eff2a37b`. The transport update made no frontend changes. The original audit used `a66a166dfc9615cca9e573d98d08fc935bb034c6`. The engineering engine, review and delivery decisions continue to use their existing authority. The Verifier retains its own routes, workspace components, styles, and actions.

## Owner walkthrough

1. Open Overview and start with **In flight**, **Needs attention**, or the engineering briefing. The metrics link to exact Task lanes. Use **Execution** to view worker heartbeats, observed capacity, the execution queue, traces, and telemetry import receipts.
2. Use **Search** or **Ctrl+K** to find a Project, Task, known revision, or evidence record. Use the repository control to switch to a configured application available to your account. Each Site has its own live data. **Ask ECC** remains available with **Alt+K**.
3. Switch Projects between **Grid**, **List**, **Tree**, and **Roadmap**. Open a child Project through the same workspace as its parent. Use **Tasks** to associate an existing Task by name or open a Project-scoped intake form.
4. Open the Task Control Center, select a work lane, and switch between **Table**, **Board**, **Activity**, and **Timeline**. Open a Task, inspect **Activity**, compare **Attempts**, inspect **Acceptance & evidence**, and return to the same lane. Edit through **Specification** and inspect governed actions through **Execution controls**.
5. Open a PR, then **Related work** for exact Task and CI associations. Open a failed CI run, select the failed job, and follow the observed step and sanitized diagnostics. Use **Merge Workspace** to read checks, repair history, and bound post-merge receipts. **Delivery settings** opens the existing versioned preferences.
6. In Analytics, change the date range and Project and inspect the charts, coverage, exact accounting, and linked Tasks. Use Engineering Memory and Release notes to revisit the Intelligence surfaces added before this overhaul.

## Preservation matrix

| Existing surface | Data and controls | Source | New location and access | Verification |
|---|---|---|---|---|
| Shell | Live and Demo; current revision; refresh; Verifier action slot | Overview and application status | Toolbar, scoped repository menu, keyboard and mobile grouped navigation | Workspace, application authorization, and Verifier browser checks |
| Overview | Registry, accepted and executing Tasks, at-risk work, reported success, throughput, delivery integrity, recent work, trace and GitHub diagnostics | Task registry, record overview, GitHub cache, Command Intelligence | Current operations first, then briefing, recent work, arrivals chart with exact UTC table, and delivery integrity; measured execution and GitHub source panels remain directly reachable | Desktop/mobile render, lane links, projection and timeline tests |
| Projects explorer | Categories and hierarchy; icons; priority/status; parent and category movement; category and sibling order; filtering; aggregate and own progress | Versioned Projects API and workspace icon manifest | Grid/List/Tree/Roadmap share filters; explore or organize in the category section; Project and Category selectors preserve stored identities | Live Project journey, keyboard reorder, cross-row pointer and phone touch drag, reload |
| Project overview and administration | Objective, description, scope, acceptance, dates, repositories, participants, technical/owner state, raw ID, version, edit and lifecycle controls | Project record and audit | Overview identity and Project record; section navigation and project-level actions | Source and browser walkthrough, Project mutations and hierarchy |
| Project evidence | Linked Tasks, milestone criteria and gates, prerequisites, histories, artifacts, reports, GitHub evidence, post-merge receipts, exact execution/token/cost values | Project detail projection and landed receipt readback | Tasks, Milestones, Dependencies, Verification, Evidence, Telemetry, History | Authoritative SQLite fixture and browser, exact revision and accounting checks |
| Associate Task | Task ID and expected version, idempotent request, version conflict | Canonical Task registry and Projects operation | Searchable Task picker; selected Task details expose the technical ID/version | Browser exercises successful association and concurrent-version rejection |
| Task explorer | Source, query, lifecycle/work lane, priority, classification, sorting, grouping, worker/activity, attempts and report counts | Snapshot, registry and current summary | Filter toolbar, quick work lanes, Table/Board/Activity/Timeline, return-state preservation | Filter grouping/model tests; keyboard and mobile browser |
| Task detail | Objective and specification; execution, schedule, worker and repair controls; attempts, notes, evidence, reviews, telemetry, records, links and PDF | Task Engine, proposal history, sanitized telemetry, review and delivery receipts | Identity at entry; Overview, Activity, Execution, Attempts, Evidence, Telemetry, Delivery, Dependencies, Specification; raw data and exact IDs are inspectable | Registration through owner review in fixture, archive/reopen, linked PR and CI, mobile timing/PDF |
| Task authoring | Proposal visibility and admission distinction; prerequisite/merge dependencies; capability, execution scope, outcome and acceptance inputs; versioned editing | Task intake, Projects binding, existing proposal and engine operations | Focused specification with searchable Project and prerequisite picks and existing advanced fields | Draft intake and Task browser, command and version tests |
| PR and CI | Loaded-window coverage, filters, revisions, PR changes/commits/reviews, relationships, run/job/step facts, diagnostics/logs, existing CI controls | Cached GitHub, Task references and CI actions | Routeable sections, exact technical values and copy, failure-first job inspector and observed timing axis | Browser fixtures, route and timing tests, existing CI authority and evidence checks |
| Merge and delivery | Eligible start form, exact revisions and checks, integration history, governed actions and reruns, repairs, policy and native post-merge CI | Existing authenticated integration and delivery APIs | Searchable runs; Overview, Source & checks, Repair history, Audit history; focused Start and Delivery settings views | Browser exact-run and settings round trip, integration and native landed-evidence tests |
| Execution | Worker dispatch/slots and recorded heartbeat freshness; observed progress, source coverage and import controls | Registry, existing Command Intelligence projection and private trace feed | Execution workspace, Tasks by observed state, source timing and import disclosure | Desktop/mobile render, bound trace and worker projection tests |
| Analytics | Existing counts, measured duration, CI, coverage, usage, estimates, pricing, experiments and exact sources | Existing accounting and analytics projections | Linked analytic views with UTC range and Project scoping; coverage and exact receipts beside charts | Focused derivation and accounting tests and filtered browser journey |
| Intelligence | Ask ECC, briefings, Project and PR intelligence, native Memory, repository commit details and changelog | Existing Command Center Intelligence | Grouped navigation, top toolbar and contextual panels | Command Center desktop/mobile browser, owner controls and private scope tests |

## Finding reconciliation

| Audit findings | Current behavior |
|---|---|
| ECC-UX-001 | ECC owns shell identity. The toolbar shows the installed repository, with owner-scoped Site switching where configured. |
| ECC-UX-002–004 | Project sections replace the sequential detail composition. Subprojects use the same explorer/detail language. Association resolves the selected Task's current version from its authoritative source. |
| ECC-UX-005–008 | Task identity leads the workspace. Section links expose evidence and technical records. Search and filters share a compact toolbar, and notes appear inside chronological activity with original metadata. |
| ECC-UX-009–011 | Current operations lead Overview. Merge records have linked source/check, repair, and audit sections. Shell, workspace, hover, and disclosure feedback use restrained transitions with a reduced-motion path. |
| ECC-UX-012–013 | Project history has event filtering and detail. Telemetry pairs observed distributions and coverage with exact values. |
| ECC-UX-014–016 | Workspace search, coordinated explorer modes, in-context inspections, and direct evidence/Task/PR/CI links use recorded identities. |
| ECC-UX-017–018 | Dependencies show recorded direction and CI shows observed job timing. Status names and source coverage remain visible alongside visual cues. |
| ECC-UX-019–020 | Refresh retains explorer filters and focus. Mobile consolidates shell controls, keeps status lanes close to results, and brings failed CI jobs and Project/Task identity forward. |

## Source and validation limits

- Hosted repositories use separate authorized application scopes. The suite does not aggregate their private data.
- CI list totals and search use the loaded snapshot. Job dependency edges and full step timing appear only where the source supplies the observations. Project Roadmap uses saved Project dates. The Project contract does not provide independent milestone schedules.
- A value is displayed as unavailable when the source lacks it. Review and acceptance are separate from reported success, protected merge, and landed CI.
- Browser journeys use an isolated database and synthetic GitHub/worker observations. They exercise supported controls without using a production repository or private workspace data. Visual evidence, performance samples, and the hosted qualification result are recorded alongside the candidate. Owner visual acceptance is a separate decision.

## Local qualification record

- The configured React and Sites Worker production build passed for the two application configurations. The frontend suite passed 73 tests. The Sites suite passed 231 tests and skipped its opt-in landed-receipt browser case. The protected workflow's supplemental worker, custody, Intelligence and operations tests passed locally, including all eight Windows custody cases with the installed Git executable.
- Integrated Chromium 1255 passed 22 journeys, with one opt-in native Windows Verifier test skipped. The navigation journey checked 390, 430, 768, 1024, 1440, 1920, and 2560 px layouts. It also exercised search, keyboard focus, persistent sidebar preferences, and focus stability when observations refresh.
- The evidence set includes 32 baseline and 36 candidate desktop/mobile captures plus detailed Project, Task, and operations journeys. An independent visual review found issues in mobile density, PR section placement, and primary action hierarchy. Follow-up captures show the corrected layouts.
- A measured sidebar collapse at normal motion transitioned from 228 to 66 px over the configured 160 ms. Reduced-motion playback reached the same state without intermediate widths in the sampled frames. The Project suite exercises keyboard, pointer, and touch reorder.
- Single synthetic loopback captures across 15 comparable workspaces reached visible content in a median of 263 to 156 ms at 1440 px and 135 to 82 ms at 390 px. The initial JavaScript bundle grew from 193.12 to 209.01 kB gzipped. These samples do not characterize production throughput or latency.

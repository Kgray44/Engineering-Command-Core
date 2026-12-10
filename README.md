# Engineering Command Core

Engineering Command Core is the canonical source for the shared engineering platform. Phase 1 extracts the Aetherwake Observatory, adds an application-scoped Projects workspace, and preserves the existing Task and Merge Workspaces. The owner-private Aetherwake Observatory serves production during this review.

## Checkout and verify

Run Node.js 22 or newer from `agent-system/observatory`.

```sh
npm ci
npm test
npm run test:sites
node --test ../../tests/agent-journal-export.test.mjs
npm run build:sites
npx playwright install chromium
npm run test:workspace:e2e
```

Set `OBSERVATORY_ENGINE_E2E=1` for the full original browser execution fixture. For an installed Chromium-compatible browser, set `OBSERVATORY_BROWSER_EXECUTABLE` to its executable path.

- The [Phase 1 evidence and cutover plan](PHASE1.md) records verification, parity and remaining gates.
- The [Observatory guide](agent-system/observatory/README.md) documents inherited Task, Merge and telemetry contracts.
- The shared HTTP and MCP composition root is [command-core.mjs](agent-system/observatory/sites/command-core.mjs). The local HTTP staging test exercises the same Worker with file-backed SQLite. The published Sites deployment remains outside the migration candidate.

## Build and configure the shared Worker

Set `COMMAND_CORE_APPLICATIONS` to a JSON object with an optional `portfolio`, optional `legacyApplication` and an `applications` array. The published CI workflow contains a synthetic two-origin example. Each application declares `id`, display `name`, a pinned GitHub `repository`, browser `origin` and environment binding prefix. One canonical Worker build can serve several configured origins. An application frontend can use its origin and existing same-origin API routes. The Voyagewright UI in Phase 1 is a test surface.

On a qualified Worker host, give each prefix its own D1 binding, owner identity and worker key. For example, `AETHERWAKE_DB`, `AETHERWAKE_OBSERVATORY_TASK_ENGINE_OWNER_ID` and `AETHERWAKE_OBSERVATORY_TASK_WORKER_KEY` belong to one application. Add app-prefixed GitHub credentials only for the operations the host is authorized to perform. The sibling runtime rejects shared storage or reused credentials. Bootstrapping each new database requires applying the Drizzle journal and explicitly inserting the singleton `application_partition` record for that application, repository and portfolio. Imported snapshots include a receipt that prevents service activation.

The Sites-facing build expects the host to supply a verified visitor identity. Other hosts must adapt the verified identity into `createCommandCore({ trustedIdentity })` and reject client-supplied identity headers. Run the legacy worker profile without `COMMAND_CORE_APPLICATIONS` for original contract fixtures or a pinned Aetherwake-only compatibility build.

A scoped native worker configuration uses `repository`, `application_id` and `connector_namespace` together, with dedicated checkout roots and per-application credentials. Omit those fields for the existing legacy Aetherwake connector. The native source-repair adapter is Aetherwake-specific. Voyagewright verification integration belongs to its existing Sounding Line authority.

[The Verifier operator guide](VERIFIER.md) covers exact-candidate requests, live review, evidence, and diagnostic reverification.

The owner-private [Phase 1B Sites runbook](PHASE1B-SITES.md) describes the two-Site deployment and its single shared engine.

After an approved cutover, common fixes land in this repository. Keep Aetherwake's pinned original source as the recovery fallback until the owner authorizes retirement. Apply any essential pre-cutover production fixes in Aetherwake and port the exact reviewed source delta to Command Core.

## Organize work with categories and subprojects

**Categories organize work; subprojects own work.** In Projects, create named categories with a description, icon, and color. Expand or collapse category groups, filter the library by category, and organize root projects with drag and drop or the library controls. Category progress includes each project and its nested work once. Uncategorized is a view, not a category record.

Make one Project a subproject by setting its parent. For example, the **Device Integration** category can contain **Client Capture**, with **Capture Lens** nested under Client Capture and **CAP-01**, **CAP-02**, and **CAP-03** as milestones of Capture Lens. Link tasks to the Project or subproject that owns them. Each Project retains its own milestones, dependencies, acceptance, and history. The parent rollup includes descendants without moving their work. A subproject inherits the category of its root; to give it an independent category, move it back to the top level. Existing Project IDs and Task, milestone, and history relationships are preserved.

### Use categories from Codex or ChatGPT

Use ECC's **owner-authenticated** MCP connection and call `projects_v1` with `{ "application_id": "voyagewright", "request": { ... } }`. The equivalent authenticated HTTP endpoint is `POST /api/projects`; list and detail also support `GET /api/projects` and `GET /api/projects/<project UUID>`. Worker credentials are not authorized for these owner operations. Examples below show the inner `request`:

| Goal | Request |
| --- | --- |
| List categories and Projects | `{"op":"list"}` |
| Filter one category | `{"op":"list","category_id":"<category UUID>"}` |
| Filter uncategorized | `{"op":"list","category_id":null}` |
| Create a category | `{"op":"category_create","id":"<new UUID>","fields":{"name":"Device Integration","description":"Sensor and device programs","icon":"🧭","color":"#7bd4d6"}}` |
| Edit a category | `{"op":"category_update","id":"<category UUID>","expected_version":1,"fields":{"name":"Spatial Intelligence"}}` |
| Order categories | `{"op":"category_reorder","category_ids":["<category UUID>","<second category UUID>"]}` |
| Move a root to a category | `{"op":"update","id":"<project UUID>","expected_version":1,"fields":{"category_id":"<category UUID>"}}` |
| Create a subproject | `{"op":"create","id":"<new UUID>","fields":{"name":"Capture Lens","objective":"Ship the capture workflow","parent_project_id":"<parent UUID>"}}` |
| Reparent a Project | `{"op":"update","id":"<project UUID>","expected_version":1,"fields":{"parent_project_id":"<parent UUID>"}}` |
| Detach and assign a category | `{"op":"update","id":"<project UUID>","expected_version":1,"fields":{"parent_project_id":null,"category_id":"<category UUID>"}}` |
| Order Projects within a category | `{"op":"project_reorder","parent_project_id":null,"category_id":"<category UUID>","project_ids":["<first project UUID>","<second project UUID>"]}` |
| Order the children of a Project | `{"op":"project_reorder","parent_project_id":"<parent UUID>","category_id":null,"project_ids":["<child UUID>","<second child UUID>"]}` |

Use the latest returned versions for edits. Pass the complete set of IDs for the scope when reordering, including archived Projects; order requests change order only, not membership. Read through `list` to discover the categories and each Project's current position. Project list records are flat, with `parent_project_id` as the link to the parent and `category_id` as the directly assigned category on root Projects. `progress` is direct and `aggregate_progress` includes descendants. Read Project detail with `{"op":"get","id":"<project UUID>"}` for breadcrumbs and linked work. For HTTP filtering, use `GET /api/projects?category_id=<category UUID>` or `GET /api/projects?category_id=` for uncategorized. All operations stay within the selected application's owner and data scope.

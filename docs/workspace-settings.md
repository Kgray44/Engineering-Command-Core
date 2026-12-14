# Workspace settings and system status

Settings is for editable, owner-scoped preferences. Connection tests, GitHub observations, worker health, repository onboarding, access observations, settings audit receipts, and data checks are under **Operations → System status**. Old links to the moved Settings sections redirect.

- **Execution slots** in **Settings → Codex & Workers** sets the number of admitted Codex attempts per application from 1 to 8. The default is 4. The shared policy covers local and Cloud attempts; it does not change separate Verifier or automatic delivery limits, or guarantee that multiple providers are online. A lower value stops new claims at the new cap without stopping attempts already running. An upgraded native worker reads the authoritative setting from its authenticated heartbeat. Older local workers retain their previous four-process ceiling until upgraded. Normal storage reserves, checkout reservations, and isolated workspaces still apply; a larger slot budget is not a promise that the host can safely sustain it.
- **Time limit per attempt for new tasks** in **Settings → Scheduling** records 10, 20, or 30 minutes at Task creation. Previously created Tasks keep their limit, and explicit per-Task settings take precedence.
- **Background refresh** in **Settings → General** controls the periodic workspace overview fetch while the tab is visible. Disabling it does not turn off the live execution-status poll, manual refresh, or refresh when returning to the tab.
- **Default pull request sort** in **Settings → Integration** applies to the Pull requests page. Recently updated uses the last GitHub update timestamp; Newest and Oldest use creation time. Automatic delivery controls edit the same repository defaults as the dedicated Delivery settings view.

## GitHub connection troubleshooting

Open **System status → GitHub** and verify the application, repository, read credential status, last observation, and request quota independently. If a credential is absent or expired, replace only the correctly scoped read credential in the private deployment's existing binding. Never paste credentials into Task records or reuse a publisher, merger, or Actions credential as a read credential. Check the repository and exact main readback after the update. A read credential repair does not grant publication or merge rights.

## Data checks and recovery

**System status → Data health** can verify the served database partition, schema objects, and selected record/receipt relationships. A downloaded check receipt documents only that check. It is not a database backup. A Site version rollback restores code, not database state. Use a deployment-side verified export and separate restore check before relying on a backup or starting a migration. Leave historical evidence, live records, and scoped authorization in place while investigating a failed check.

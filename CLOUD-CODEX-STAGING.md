# ECC Cloud Codex qualification

Local Codex is the default. Cloud is a distinct, opt-in executor, available
only when explicitly enabled on the application and when a matching Cloud
relay is available. It never falls back to the local worker.

The Cloud relay uses the native Codex CLI 0.175.0 with
`codex exec --cloud --env ENV_ID --json -`. This is not the legacy
`codex cloud exec` command. The owner’s existing ChatGPT CLI login is used;
no GitHub tokens or ECC service credentials are passed to the Codex process.

1. Publish a single-repository Codex environment that is accessible only
   to the owner, bound to main, without secrets or custom internet access.
2. Bind a dedicated Cloud relay to that application's approved repository,
   environment, native CLI executable, isolated local checkout and
   durable journal. Keep ECC credentials in the protected host store.
3. In an isolated test deployment, enable the application-scoped flag
   `OBSERVATORY_CODEX_CLOUD=enabled`. Submit one read-only Cloud task. Verify
   the provider thread ID, streamed completion, and ECC review record. Send
   a separate local-only task and verify it still uses the local worker.
4. Only then enable Cloud on the owner-private Site. Verify no other
   applications receive that worker's claims. Leave Local as the default.

An uncertain stream may mean the remote task still exists or is running.
The relay records the reserved attempt before dispatching and records the
provider's thread ID before reporting it to ECC. It never resubmits an
uncertain attempt or sends a resume turn automatically. The ECC deadline
limits waiting; it does not cancel the provider task.

The CLI saved-environment selector does not attest the exact base SHA.
ECC checks repository main before launch and gives the expected SHA to
the task, but model output is not a custody proof. A Cloud result stores
a bounded summary digest and a thread ID, not a merge candidate. It is
review-only; protected integration and physical-device tests stay on the
currently qualified local path.

## Local chat routing and per-task execution preferences

The private, owner-admitted Local worker can set `staging_codex_project_id`
in its host profile. Use an existing project identifier returned by the
same Codex App Server (not a separate alias from another client). The
worker assigns that project at thread creation while retaining the task's
isolated checkout as its working directory. It sets the title from the
task and includes that title in the initial prompt as a fallback. Existing
conversations are not renamed or moved when resumed.

For the full qualified model catalog, use native Codex CLI 0.175.0 on the
Local host as well. Install the updated workers before enabling
`OBSERVATORY_CODEX_SELECTORS=enabled` in the target application's scope.
The owner can select a model and, for Local only, a compatible thinking
level during admission or when configuring an unclaimed task. Leaving the
fields on the default preserves the worker profile or provider setting.
Selections are frozen per attempt. Local compares the request against
its own live catalog and reports the effective values from App Server.
The worker refuses unsupported choices instead of substituting a model.

Cloud honors the explicitly requested model but manages thinking itself.
The current CLI stream does not report effective model or thinking
metadata. ECC therefore shows the request separately from runtime evidence
and links to the Cloud conversation. It does not represent Cloud results
as merge candidates. The model selector is independent of the Cloud
availability flag. Hosted Command Core staging scopes both flags by the
application binding, so enabling a selector for one application does not
enable Cloud for another.

Use `verification_id` on a Cloud relay profile only for isolated
qualification. A live profile omits this ID and remains bound to its
one configured application. Register/start the Windows relay via
`scripts/agent/Start-EccCloudWorker.ps1` using an absolute host profile
path and the existing scoped Windows credential store. Do not commit
host profiles, cloud environment IDs, credentials, verification IDs or
run journals.

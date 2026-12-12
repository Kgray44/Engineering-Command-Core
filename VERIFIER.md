# Operating The Verifier

Open **The Verifier** in the application's Engineering Command Core workspace. Use **Live** for the current repository and owner partition. The connection indicator reports the last successful operations refresh. A disconnected worker can leave a request queued while previously recorded reviews remain readable.

## Request a review

Choose **New verification**, find a Task, and inspect its exact candidate commit and base in the preview. A standard request requires a current candidate in the Task's verification stage, a recorded implementation session, and stable acceptance criteria. ECC checks these again when the request arrives. Submitting the same eligible candidate again returns the existing standard review. Open the queued run from the dispatch receipt or the **Verification queue**.

A current terminal review may offer **Queue diagnostic reverification**. This creates its own run and retains the original result. It has no repair or delivery authority. For a changed candidate, request a standard review of the new exact source once the Task is eligible. **Cancel queued request** removes a still-queued run from acquisition. The worker lease governs an active run.

## Follow work and read evidence

Open a run from active operations, the queue, history, or the Task's verification links. Copy its direct link or candidate identifier to reference that exact review. Use **Objectives** for criterion results and **Timeline** for ordered lifecycle events. The timer updates locally while execution is active. An objective can remain pending during open-ended investigation until the verifier records a progress signal or its final decision.

**Tests** displays independently observed command receipts when the worker identifies a supported test runner. **Logs** displays sanitized structured records. **Evidence** links the criterion findings to their recorded sources. Historical records with limited telemetry retain their original decisions and show missing data as unavailable.

**Related runs** links implementation attempts, recorded repair dispositions, independent reviews and revision-matched delivery records. Read the current-source and original-outcome indicators together. CI, owner acceptance and protected integration retain their own evidence and permissions.

## Verification intelligence

The run **Overview** shows objective coverage. Open **Findings** to expand the original findings inside a group, **Related runs** to compare an earlier attempt, and **Evidence** to inspect screenshots. A linked, finalized independent review must pass the unchanged objective before the comparison shows a finding as resolved. Missing findings and changed scope remain visible.

Open **Completion recap** from the Task shortcuts to check implementation, independently recorded tests, repair history, GitHub CI, publication, merge, deployment evidence, and owner acceptance.

When Intelligence is enabled for the application, the owner can request an evidence summary (INT-23), visual review (INT-10), or completion recap (INT-25). Results record the source revision and generation time and are labeled advisory. ECC revalidates cached results against the exact sources. The independent Verifier and delivery records remain available during a provider outage.

### Private screenshots

Use an existing screenshot cited as a PNG artifact in the finalized Verifier report. In **Evidence**, attach the PNG and confirm its capture details. The private copy records the run, report digest, revision, capture metadata and a digest of the stored PNG. ECC removes ancillary PNG metadata. Each run can hold up to three copies of up to 512 KiB each. Removing a copy leaves the original artifact citation in place.

Approve a comparable screenshot from an earlier passing standard run as a baseline. A design reference cited by the selected report can also be attached. ECC checks the route, viewport, scale, device profile, theme and recorded application state before sending multiple images. The owner inspects the selected images and grants transmission permission for the analysis. Shared Intelligence settings must permit visual transmission. Synthetic captures use the mock provider and remain labeled.

A review can flag possible clipping, overlap, legibility, missing controls and other visible differences. Browser tests and owner inspection establish interaction, keyboard and focus behavior, animation, performance, semantic accessibility, authorization, backend behavior, and broader responsive coverage.

### Repair consumer

The INT-23 result provides `value.groups` and `value.recommendations`. A consumer revalidates the result through the shared service for the scoped run ID, revision, report digest and optional comparison identity. Call `groupFindings(originalFindings, result.value.groups)` with the canonical run findings. Each group retains the original finding IDs, severity, status, evidence and repair text. Unmatched findings remain visible. When the advisory result is unavailable, the canonical findings remain the repair source. This contract carries no dispatch or delivery authority.

## Analytics and worker health

Date filters apply to runs by request time. Older runs use their last recorded activity where request time is unavailable. Pass rate includes passed, repair-required and rejected outcomes. Timing samples include measured values, with queue and execution duration kept distinct. First and eventual pass rates use decided lineages anchored to their first decided run in the selected scope. Repair success requires an independent pass on a linked repair candidate.

Worker availability reflects an authenticated heartbeat in the last two minutes. An expired lease or recorded interruption explains a stopped run. If the application has no configured verifier worker, authorized users can still inspect evidence. Ask the operator responsible for the application to verify its independent worker connectivity before dispatching a new review.

### Guarded scratch for Windows verification

The Windows reviewer defaults to a read-only filesystem profile with no network.
Where an approved native test needs temporary files, the trusted supervisor may
set both `ECC_VERIFIER_SCRATCH_ROOT` and `ECC_VERIFIER_STORAGE_GUARD`. The scratch
parent must already exist on the host's D: workspace drive, outside the review
state, retained checkouts, and trusted tool roots. The guard is the installed
local reserve-check PowerShell script, not code from the candidate. The
supervisor runs it with a 64 MiB allowance on each drive and checks its typed
receipt before exposing a fresh per-review scratch directory as the only extra
writable path. The child receives that directory through TEMP, TMP and TMPDIR;
source stays read-only and network remains disabled.

The supervisor checks both live reserves while the review runs and again before
it reports evidence. Failure to read the guard, an invalid receipt, or a lost
reserve cannot produce a passing review. This is reserve monitoring, not an OS
filesystem quota. Scratch from interrupted reviews is retained for diagnosis;
clean it under the owning supervisor's retention policy, not from the sandbox.

## Verifier checkout cleanup (Windows D:)

The implementation workspace lifecycle is separate. This feature never removes
linked worktrees, standalone implementation clones, pre-existing Verifier
snapshots, or scratch retained after interruption.

On a coordinated rollout, set `ECC_VERIFIER_CLEANUP_MODE=audit` on the native
Verifier supervisor during rollout. Automatic deletion defaults on for supported
isolated Windows D: custody; use `off` to pause it. New managed seals are tagged
even while paused. An idle or capacity-parked supervisor scans at most 16 names,
evaluates one new managed snapshot, and keeps a rotating cursor. It records an
eligibility or hold result in its own state. Active review, receipt replay and
capacity recovery always take precedence over cleanup. A durable capacity wait
may sweep another eligible snapshot only when no local checkout is in use.

Before deploying default-on or explicit `apply`, roll out the matching Verifier and delivery workers
so both honor the same exclusive per-snapshot consumer lock. Verify their
canonical custody root is the same D: root, isolated from implementation,
supervisor state and trusted executables. The authenticated Verifier-only API
is read-only; it requires the Task to be completed, its current attempt and
candidate to match, a saved independent pass on that exact candidate/tree, no
queued or active review for it, and observed protected-main post-merge CI
passing on the exact landed tree. A policy toggle, a PR-only CI pass, an
implementation turn ending, and a Verifier custody-only result are insufficient.

Apply rechecks proof and clean standalone Git custody under the same consumer
lock, refuses links, dirty/ignored files and unexpected refs/config, and records
intent before quarantining the snapshot on the same volume. It records the
logical bytes walked separately from the observed D: volume change (which can
include unrelated writers). A missing or partial retirement receipt is held for
reconciliation, not silently replayed. Never manually clear a busy checkout lock
or remove an incomplete retirement until the owning processes and receipts
have been reconciled. Do not repurpose this path for legacy cleanup.

Set ECC_VERIFIER_CLEANUP_ONLY=1 for a scheduled housekeeping invocation on
the same trusted roots. It uses the same supervisor lock, honors audit/off,
and never claims/resumes/reports a review or launches Codex. It defers while
a review has local custody or a pending receipt.

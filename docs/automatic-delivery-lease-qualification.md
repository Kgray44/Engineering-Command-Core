# Automatic delivery lease qualification

Automatic intake uses a repository-local concurrent limit, not a lifetime
quota. The default is ten and the owner may reduce it to one. The scheduler
binds the lease to the canonical owner, repository, Task version, attempt,
specification, base and head. A Task or worker cannot nominate a revision or
claim that it passed verification.

## What this mode does

This is a qualification-only VoyageWright route. The scoped backend binding
`OBSERVATORY_AUTOMATIC_DELIVERY_LEASE_MODE=qualify` allows the existing
dedicated delivery credential on trusted worker ingress to invoke
`delivery_lease_tick`. A fixture or explicitly configured readiness worker
can use the existing delivery worker with `voyagewright --qualify-leases --once`.
The command reports counts. It does not check out code, call GitHub, enroll a
Verifier policy, start a Verifier, generate a verdict, create or update a PR, or
merge a candidate. Ordinary workers and the Aetherwake partition cannot use it.
Existing delivery switches, holds and provider permissions remain unchanged.
Set the existing `OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE` to the exact canary
Task ID array for protected qualification. Only an explicit `all` admits
the whole eligible queue. Empty, absent, and invalid scopes admit nobody.
Narrowing the scope also blocks renewal, Verifier claims, inventory and
publication for previously leased Tasks outside it; history is preserved.

No task identifiers, scopes, revision hashes, durability roots, or credentials
are accepted from the claim body. Candidates outside the configured start
window, stopped integrations, active-spec changes, and current external or
storage blocks do not enter this qualification queue. An idle lease expires
and a waiting candidate takes precedence over a previously served one.
Renewal requires a current in-progress independent review; expiry and Task
version changes invalidate an old lease.

## Opt-in native inventory preflight

With separately configured ordinary source roots in the VoyageWright binding,
`voyagewright --qualify-leases --preflight-inventory --once` selects canonical
Task branches backed by an exact independent custody-sealed or full review.
Ambiguous trees, stale Task versions, external/manual holds, and unprotected
legacy Draft branch shapes do not qualify. The native process needs separate
trusted paths in `ECC_DELIVERY_VERIFIER_CUSTODY_ROOT`,
`ECC_DELIVERY_INVENTORY_SCRATCH_ROOT`, and `ECC_DELIVERY_TRUSTED_GIT`.
On Windows, the custody and scratch roots must already be on D: and the
system and scratch volumes must both retain 30 GiB free.

The native worker reads the sealed object store under custody lock, validates
the commit, immediate parent and tree, and derives a NUL-delimited inventory
in disposable sterile bare scratch with Git network protocols disabled.
It never loads the candidate's Git configuration, invokes candidate code,
transfers an object, or creates/updates a ref. The receipt endpoint rechecks
the current exact independent tree, active lease, owner hold and source-root
policy before persisting only a bounded immutable summary.

## Protected publication and repair

The separate pool publication flag enables server-derived, candidate-specific
authority behind trusted worker ingress. Qualification-only runs still cannot
publish. The PR-first path seals the exact candidate and its permitted source
inventory, opens one protected PR, and starts independent full verification of
the published revision. A repair continues the same Task and updates that PR;
its new head needs fresh independent review and required GitHub checks before a
protected merge. Post-merge checks are recorded against the actual landed tree.
The optional completion-first setting runs a small independent check before
publication; it does not replace the later full review or CI.

Never treat an unavailable Verifier model as a candidate defect. The worker
records a stable configuration blocker, without saving raw provider text or
launching the same model in a repair attempt. Fix the provider selection and
verify the exact candidate before advancing delivery.

Fixture tests prove the individual state transitions and protection checks with
simulated GitHub transport. Before enabling a live repository, qualify the
actual hosted worker and dedicated Verifier on a protected disposable candidate:
one PR, a real rejection and bounded same-PR continuation, fresh review and CI
on the repaired head, protected merge, and exact landed receipts. Local provider
tests alone do not satisfy this qualification.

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

No task identifiers, scopes, revision hashes, durability roots, or credentials
are accepted from the claim body. Candidates outside the configured start
window, stopped integrations, active-spec changes, and current external or
storage blocks do not enter this qualification queue. An idle lease expires
and a waiting candidate takes precedence over a previously served one.
Renewal requires a current in-progress independent review; expiry and Task
version changes invalidate an old lease.

## What remains before live publication

The existing PR-first and same-PR generation paths still require named,
separate, exact publication and file authority plus scoped native workers.
The staged Verifier policy needs a durable way to distinguish explicit manual
holds from absent defaults. To enable automatic delivery rather than just
admission, connect a server-owned per-Task grant projection to existing scope
checks at every claim, mutation and readback, preserve protected exact GitHub
paths and unknown-write reconciliation, and independently qualify both delivery
orders using the actual hosted Verifier/worker and a protected disposable
candidate. Never use the qualification flag to substitute for those checks.

The local fixture covers one exact lease through separated full review, a
synthetic protected PR, pending and passing CI, protected merge and exact
landed-tree readback. It mocks GitHub transport and is not evidence of a real
hosted handoff or merge.

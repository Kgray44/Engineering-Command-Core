# Independent landed CI observation

The private ECC `landed_ci_v1` operation is disabled unless
`ECC_LANDED_RECEIPT_COLLECTION_ENABLED=true`. It accepts an integration ID and
idempotency operation ID and explicit application ID from that application's
authenticated private Site owner. Configure the flag on that application binding
(for example `<BINDING>_ECC_LANDED_RECEIPT_COLLECTION_ENABLED=true`), not globally.
The Site
selects the repository and obtains only a repository-scoped GitHub App
read token; the collector cannot call the delivery, repository write, merge,
rerun, or owner approval paths.

At a new, independently reviewed legacy or staged same-PR merge observation,
ECC can preserve a separate 24-hour observation permit in the integration row.
It is bound to the exact tenant, repository, integration, current Task version
and attempt, protected PR head and base, merge reservation, landed commit/tree
and required native checks. It survives expiration of the **delivery**
authorization but not its own expiry, a Task/integration identity change, or
disabling the feature. Existing merged rows are never backfilled.

The collector reads the exact closed, merged PR and then verifies the landed
commit/tree and authenticated required checks from an exact SHA push to main.
A single SQLite compare-and-set writes only the pending receipt and its event.
Missing credentials, incomplete evidence, PR drift or stale local evidence
does not upgrade the receipt. No already recorded terminal receipt is replaced.

This operation does not schedule itself. A future owner-scoped hosted caller
should poll within the permit window and stop when it records passed/failed or
the independent window closes. It cannot recover a merge that was never
observed or a delivery-generation merge awaiting its first observation.

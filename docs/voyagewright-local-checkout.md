# VoyageWright local checkout admission

The worker can refresh the pinned main's Git metadata, but must not assume a
partial fetch supplied the blobs that the VoyageWright lifecycle CLI sizes
before recording its checkout reservation. Before creating a new checkout,
ECC reads the exact pinned full tree locally and rejects unknown blob sizes.
Both the check and the lifecycle create subprocess disable Git lazy fetching
and transports. The existing storage guard and registry reservation still
authorize materialization. Existing retained checkout renewal uses its own
pinned custody checks.

If the Task reports incomplete_cache during pinned-commit verification, no
checkout was reserved by this attempt. Do not retry it unchanged, fake a
successful receipt, or lower the 30 GiB floor. Have the operator establish the
current exact, standalone D-managed Git closure using a separately admitted
storage allocation, then perform the normal checked retry. Matching the
commit SHA alone does not prove the object closure can be sized offline.

A follow-up unattended hydration path needs a protected-revision-bound
size/identity manifest (or a verified pack artifact with an exact compressed
length and checksum), an explicit D cost estimate and reservation before
network writes, and a hard bounded transfer to a private same-drive directory.
Validate the exact Git commit/tree and local closure with transports disabled
before promotion. Recheck the expected protected revision and reservations at
each handoff, leave previous Git/registry custody intact, and record no-space,
incomplete, or concurrent-drift outcomes distinctly. This change does not
perform that automatic hydration.

# Exact-task native Verifier worker

Set `ECC_VERIFIER_TASK_ID` to one existing Task UUID (including the `task_` prefix) to limit a native worker's claim, automatic enrollment, expired-review recovery, and policy-authorized continuation checks to that Task. This does not authorize verification or delivery by itself. Keep the owner policy, repository/app role, normal shared concurrency cap, and exact receipt requirements in place.

Use a new worker journal/state root for the scope; never reassign a journal belonging to a different Task or switch it to the general pool. The new native worker uses a distinct, worker-only `claim_task` operation, so an older Site rejects it rather than treating it as an unrestricted `claim`. Deploy the compatible Site ingress and runtime before starting a scoped supervisor. Leave existing unscoped workers untouched.

On Windows pre-create dedicated, resolved D: state, workspaces, scratch, and an independently authorized D: `CODEX_HOME`. The worker will not provision or migrate a profile or reuse C:-resident write paths for scoped state. The model sandbox remains read-only except for its admitted scratch. Scoped worker mode does not perform repository-wide cleanup; keep normal cleanup scheduling separate. Any allowed checkout-source, worker or cleanup registry access is still subject to its existing custody and reserve guards.

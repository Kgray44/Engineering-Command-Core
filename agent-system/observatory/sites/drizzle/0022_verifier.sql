CREATE TABLE verifier_reviews (
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  task_version INTEGER NOT NULL,
  attempt_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  policy_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('queued','active','passed','repair-required','externally-blocked','rejected')),
  receipt TEXT,
  lease_until INTEGER,
  snapshot TEXT NOT NULL,
  report TEXT,
  report_digest TEXT,
  repair_checked_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, namespace, repository, id),
  UNIQUE (owner_id, namespace, repository, receipt),
  FOREIGN KEY (owner_id, namespace, task_id) REFERENCES proposals (owner_id, namespace, task_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX verifier_candidate_policy ON verifier_reviews
  (owner_id, namespace, repository, task_id, task_version, attempt_id, revision, COALESCE(policy_id,'manual'));
--> statement-breakpoint
CREATE INDEX verifier_queue ON verifier_reviews (owner_id, namespace, repository, state, updated_at);
--> statement-breakpoint
CREATE TABLE verifier_policies (
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  task_id TEXT NOT NULL,
  id TEXT NOT NULL,
  configuration TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id,namespace,repository,task_id),
  FOREIGN KEY (owner_id,namespace,task_id) REFERENCES proposals (owner_id,namespace,task_id)
);

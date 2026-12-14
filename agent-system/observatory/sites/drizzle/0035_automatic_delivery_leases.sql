CREATE TABLE automatic_delivery_leases (
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL CHECK(namespace='live'),
  repository TEXT NOT NULL,
  task_id TEXT NOT NULL,
  task_version INTEGER NOT NULL,
  attempt_id TEXT NOT NULL,
  spec_version INTEGER NOT NULL,
  revision TEXT NOT NULL,
  base_revision TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, namespace, repository, task_id),
  FOREIGN KEY (owner_id, namespace, task_id) REFERENCES proposals(owner_id, namespace, task_id)
);
--> statement-breakpoint
CREATE INDEX automatic_delivery_lease_capacity ON automatic_delivery_leases(owner_id, namespace, repository, expires_at);
CREATE TABLE automatic_delivery_inventory (
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL CHECK(namespace='live'),
  repository TEXT NOT NULL,
  task_id TEXT NOT NULL,
  task_version INTEGER NOT NULL,
  attempt_id TEXT NOT NULL,
  spec_version INTEGER NOT NULL,
  revision TEXT NOT NULL,
  base_revision TEXT NOT NULL,
  tree TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  receipt TEXT NOT NULL,
  PRIMARY KEY (owner_id, namespace, repository, task_id, task_version, attempt_id, revision),
  UNIQUE(owner_id, namespace, repository, operation_id),
  FOREIGN KEY (owner_id, namespace, task_id) REFERENCES proposals(owner_id, namespace, task_id)
);
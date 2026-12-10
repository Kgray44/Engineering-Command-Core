ALTER TABLE verifier_reviews ADD COLUMN requested_at INTEGER;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN assigned_at INTEGER;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN started_at INTEGER;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN completed_at INTEGER;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN heartbeat_at INTEGER;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN interrupted_at INTEGER;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN interruption_reason TEXT;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN worker_id TEXT;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN cancelled_at INTEGER;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN diagnostic_request_id TEXT;
--> statement-breakpoint
DROP INDEX verifier_candidate_policy;
--> statement-breakpoint
CREATE UNIQUE INDEX verifier_candidate_policy ON verifier_reviews
  (owner_id, namespace, repository, task_id, task_version, attempt_id, revision, COALESCE(policy_id,'manual'))
  WHERE diagnostic_request_id IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX verifier_diagnostic_request ON verifier_reviews
  (owner_id,namespace,repository,diagnostic_request_id) WHERE diagnostic_request_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX verifier_requested ON verifier_reviews
  (owner_id, namespace, repository, requested_at DESC, id);
--> statement-breakpoint
CREATE INDEX verifier_worker_activity ON verifier_reviews
  (owner_id, namespace, repository, worker_id, state, lease_until);
--> statement-breakpoint
CREATE TABLE verifier_workers (
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  version TEXT,
  capabilities TEXT NOT NULL,
  PRIMARY KEY (owner_id,namespace,repository,worker_id)
);
--> statement-breakpoint
CREATE TABLE verifier_run_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  review_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE (owner_id,namespace,repository,review_id,event_key),
  FOREIGN KEY (owner_id,namespace,repository,review_id)
    REFERENCES verifier_reviews (owner_id,namespace,repository,id)
);
--> statement-breakpoint
CREATE INDEX verifier_run_event_cursor ON verifier_run_events
  (owner_id,namespace,repository,review_id,sequence);
--> statement-breakpoint
CREATE TRIGGER verifier_run_started AFTER INSERT ON verifier_run_events
WHEN NEW.kind='worker_started'
BEGIN
  UPDATE verifier_reviews SET started_at=COALESCE(started_at,CASE
    WHEN json_extract(NEW.payload,'$.observed_at') BETWEEN assigned_at AND NEW.recorded_at
    THEN json_extract(NEW.payload,'$.observed_at')
    WHEN json_type(NEW.payload,'$.observed_at') IS NULL THEN NEW.recorded_at
  END)
  WHERE owner_id=NEW.owner_id AND namespace=NEW.namespace AND repository=NEW.repository AND id=NEW.review_id;
END;
--> statement-breakpoint
CREATE TRIGGER verifier_run_enrolled AFTER INSERT ON verifier_reviews
WHEN NEW.requested_at IS NOT NULL
BEGIN
  INSERT INTO verifier_run_events (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
  VALUES (NEW.owner_id,NEW.namespace,NEW.repository,NEW.id,'server:queued','queued','lifecycle',NEW.requested_at,'{}');
END;
--> statement-breakpoint
CREATE TRIGGER verifier_run_assigned AFTER UPDATE OF assigned_at ON verifier_reviews
WHEN NEW.assigned_at IS NOT NULL AND OLD.assigned_at IS NULL
BEGIN
  INSERT INTO verifier_run_events (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
  VALUES (NEW.owner_id,NEW.namespace,NEW.repository,NEW.id,'server:assigned','assigned','lifecycle',NEW.assigned_at,
          json_object('worker_id',NEW.worker_id));
END;
--> statement-breakpoint
CREATE TRIGGER verifier_run_finalized AFTER UPDATE OF completed_at ON verifier_reviews
WHEN NEW.completed_at IS NOT NULL AND OLD.completed_at IS NULL
BEGIN
  INSERT INTO verifier_run_events (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
  SELECT NEW.owner_id,NEW.namespace,NEW.repository,NEW.id,'server:objective:'||json_extract(value,'$.id'),
    'objective_completed','objective',NEW.completed_at,
    json_object('criterion_id',json_extract(value,'$.id'),'status',json_extract(value,'$.status'))
  FROM json_each(NEW.report,'$.criteria') ORDER BY key;
  INSERT INTO verifier_run_events (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
  VALUES (NEW.owner_id,NEW.namespace,NEW.repository,NEW.id,'server:finalized','finalized','lifecycle',NEW.completed_at,
          json_object('outcome',NEW.state));
END;
--> statement-breakpoint
CREATE TRIGGER verifier_run_interrupted AFTER UPDATE OF interrupted_at ON verifier_reviews
WHEN NEW.interrupted_at IS NOT NULL AND OLD.interrupted_at IS NULL
BEGIN
  INSERT INTO verifier_run_events (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
  VALUES (NEW.owner_id,NEW.namespace,NEW.repository,NEW.id,'server:interrupted','execution_interrupted','lifecycle',NEW.interrupted_at,
          json_object('reason',NEW.interruption_reason,'severity','warning'));
END;
--> statement-breakpoint
CREATE TRIGGER verifier_run_cancelled AFTER UPDATE OF cancelled_at ON verifier_reviews
WHEN NEW.cancelled_at IS NOT NULL AND OLD.cancelled_at IS NULL
BEGIN
  INSERT INTO verifier_run_events (owner_id,namespace,repository,review_id,event_key,kind,category,recorded_at,payload)
  VALUES (NEW.owner_id,NEW.namespace,NEW.repository,NEW.id,'server:cancelled','cancelled','lifecycle',NEW.cancelled_at,'{}');
END;

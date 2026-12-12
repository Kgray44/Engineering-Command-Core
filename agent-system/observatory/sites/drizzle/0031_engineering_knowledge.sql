CREATE TABLE engineering_knowledge_progress (
  application_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  source TEXT NOT NULL,
  cursor INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER,
  last_success_at INTEGER,
  retry_at INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  failure TEXT,
  caught_up INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (application_id,owner_id,namespace,repository,source)
);
--> statement-breakpoint
CREATE TABLE engineering_development_notes (
  application_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (application_id,owner_id,namespace,repository,id)
);
--> statement-breakpoint
CREATE INDEX engineering_notes_task ON engineering_development_notes
  (application_id,owner_id,namespace,repository,task_id,observed_at DESC,id);
--> statement-breakpoint
CREATE TABLE engineering_telemetry_changes (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  task_id TEXT NOT NULL,
  UNIQUE (owner_id,namespace,task_id)
);
--> statement-breakpoint
CREATE TRIGGER engineering_telemetry_registered AFTER INSERT ON task_telemetry
BEGIN
  INSERT INTO engineering_telemetry_changes (owner_id,namespace,task_id)
  VALUES (NEW.owner_id,NEW.namespace,NEW.task_id);
END;
--> statement-breakpoint
CREATE TRIGGER engineering_telemetry_changed AFTER UPDATE OF payload ON task_telemetry
WHEN NEW.digest <> OLD.digest
BEGIN
  INSERT OR REPLACE INTO engineering_telemetry_changes (owner_id,namespace,task_id)
  VALUES (NEW.owner_id,NEW.namespace,NEW.task_id);
END;
--> statement-breakpoint
CREATE TABLE engineering_context_receipts (
  application_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  consumer TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  lesson_ids TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (application_id,owner_id,namespace,repository,consumer,subject_id)
);
--> statement-breakpoint
CREATE INDEX engineering_context_task ON engineering_context_receipts
  (application_id,owner_id,namespace,repository,task_id,recorded_at DESC);

CREATE TABLE automatic_verifier_holds (
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  task_id TEXT NOT NULL,
  marker_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, namespace, repository, task_id),
  FOREIGN KEY (owner_id, namespace, task_id) REFERENCES proposals(owner_id, namespace, task_id)
);
--> statement-breakpoint
ALTER TABLE verifier_policies ADD COLUMN owner_resumption_marker TEXT;
--> statement-breakpoint
CREATE TRIGGER automatic_verifier_hold_invalidate AFTER INSERT ON automatic_verifier_holds
BEGIN
  DELETE FROM verifier_policies WHERE owner_id=NEW.owner_id AND namespace=NEW.namespace
    AND repository=NEW.repository AND task_id=NEW.task_id;
  DELETE FROM automatic_delivery_leases WHERE owner_id=NEW.owner_id AND namespace=NEW.namespace
    AND repository=NEW.repository AND task_id=NEW.task_id;
END;
--> statement-breakpoint
CREATE TRIGGER automatic_verifier_hold_refresh AFTER UPDATE ON automatic_verifier_holds
BEGIN
  DELETE FROM verifier_policies WHERE owner_id=NEW.owner_id AND namespace=NEW.namespace
    AND repository=NEW.repository AND task_id=NEW.task_id;
  DELETE FROM automatic_delivery_leases WHERE owner_id=NEW.owner_id AND namespace=NEW.namespace
    AND repository=NEW.repository AND task_id=NEW.task_id;
END;
--> statement-breakpoint
CREATE TRIGGER automatic_verifier_hold_resume_insert AFTER INSERT ON verifier_policies
WHEN NEW.owner_resumption_marker IS NOT NULL
BEGIN
  DELETE FROM automatic_verifier_holds WHERE owner_id=NEW.owner_id AND namespace=NEW.namespace
    AND repository=NEW.repository AND task_id=NEW.task_id AND marker_id=NEW.owner_resumption_marker;
END;
--> statement-breakpoint
CREATE TRIGGER automatic_verifier_hold_resume_update AFTER UPDATE OF owner_resumption_marker ON verifier_policies
WHEN NEW.owner_resumption_marker IS NOT NULL
BEGIN
  DELETE FROM automatic_verifier_holds WHERE owner_id=NEW.owner_id AND namespace=NEW.namespace
    AND repository=NEW.repository AND task_id=NEW.task_id AND marker_id=NEW.owner_resumption_marker;
END;

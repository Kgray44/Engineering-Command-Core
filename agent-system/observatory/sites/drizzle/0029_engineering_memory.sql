CREATE TABLE engineering_lessons (
  application_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('proposed','corroborated','superseded','revoked','deleted')),
  signature TEXT,
  project_id TEXT,
  payload TEXT NOT NULL,
  applicability TEXT NOT NULL DEFAULT '{}',
  contraindications TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  last_validated_at INTEGER,
  expires_at INTEGER,
  superseded_by TEXT,
  PRIMARY KEY (application_id,owner_id,namespace,repository,id),
  FOREIGN KEY (application_id,owner_id,namespace,repository,superseded_by)
    REFERENCES engineering_lessons(application_id,owner_id,namespace,repository,id)
);
--> statement-breakpoint
CREATE INDEX engineering_lessons_retrieval ON engineering_lessons
  (application_id,owner_id,namespace,repository,status,last_validated_at DESC,created_at DESC);
--> statement-breakpoint
CREATE INDEX engineering_lessons_signature ON engineering_lessons
  (application_id,owner_id,namespace,repository,signature,project_id);
--> statement-breakpoint
CREATE TABLE engineering_lesson_observations (
  application_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  review_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('failure','verification')),
  payload TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (application_id,owner_id,namespace,repository,lesson_id,review_id),
  FOREIGN KEY (application_id,owner_id,namespace,repository,lesson_id)
    REFERENCES engineering_lessons(application_id,owner_id,namespace,repository,id)
);
--> statement-breakpoint
CREATE TABLE engineering_lesson_feedback (
  application_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  id TEXT NOT NULL,
  rating TEXT NOT NULL CHECK (rating IN ('helpful','not_helpful','inapplicable')),
  note TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (application_id,owner_id,namespace,repository,lesson_id,id),
  FOREIGN KEY (application_id,owner_id,namespace,repository,lesson_id)
    REFERENCES engineering_lessons(application_id,owner_id,namespace,repository,id)
);
--> statement-breakpoint
CREATE TRIGGER engineering_lesson_erase_children AFTER UPDATE OF status ON engineering_lessons
WHEN NEW.status='deleted' AND OLD.status<>'deleted'
BEGIN
  DELETE FROM engineering_lesson_observations
    WHERE application_id=OLD.application_id AND owner_id=OLD.owner_id AND namespace=OLD.namespace
      AND repository=OLD.repository AND lesson_id=OLD.id;
  DELETE FROM engineering_lesson_feedback
    WHERE application_id=OLD.application_id AND owner_id=OLD.owner_id AND namespace=OLD.namespace
      AND repository=OLD.repository AND lesson_id=OLD.id;
END;

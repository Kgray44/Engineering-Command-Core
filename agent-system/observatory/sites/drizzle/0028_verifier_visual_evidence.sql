CREATE TABLE verifier_visual_evidence (
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  application_id TEXT NOT NULL,
  review_id TEXT NOT NULL,
  id TEXT NOT NULL,
  revision TEXT NOT NULL,
  report_digest TEXT NOT NULL,
  artifact_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  metadata TEXT NOT NULL CHECK(json_valid(metadata)),
  png_base64 TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,namespace,repository,review_id,id),
  UNIQUE(owner_id,namespace,repository,review_id,artifact_path),
  FOREIGN KEY(owner_id,namespace,repository,review_id) REFERENCES verifier_reviews(owner_id,namespace,repository,id)
);

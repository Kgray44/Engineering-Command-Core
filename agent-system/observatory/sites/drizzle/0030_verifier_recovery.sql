DROP INDEX verifier_candidate_policy;
--> statement-breakpoint
CREATE UNIQUE INDEX verifier_candidate_policy ON verifier_reviews
  (owner_id, namespace, repository, task_id, task_version, attempt_id, revision, COALESCE(policy_id,'manual'))
  WHERE diagnostic_request_id IS NULL AND json_extract(snapshot,'$.recovery_of') IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX verifier_recovery_once ON verifier_reviews
  (owner_id, namespace, repository, json_extract(snapshot,'$.recovery_of'))
  WHERE json_extract(snapshot,'$.recovery_of') IS NOT NULL;

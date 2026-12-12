ALTER TABLE verifier_reviews ADD COLUMN storage_wait_bytes INTEGER;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN storage_wait_profile TEXT;
--> statement-breakpoint
ALTER TABLE verifier_reviews ADD COLUMN storage_wait_operation TEXT;

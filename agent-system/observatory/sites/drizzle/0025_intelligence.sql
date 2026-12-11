CREATE TABLE intelligence_settings (
  application TEXT NOT NULL,
  repository TEXT NOT NULL,
  owner TEXT NOT NULL,
  namespace TEXT NOT NULL,
  revision INTEGER NOT NULL,
  document TEXT NOT NULL CHECK (json_valid(document)),
  PRIMARY KEY (application, repository, owner, namespace)
);
--> statement-breakpoint
CREATE TABLE intelligence_requests (
  id TEXT PRIMARY KEY,
  application TEXT NOT NULL,
  repository TEXT NOT NULL,
  owner TEXT NOT NULL,
  namespace TEXT NOT NULL,
  capability TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  operation_id TEXT,
  month TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  state TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('inference', 'cache')),
  model TEXT NOT NULL,
  price_version TEXT NOT NULL,
  escalated INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,
  charge INTEGER,
  latency INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cached_tokens INTEGER,
  reasoning_tokens INTEGER,
  attempts TEXT CHECK (attempts IS NULL OR json_valid(attempts)),
  result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
  expires_at INTEGER,
  feedback TEXT CHECK (feedback IN ('helpful', 'unhelpful')),
  UNIQUE (application, repository, owner, namespace, operation_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX intelligence_active_fingerprint ON intelligence_requests
  (application, repository, owner, namespace, fingerprint) WHERE state = 'RUNNING';
--> statement-breakpoint
CREATE INDEX intelligence_cache ON intelligence_requests
  (application, repository, owner, namespace, capability, fingerprint, finished_at DESC) WHERE result_json IS NOT NULL;
--> statement-breakpoint
CREATE INDEX intelligence_budget ON intelligence_requests (namespace, month, application, repository, owner);
--> statement-breakpoint
CREATE TRIGGER intelligence_result_immutable
BEFORE UPDATE OF result_json ON intelligence_requests
WHEN OLD.result_json IS NOT NULL AND NEW.result_json IS NOT NULL AND OLD.result_json IS NOT NEW.result_json
BEGIN
  SELECT RAISE(ABORT, 'Intelligence result is immutable');
END;

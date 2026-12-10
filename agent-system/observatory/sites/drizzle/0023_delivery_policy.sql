CREATE TABLE IF NOT EXISTS integration_delivery_settings (
  owner_id TEXT NOT NULL,
  repository TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  settings TEXT NOT NULL CHECK(json_valid(settings)),
  PRIMARY KEY (owner_id, repository)
);

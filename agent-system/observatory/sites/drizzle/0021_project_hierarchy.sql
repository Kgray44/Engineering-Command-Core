CREATE TABLE project_categories (
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (owner_id, namespace, id),
  UNIQUE (owner_id, namespace, name_key)
);
--> statement-breakpoint
CREATE INDEX project_hierarchy_parent ON projects(owner_id, namespace, json_extract(metadata, '$.parent_project_id'));

--> statement-breakpoint
CREATE TRIGGER project_hierarchy_insert BEFORE INSERT ON projects
BEGIN
  SELECT RAISE(ABORT, 'Invalid project hierarchy') WHERE
    (json_extract(NEW.metadata, '$.parent_project_id') IS NOT NULL AND (
      json_extract(NEW.metadata, '$.category_id') IS NOT NULL OR
      NOT EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = NEW.owner_id AND p.namespace = NEW.namespace
        AND p.id = json_extract(NEW.metadata, '$.parent_project_id') AND p.status <> 'archived') OR
      EXISTS (
        WITH RECURSIVE ancestors(id) AS (
          SELECT json_extract(NEW.metadata, '$.parent_project_id')
          UNION
          SELECT json_extract(p.metadata, '$.parent_project_id') FROM ancestors a
            JOIN projects p ON p.owner_id = NEW.owner_id AND p.namespace = NEW.namespace AND p.id = a.id
        )
        SELECT 1 FROM ancestors WHERE id = NEW.id
      )
    )) OR (
      json_extract(NEW.metadata, '$.category_id') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM project_categories c WHERE c.owner_id = NEW.owner_id AND c.namespace = NEW.namespace
          AND c.id = json_extract(NEW.metadata, '$.category_id')
      )
    );
END;

--> statement-breakpoint
CREATE TRIGGER project_hierarchy_update BEFORE UPDATE OF metadata ON projects
WHEN json_extract(NEW.metadata, '$.parent_project_id') IS NOT json_extract(OLD.metadata, '$.parent_project_id')
  OR json_extract(NEW.metadata, '$.category_id') IS NOT json_extract(OLD.metadata, '$.category_id')
BEGIN
  SELECT RAISE(ABORT, 'Invalid project hierarchy') WHERE
    (json_extract(NEW.metadata, '$.parent_project_id') IS NOT NULL AND (
      json_extract(NEW.metadata, '$.category_id') IS NOT NULL OR
      NOT EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = NEW.owner_id AND p.namespace = NEW.namespace
        AND p.id = json_extract(NEW.metadata, '$.parent_project_id') AND p.status <> 'archived') OR
      EXISTS (
        WITH RECURSIVE ancestors(id) AS (
          SELECT json_extract(NEW.metadata, '$.parent_project_id')
          UNION
          SELECT json_extract(p.metadata, '$.parent_project_id') FROM ancestors a
            JOIN projects p ON p.owner_id = NEW.owner_id AND p.namespace = NEW.namespace AND p.id = a.id
        )
        SELECT 1 FROM ancestors WHERE id = NEW.id
      )
    )) OR (
      json_extract(NEW.metadata, '$.category_id') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM project_categories c WHERE c.owner_id = NEW.owner_id AND c.namespace = NEW.namespace
          AND c.id = json_extract(NEW.metadata, '$.category_id')
      )
    );
END;

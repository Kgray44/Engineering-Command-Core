CREATE TABLE delivery_generation_events(
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  integration_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  generation_id TEXT NOT NULL,
  generation_number INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('generation_opened','advance_reserved','advance_observed')),
  record TEXT NOT NULL CHECK(json_valid(record)),
  PRIMARY KEY(owner_id,namespace,repository,integration_id,ordinal),
  UNIQUE(owner_id,namespace,repository,event_id)
);
--> statement-breakpoint
CREATE TRIGGER no_generation_update BEFORE UPDATE ON delivery_generation_events
  BEGIN SELECT RAISE(ABORT,'Generation evidence is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER no_generation_delete BEFORE DELETE ON delivery_generation_events
  BEGIN SELECT RAISE(ABORT,'Generation evidence is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER delivery_generation_apply_admission AFTER UPDATE OF engine ON proposals
WHEN json_type(NEW.engine,'$.event.generation_opened')='object'
BEGIN
  INSERT INTO delivery_generation_events(owner_id,namespace,repository,integration_id,task_id,
    ordinal,generation_id,generation_number,event_id,kind,record)
  SELECT NEW.owner_id,NEW.namespace,h.repository,h.integration_id,NEW.task_id,h.ordinal+1,
    json_extract(NEW.engine,'$.event.generation_opened.generation_id'),
    h.generation_number+1,json_extract(NEW.engine,'$.event.operation_id'),'generation_opened',
    json_extract(NEW.engine,'$.event.generation_opened')
  FROM delivery_generation_events h JOIN integration_runs i ON i.owner_id=h.owner_id AND i.namespace=h.namespace AND i.id=h.integration_id
  JOIN verifier_policies k ON k.owner_id=h.owner_id AND k.namespace=h.namespace AND k.repository=h.repository AND k.task_id=h.task_id
  JOIN verifier_reviews v ON v.owner_id=k.owner_id AND v.namespace=k.namespace AND v.repository=k.repository AND v.task_id=k.task_id AND v.policy_id=k.id
  WHERE h.owner_id=NEW.owner_id AND h.namespace=NEW.namespace AND h.task_id=OLD.task_id
    AND h.repository=json_extract(NEW.record,'$.repository')
    AND h.event_id=json_extract(NEW.engine,'$.event.generation_opened.prior_event_id')
    AND h.integration_id=json_extract(NEW.engine,'$.event.generation_opened.integration_id')
    AND h.kind='advance_observed' AND h.generation_number<3
    AND h.generation_number+1=json_extract(NEW.engine,'$.event.generation_opened.number')
    AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
      AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal)
    AND i.task_id=OLD.task_id AND i.version=json_extract(NEW.engine,'$.event.generation_opened.integration_version') AND i.state='blocked'
    AND i.head_sha=json_extract(NEW.engine,'$.event.generation_opened.previous_head')
    AND i.pr_number=json_extract(NEW.engine,'$.event.generation_opened.pr_number')
    AND json_extract(i.record,'$.same_pull_advance.status')='observed'
    AND json_extract(i.record,'$.same_pull_advance.attempt_id')=v.attempt_id
    AND json_extract(i.record,'$.same_pull_advance.review_id')=v.id
    AND json_extract(i.record,'$.same_pull_advance.base')=json_extract(NEW.engine,'$.event.generation_opened.base_stop')
    AND json_extract(i.record,'$.reviewed_source.tree_sha')=json_extract(NEW.engine,'$.event.generation_opened.previous_tree')
    AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
    AND k.id=json_extract(NEW.engine,'$.event.generation_opened.policy_id')
    AND k.expires_at>json_extract(NEW.engine,'$.event.generation_opened.opened_at')
    AND json_extract(k.configuration,'$.max_repairs')>=json_extract(NEW.engine,'$.event.generation_opened.spent')
    AND v.id=json_extract(NEW.engine,'$.event.generation_opened.previous_review_id')
    AND v.report_digest=json_extract(NEW.engine,'$.event.generation_opened.previous_report_digest')
    AND v.attempt_id=json_extract(NEW.engine,'$.event.generation_opened.previous_attempt')
    AND v.task_version=OLD.version AND v.revision=i.head_sha
    AND v.state='passed' AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL
    AND json_extract(v.snapshot,'$.purpose')='full';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Delivery generation admission fence changed') END;
END;

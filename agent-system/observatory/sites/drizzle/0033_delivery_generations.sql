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
  kind TEXT NOT NULL CHECK(kind IN ('generation_opened','verifier_continued','advance_reserved','advance_observed')),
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
    AND ((json_type(i.record,'$.delivery_generation_advance') IS NULL
          AND json_extract(i.record,'$.same_pull_advance.status')='observed'
          AND json_extract(i.record,'$.same_pull_advance.attempt_id')=v.attempt_id
          AND json_extract(i.record,'$.same_pull_advance.review_id')=v.id
          AND json_extract(i.record,'$.same_pull_advance.base')=json_extract(NEW.engine,'$.event.generation_opened.base_stop')
          AND json_extract(i.record,'$.reviewed_source.tree_sha')=json_extract(NEW.engine,'$.event.generation_opened.previous_tree'))
        OR (json_extract(i.record,'$.delivery_generation_advance.kind')='advance_observed'
          AND json_extract(i.record,'$.delivery_generation_advance.event_id')=h.event_id
          AND json_extract(i.record,'$.delivery_generation_advance.attempt_id')=v.attempt_id
          AND json_extract(i.record,'$.delivery_generation_advance.review_id')=v.id
          AND json_extract(i.record,'$.delivery_generation_advance.base_stop')=json_extract(NEW.engine,'$.event.generation_opened.base_stop')
          AND json_extract(i.record,'$.delivery_generation_advance.tree')=json_extract(NEW.engine,'$.event.generation_opened.previous_tree')))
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
--> statement-breakpoint
CREATE TRIGGER delivery_generation_apply_readback AFTER UPDATE OF record ON integration_runs
WHEN json_type(NEW.record,'$.delivery_generation_advance')='object'
 AND json_extract(NEW.record,'$.delivery_generation_advance.event_id') IS NOT json_extract(OLD.record,'$.delivery_generation_advance.event_id')
BEGIN
  INSERT INTO delivery_generation_events(owner_id,namespace,repository,integration_id,task_id,
    ordinal,generation_id,generation_number,event_id,kind,record)
  SELECT OLD.owner_id,OLD.namespace,h.repository,OLD.id,OLD.task_id,h.ordinal+1,h.generation_id,h.generation_number,
    json_extract(NEW.record,'$.delivery_generation_advance.event_id'),'advance_observed',
    json_extract(NEW.record,'$.delivery_generation_advance')
  FROM delivery_generation_events h
  WHERE h.owner_id=OLD.owner_id AND h.namespace=OLD.namespace AND h.integration_id=OLD.id AND h.task_id=OLD.task_id
    AND h.repository=json_extract(OLD.record,'$.repository')
    AND h.kind='advance_reserved' AND h.event_id=json_extract(NEW.record,'$.delivery_generation_advance.reservation_event')
    AND h.generation_id=json_extract(NEW.record,'$.delivery_generation_advance.generation_id')
    AND h.generation_number=json_extract(NEW.record,'$.delivery_generation_advance.number')
    AND OLD.head_sha=json_extract(h.record,'$.previous_head') AND NEW.head_sha=json_extract(h.record,'$.head')
    AND OLD.pr_number=json_extract(h.record,'$.pr_number') AND NEW.pr_number=OLD.pr_number
    AND NEW.version=OLD.version+1 AND NEW.state='checking' AND OLD.state IN ('blocked','checking','merge_ready')
    AND json_extract(OLD.record,'$.published_branch')=json_extract(h.record,'$.branch')
    AND json_extract(NEW.record,'$.same_pull_advance')=json_extract(OLD.record,'$.same_pull_advance')
    AND json_extract(NEW.record,'$.delivery_generation_advance.tree')=json_extract(h.record,'$.tree')
    AND json_extract(NEW.record,'$.delivery_generation_advance.review_id')=json_extract(h.record,'$.review_id')
    AND json_extract(NEW.record,'$.delivery_generation_advance.report_digest')=json_extract(h.record,'$.report_digest')
    AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
      AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Delivery generation readback fence changed') END;
END;
--> statement-breakpoint
CREATE TABLE delivery_generation_transfer_leases(
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  integration_id TEXT NOT NULL,
  generation_id TEXT NOT NULL,
  reservation_event TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  send_event TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,namespace,repository,integration_id,generation_id,reservation_event),
  UNIQUE(owner_id,namespace,repository,send_event)
);
--> statement-breakpoint
CREATE TABLE delivery_generation_proofs(
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  integration_id TEXT NOT NULL,
  generation_id TEXT NOT NULL,
  opening_event TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  proof_branch TEXT NOT NULL,
  candidate TEXT NOT NULL,
  tree TEXT NOT NULL,
  review_id TEXT NOT NULL,
  report_digest TEXT NOT NULL,
  send_event TEXT,
  verified_at INTEGER,
  PRIMARY KEY(owner_id,namespace,repository,integration_id,generation_id),
  UNIQUE(owner_id,namespace,repository,claim_id),
  UNIQUE(owner_id,namespace,repository,send_event)
);
--> statement-breakpoint
CREATE TRIGGER preserve_generation_proof_identity BEFORE UPDATE ON delivery_generation_proofs
WHEN NEW.owner_id IS NOT OLD.owner_id OR NEW.namespace IS NOT OLD.namespace OR NEW.repository IS NOT OLD.repository
 OR NEW.integration_id IS NOT OLD.integration_id OR NEW.generation_id IS NOT OLD.generation_id
 OR NEW.opening_event IS NOT OLD.opening_event OR NEW.claim_id IS NOT OLD.claim_id OR NEW.worker_id IS NOT OLD.worker_id
 OR NEW.expires_at IS NOT OLD.expires_at OR NEW.proof_branch IS NOT OLD.proof_branch OR NEW.candidate IS NOT OLD.candidate
 OR NEW.tree IS NOT OLD.tree OR NEW.review_id IS NOT OLD.review_id OR NEW.report_digest IS NOT OLD.report_digest
 OR (OLD.send_event IS NOT NULL AND NEW.send_event IS NOT OLD.send_event)
 OR (OLD.verified_at IS NOT NULL AND NEW.verified_at IS NOT OLD.verified_at)
BEGIN SELECT RAISE(ABORT,'Generation proof receipt is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER no_generation_proof_delete BEFORE DELETE ON delivery_generation_proofs
BEGIN SELECT RAISE(ABORT,'Generation proof receipt is immutable'); END;
--> statement-breakpoint
CREATE TABLE delivery_generation_merges(
  owner_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  repository TEXT NOT NULL,
  integration_id TEXT NOT NULL,
  generation_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  record TEXT NOT NULL CHECK(json_valid(record)),
  send_event TEXT,
  terminal_observation TEXT CHECK(terminal_observation IS NULL OR
    (json_valid(terminal_observation) AND json_extract(terminal_observation,'$.state') IN ('merge_not_sent','merge_rejected'))),
  landed_sha TEXT,
  landed_receipt TEXT CHECK(landed_receipt IS NULL OR json_valid(landed_receipt)),
  PRIMARY KEY(owner_id,namespace,repository,integration_id,generation_id),
  UNIQUE(owner_id,namespace,repository,reservation_id),
  UNIQUE(owner_id,namespace,repository,send_event)
);
--> statement-breakpoint
CREATE TRIGGER preserve_delivery_generation_merge_receipt BEFORE UPDATE ON delivery_generation_merges
WHEN NEW.owner_id IS NOT OLD.owner_id OR NEW.namespace IS NOT OLD.namespace OR NEW.repository IS NOT OLD.repository
 OR NEW.integration_id IS NOT OLD.integration_id OR NEW.generation_id IS NOT OLD.generation_id
 OR NEW.reservation_id IS NOT OLD.reservation_id OR NEW.record IS NOT OLD.record
 OR (OLD.send_event IS NOT NULL AND NEW.send_event IS NOT OLD.send_event)
 OR (OLD.terminal_observation IS NOT NULL AND NEW.terminal_observation IS NOT OLD.terminal_observation)
 OR (NEW.terminal_observation IS NOT NULL AND (NEW.send_event IS NULL OR NEW.landed_sha IS NOT NULL OR NEW.landed_receipt IS NOT NULL))
 OR (OLD.landed_sha IS NOT NULL AND NEW.landed_sha IS NOT OLD.landed_sha)
 OR (OLD.landed_receipt IS NOT NULL AND NEW.landed_receipt IS NOT OLD.landed_receipt)
BEGIN SELECT RAISE(ABORT,'Generation merge receipt is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER project_delivery_generation_merge_terminal AFTER UPDATE OF terminal_observation ON delivery_generation_merges
WHEN OLD.terminal_observation IS NULL AND NEW.terminal_observation IS NOT NULL
BEGIN
  UPDATE integration_runs SET state='blocked',version=version+1,
    record=json_set(record,'$.state','blocked','$.version',version+1,'$.delivery_generation_merge',json(NEW.terminal_observation)),
    updated_at=json_extract(NEW.terminal_observation,'$.at'),event=json_object(
      'operation_id',NEW.send_event,'kind',json_extract(NEW.terminal_observation,'$.state'),'source','github-merge-result')
  WHERE owner_id=NEW.owner_id AND namespace=NEW.namespace AND id=NEW.integration_id
    AND json_extract(record,'$.repository')=NEW.repository
    AND json_extract(record,'$.delivery_generation_advance.generation_id')=NEW.generation_id
    AND json_extract(record,'$.delivery_generation_advance.event_id')=json_extract(NEW.record,'$.source_event')
    AND head_sha=json_extract(NEW.record,'$.head_sha') AND pr_number=json_extract(NEW.record,'$.pr_number')
    AND state IN ('checking','blocked','merge_ready');
END;
--> statement-breakpoint
CREATE TRIGGER no_delivery_generation_merge_delete BEFORE DELETE ON delivery_generation_merges
BEGIN SELECT RAISE(ABORT,'Generation merge receipt is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER delivery_generation_apply_landed AFTER UPDATE OF record ON integration_runs
WHEN json_type(NEW.record,'$.delivery_generation_landed')='object'
 AND json_extract(NEW.record,'$.delivery_generation_landed.event_id') IS NOT json_extract(OLD.record,'$.delivery_generation_landed.event_id')
BEGIN
  UPDATE delivery_generation_merges AS m
  SET landed_sha=json_extract(NEW.record,'$.evidence.merged_sha'),landed_receipt=json_extract(NEW.record,'$.landed_ci')
  WHERE m.owner_id=OLD.owner_id AND m.namespace=OLD.namespace AND m.integration_id=OLD.id
    AND m.repository=json_extract(OLD.record,'$.repository')
    AND m.generation_id=json_extract(OLD.record,'$.delivery_generation_advance.generation_id')
    AND m.generation_id=json_extract(NEW.record,'$.delivery_generation_landed.generation_id')
    AND m.reservation_id=json_extract(NEW.record,'$.delivery_generation_landed.reservation_id')
    AND m.send_event=json_extract(NEW.record,'$.delivery_generation_landed.send_event') AND m.landed_sha IS NULL
    AND m.terminal_observation IS NULL
    AND NEW.state='merged' AND NEW.version=OLD.version+1 AND NEW.head_sha=OLD.head_sha AND NEW.pr_number=OLD.pr_number
    AND OLD.head_sha=json_extract(m.record,'$.head_sha')
    AND json_extract(NEW.record,'$.landed_ci.state')='passed'
    AND json_extract(NEW.record,'$.landed_ci.head')=json_extract(NEW.record,'$.evidence.merged_sha')
    AND json_extract(NEW.record,'$.landed_ci.tree')=json_extract(m.record,'$.tree_sha')
    AND json_extract(NEW.record,'$.delivery_generation_advance')=json_extract(OLD.record,'$.delivery_generation_advance')
    AND json_extract(NEW.record,'$.same_pull_advance')=json_extract(OLD.record,'$.same_pull_advance');
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Generation landing fence changed') END;
END;
--> statement-breakpoint
CREATE TRIGGER apply_generation_verifier_continuation AFTER UPDATE OF engine ON proposals
WHEN json_type(NEW.engine,'$.event.generation_continued')='object'
BEGIN
  INSERT INTO delivery_generation_events(owner_id,namespace,repository,integration_id,task_id,
    ordinal,generation_id,generation_number,event_id,kind,record)
  SELECT h.owner_id,h.namespace,h.repository,h.integration_id,h.task_id,h.ordinal+1,h.generation_id,h.generation_number,v.id,
    'verifier_continued',json_extract(NEW.engine,'$.event.generation_continued')
  FROM delivery_generation_events h JOIN integration_runs i ON i.owner_id=h.owner_id AND i.namespace=h.namespace AND i.id=h.integration_id
  JOIN verifier_reviews v ON v.owner_id=h.owner_id AND v.namespace=h.namespace AND v.repository=h.repository AND v.task_id=h.task_id
  JOIN verifier_policies k ON k.owner_id=v.owner_id AND k.namespace=v.namespace AND k.repository=v.repository AND k.task_id=v.task_id AND k.id=v.policy_id
  WHERE h.owner_id=NEW.owner_id AND h.namespace=NEW.namespace AND h.task_id=OLD.task_id
    AND h.repository=json_extract(OLD.record,'$.repository') AND h.generation_id=json_extract(OLD.engine,'$.delivery_generation_id')
    AND h.event_id=json_extract(NEW.engine,'$.event.generation_continued.prior_event_id')
    AND h.kind IN ('generation_opened','verifier_continued')
    AND i.head_sha=json_extract(h.record,'$.previous_head') AND i.pr_number=json_extract(h.record,'$.pr_number')
    AND COALESCE(json_extract(i.record,'$.stopped'),0)=0 AND i.state='blocked'
    AND json_extract(i.record,'$.policy.verifier_policy_id')=k.id
    AND k.id=json_extract(h.record,'$.policy_id')
    AND v.id=json_extract(NEW.engine,'$.event.generation_continued.rejected_review_id')
    AND v.id=json_extract(NEW.engine,'$.event.operation_id')
    AND v.report_digest=json_extract(NEW.engine,'$.event.generation_continued.rejected_report_digest')
    AND v.task_version=OLD.version AND v.state='repair-required' AND v.cancelled_at IS NULL AND v.diagnostic_request_id IS NULL
    AND v.attempt_id=json_extract(OLD.engine,'$.attempts[#-1].id') AND v.revision=json_extract(OLD.engine,'$.attempts[#-1].candidate_revision')
    AND json_extract(v.snapshot,'$.purpose')='full' AND json_extract(v.snapshot,'$.delivery_generation_id')=h.generation_id
    AND json_extract(v.snapshot,'$.published_binding.head_sha')=i.head_sha
    AND json_extract(v.snapshot,'$.published_binding.base_sha')=json_extract(h.record,'$.base_stop')
    AND json_extract(NEW.engine,'$.event.generation_continued.spent')=json_extract(h.record,'$.spent')+1
    AND json_extract(NEW.engine,'$.event.generation_continued.spent')<=json_extract(k.configuration,'$.max_repairs')
    AND json_extract(NEW.engine,'$.event.generation_continued.spent')<=3
    AND k.expires_at>json_extract(NEW.engine,'$.event.generation_continued.rechecked_at')
    AND NOT EXISTS(SELECT 1 FROM delivery_generation_events n WHERE n.owner_id=h.owner_id AND n.namespace=h.namespace
      AND n.repository=h.repository AND n.integration_id=h.integration_id AND n.ordinal>h.ordinal);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Delivery generation continuation fence changed') END;
END;

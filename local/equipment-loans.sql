-- One line per selected type. A starter has independent receipts.
-- Legacy in_stock remains the physical asset status until receipt.
CREATE TABLE surf_loans (
  parent TEXT NOT NULL REFERENCES tickets(id),
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  kind TEXT NOT NULL CHECK(kind IN ('pc','mobile','peripheral')),
  task TEXT NOT NULL UNIQUE REFERENCES ticket_tasks(ticket_id),
  method TEXT NOT NULL CHECK(method IN ('発送','手渡し')),
  asset_id TEXT REFERENCES assets(id),
  state TEXT NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','reserved','shipped','received','withdrawn')),
  version INTEGER NOT NULL DEFAULT 1,
  last_event TEXT NOT NULL REFERENCES operations(event_id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(parent,kind),
  CHECK ((state='waiting')=(asset_id IS NULL)),
  CHECK (state<>'shipped' OR method='発送')
);
CREATE UNIQUE INDEX surf_one_loan ON surf_loans(asset_id)
  WHERE asset_id IS NOT NULL AND state<>'withdrawn';

CREATE TABLE surf_loan_moves (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  parent TEXT NOT NULL,
  kind TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  version INTEGER NOT NULL,
  previous TEXT NOT NULL,
  state TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  FOREIGN KEY(parent,kind) REFERENCES surf_loans(parent,kind),
  UNIQUE(parent,kind,version)
);
CREATE INDEX surf_asset_moves ON surf_loan_moves(asset_id,occurred_at);
CREATE TRIGGER surf_record_loan AFTER UPDATE ON surf_loans
BEGIN
  INSERT INTO surf_loan_moves VALUES (NEW.last_event,NEW.parent,NEW.kind,coalesce(NEW.asset_id,OLD.asset_id),
    NEW.version,OLD.state,NEW.state,NEW.updated_at);
  INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    SELECT 'loan-ship:'||NEW.last_event,'ticket.status.changed','ticket',NEW.parent,o.actor_id,
      json_object('equipment',NEW.kind),'loan-ship:'||NEW.last_event,NEW.updated_at
    FROM operations o WHERE o.event_id=NEW.last_event AND NEW.state='shipped';
END;

-- Keep completion and merge checks on the original ticket paths.
CREATE VIEW surf_pending_loans AS
SELECT parent,task FROM surf_loans WHERE state NOT IN ('received','withdrawn')
UNION ALL
SELECT l.parent,k.ticket_id FROM surf_loans l JOIN ticket_tasks k ON k.parent_ticket_id=l.parent
WHERE k.task_key='prepare' AND l.state='waiting';

CREATE VIEW surf_free_equipment AS
SELECT a.id,a.asset_tag,a.group_id,a.version,a.location,p.kind,p.product
FROM assets a JOIN surf_equipment p ON p.asset_id=a.id
WHERE a.status='in_stock' AND a.assigned_user_id IS NULL AND a.category='device'
  AND NULLIF(trim(a.location),'') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM surf_loans l WHERE l.asset_id=a.id AND l.state<>'withdrawn');

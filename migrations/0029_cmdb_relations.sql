-- Stage 7: direct configuration-item relations.
-- The relation direction is meaningful: a source service depends_on, runs_on or
-- contains a target CI. Reads expose both directions, but only rows whose two
-- endpoints are visible to the current actor. The primary key makes repeated
-- link requests naturally idempotent; unlink removes exactly that directed edge.
CREATE TABLE asset_relations (
  source_id TEXT NOT NULL REFERENCES assets(id),
  target_id TEXT NOT NULL REFERENCES assets(id),
  type TEXT NOT NULL CHECK (type IN ('depends_on','runs_on','contains')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_id, target_id, type),
  CHECK (source_id <> target_id)
);
CREATE INDEX asset_relation_target ON asset_relations(target_id, source_id, type);
CREATE INDEX asset_relation_created ON asset_relations(created_at DESC);

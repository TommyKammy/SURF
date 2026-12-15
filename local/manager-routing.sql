-- No catalog_requests row (and thus no approver or delivery event) until
-- an authorized desk operator explicitly starts the pinned workflow.
CREATE TABLE surf_manager_queue (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  catalog_revision INTEGER NOT NULL,
  requester_id TEXT NOT NULL REFERENCES users(id),
  answers_json TEXT CHECK (answers_json IS NULL OR json_valid(answers_json)),
  state TEXT NOT NULL DEFAULT 'routing' CHECK (state IN ('routing','cancelled','routed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  submit_event TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  finish_event TEXT UNIQUE REFERENCES operations(event_id),
  approver_id TEXT REFERENCES users(id),
  CHECK ((state='routing')=(finish_event IS NULL)),
  CHECK ((state='routed')=(approver_id IS NOT NULL)),
  CHECK ((state='routed')=(answers_json IS NULL)),
  FOREIGN KEY(item_id,catalog_revision) REFERENCES catalog_revisions(item_id,revision)
);
CREATE INDEX surf_manager_waiting ON surf_manager_queue(state,updated_at,id);
CREATE INDEX surf_manager_mine ON surf_manager_queue(requester_id,updated_at DESC,id);

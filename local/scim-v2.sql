CREATE TABLE surf_scim_users (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  user_name TEXT NOT NULL,
  external_id TEXT,
  given_name TEXT,
  family_name TEXT,
  formatted_name TEXT,
  employee_number TEXT,
  manager_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX surf_scim_users_username ON surf_scim_users(lower(user_name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX surf_scim_users_external ON surf_scim_users(external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE surf_scim_groups (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  external_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX surf_scim_groups_name ON surf_scim_groups(lower(display_name));

CREATE TABLE surf_scim_group_members (
  group_id TEXT NOT NULL REFERENCES surf_scim_groups(id) ON DELETE CASCADE,
  scim_user_id TEXT NOT NULL REFERENCES surf_scim_users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, scim_user_id)
);

CREATE TABLE surf_scim_requests (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX surf_scim_requests_window ON surf_scim_requests(occurred_at);

CREATE TRIGGER surf_scim_group_member_active BEFORE INSERT ON surf_scim_group_members
WHEN NOT EXISTS (SELECT 1 FROM surf_scim_users WHERE id=NEW.scim_user_id AND deleted_at IS NULL)
BEGIN SELECT RAISE(ABORT,'SCIM_MEMBER_DELETED'); END;

CREATE TABLE surf_scim_gates (
  correlation_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  scim_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  active INTEGER NOT NULL
);
CREATE TRIGGER surf_scim_gate_check BEFORE INSERT ON access_events
WHEN NEW.action IN ('scim.user.update','scim.user.deactivate','scim.user.delete')
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM surf_scim_gates g
      LEFT JOIN surf_scim_users s ON s.id=g.scim_id
      WHERE g.correlation_id=NEW.correlation_id
        AND NEW.action='scim.user.delete'
        AND (s.id IS NULL OR s.deleted_at IS NOT NULL)
    ) THEN RAISE(ABORT,'SCIM_CONFLICT_DELETED')
    WHEN EXISTS (
      SELECT 1 FROM surf_scim_gates g JOIN users u ON u.id=g.user_id
      WHERE g.correlation_id=NEW.correlation_id
        AND (u.role='admin' OR u.id='surf-assist')
    ) THEN RAISE(ABORT,'SCIM_CONFLICT_ADMIN')
    WHEN EXISTS (
      SELECT 1 FROM surf_scim_gates g JOIN users u ON u.id=g.user_id
      WHERE g.correlation_id=NEW.correlation_id
        AND (u.version<>g.version OR u.active<>g.active)
    ) THEN RAISE(ABORT,'SCIM_CONFLICT_VERSION')
    WHEN EXISTS (
      SELECT 1 FROM surf_scim_gates g JOIN surf_scim_users s ON s.id=g.scim_id
      WHERE g.correlation_id=NEW.correlation_id AND s.deleted_at IS NOT NULL
    ) THEN RAISE(ABORT,'SCIM_CONFLICT_DELETED')
  END;
END;

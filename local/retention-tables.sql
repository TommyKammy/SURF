-- Company-local retention_ends triggers. Base-table triggers are in
-- migrations/0077_retention.sql; these company tables are created by local SQL.

CREATE TRIGGER IF NOT EXISTS retention_ends_surf_df_drafts_disable
AFTER UPDATE OF enabled ON surf_df_drafts
WHEN OLD.enabled = 1 AND NEW.enabled = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('surf_df_drafts',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_df_drafts_enable
AFTER UPDATE OF enabled ON surf_df_drafts
WHEN OLD.enabled = 0 AND NEW.enabled = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='surf_df_drafts' AND target_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_df_drafts_insert
AFTER INSERT ON surf_df_drafts
WHEN NEW.enabled = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('surf_df_drafts',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_df_drafts_delete
AFTER DELETE ON surf_df_drafts
BEGIN
  DELETE FROM retention_ends WHERE table_name='surf_df_drafts' AND target_id=OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_surf_df_publication_insert
AFTER INSERT ON surf_df_publications
WHEN NEW.revision > 1
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    SELECT 'surf_df_publications',NEW.id || ':' || (NEW.revision - 1),occurred_at
    FROM operations WHERE event_id = NEW.operation;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_surf_mock_accounts_deactivate
AFTER UPDATE OF active ON surf_mock_accounts
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('surf_mock_accounts',NEW.external_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_mock_accounts_reactivate
AFTER UPDATE OF active ON surf_mock_accounts
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='surf_mock_accounts' AND target_id=NEW.external_id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_mock_accounts_insert
AFTER INSERT ON surf_mock_accounts
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('surf_mock_accounts',NEW.external_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_mock_accounts_delete
AFTER DELETE ON surf_mock_accounts
BEGIN
  DELETE FROM retention_ends WHERE table_name='surf_mock_accounts' AND target_id=OLD.external_id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_surf_mock_apps_disable
AFTER UPDATE OF enabled ON surf_mock_apps
WHEN OLD.enabled = 1 AND NEW.enabled = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('surf_mock_apps',NEW.app_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_mock_apps_enable
AFTER UPDATE OF enabled ON surf_mock_apps
WHEN OLD.enabled = 0 AND NEW.enabled = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='surf_mock_apps' AND target_id=NEW.app_id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_mock_apps_insert
AFTER INSERT ON surf_mock_apps
WHEN NEW.enabled = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('surf_mock_apps',NEW.app_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_mock_apps_delete
AFTER DELETE ON surf_mock_apps
BEGIN
  DELETE FROM retention_ends WHERE table_name='surf_mock_apps' AND target_id=OLD.app_id;
END;

INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'surf_df_drafts',id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM surf_df_drafts WHERE enabled = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'surf_mock_accounts',external_id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM surf_mock_accounts WHERE active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'surf_mock_apps',app_id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM surf_mock_apps WHERE enabled = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'surf_df_publications',p.id || ':' || p.revision,
    (SELECT o.occurred_at FROM operations o
      WHERE o.event_id=(SELECT n.operation FROM surf_df_publications n
        WHERE n.id=p.id AND n.revision=(SELECT min(x.revision)
          FROM surf_df_publications x WHERE x.id=p.id AND x.revision>p.revision)))
  FROM surf_df_publications p
  WHERE EXISTS (SELECT 1 FROM surf_df_publications n WHERE n.id=p.id AND n.revision>p.revision);

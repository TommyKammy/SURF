-- A campaign counts the devices that existed at its start, even if a
-- subsequent return, reassignment or retirement requires a fresh check.
CREATE TABLE surf_counts (
  id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, opened TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES operations(event_id),
  closed TEXT, closed_by TEXT REFERENCES operations(event_id)
);
CREATE UNIQUE INDEX surf_one_count ON surf_counts((1)) WHERE closed IS NULL;
CREATE TABLE surf_count_items (
  campaign TEXT NOT NULL REFERENCES surf_counts(id),
  asset TEXT NOT NULL REFERENCES assets(id),
  baseline TEXT NOT NULL CHECK(json_valid(baseline)),
  expected TEXT NOT NULL CHECK(json_valid(expected)),
  status TEXT NOT NULL CHECK(status IN ('waiting','physical','reported','confirmed','verified')),
  note TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1,
  last_event TEXT NOT NULL REFERENCES operations(event_id),
  PRIMARY KEY(campaign,asset)
);
CREATE INDEX surf_count_status ON surf_count_items(campaign,status,asset);
CREATE TABLE surf_count_mail (
  campaign TEXT NOT NULL, asset TEXT NOT NULL, revision INTEGER NOT NULL,
  recipient TEXT NOT NULL REFERENCES users(id), address TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('request','reminder')),
  subject TEXT NOT NULL, body TEXT NOT NULL, sent TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES operations(event_id),
  FOREIGN KEY(campaign,asset) REFERENCES surf_count_items(campaign,asset),
  PRIMARY KEY(campaign,asset,revision,kind)
);
CREATE VIEW surf_count_live AS
SELECT a.id, a.asset_tag, a.version,a.assigned_user_id AS holder,a.location,a.group_id,
  p.department, a.status, a.category, p.kind, a.serial_number,
  CASE WHEN a.status='in_use' AND person.active=1 THEN 'waiting' ELSE 'physical' END AS initial,
  CASE WHEN a.status='retired' AND a.assigned_user_id IS NULL THEN NULL
    WHEN a.category<>'device' OR p.kind IS NULL THEN 'unregistered'
    WHEN person.active=0 THEN 'inactive'
    WHEN person.id IS NOT NULL AND p.department IS NOT trim(person.department) THEN 'department'
    WHEN (a.status='in_use')<>(a.assigned_user_id IS NOT NULL) THEN 'assignment'
    WHEN nullif(trim(a.location),'') IS NULL THEN 'location' END AS issue,
  json_object('tag',a.asset_tag,'version',a.version,'holder',a.assigned_user_id,'location',a.location,
    'department',p.department,'group',a.group_id,'status',a.status,'kind',p.kind,'product',p.product,'serial',a.serial_number,
    'active',person.active,'personDept',person.department) AS snapshot
FROM assets a LEFT JOIN surf_equipment p ON p.asset_id=a.id
LEFT JOIN users person ON person.id=a.assigned_user_id;
CREATE VIEW surf_count_review AS
SELECT i.*,c.closed,
  CASE WHEN c.closed IS NULL THEN v.asset_tag ELSE json_extract(i.expected,'$.tag') END AS asset_tag,
  CASE WHEN c.closed IS NULL THEN v.holder ELSE json_extract(i.expected,'$.holder') END AS holder,
  CASE WHEN c.closed IS NULL THEN v.location ELSE json_extract(i.expected,'$.location') END AS location,
  CASE WHEN c.closed IS NULL THEN v.issue END AS issue,
  CASE WHEN c.closed IS NULL THEN v.snapshot ELSE i.expected END AS snapshot,v.initial,
  CASE WHEN c.closed IS NULL AND i.expected<>v.snapshot THEN 'stale' ELSE i.status END AS state
FROM surf_count_items i JOIN surf_counts c ON c.id=i.campaign JOIN surf_count_live v ON v.id=i.asset;

-- A departmental or activation change is a suggestion, never a silent
-- reassignment. Manual transfers use the same review queue.
CREATE TABLE surf_moves (
  id INTEGER PRIMARY KEY, asset TEXT NOT NULL REFERENCES assets(id),
  before_values TEXT NOT NULL, proposed TEXT NOT NULL, created TEXT NOT NULL,
  source TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
  decision TEXT REFERENCES operations(event_id), resolved TEXT
);
CREATE UNIQUE INDEX surf_current_move ON surf_moves(asset) WHERE state='pending';
CREATE TRIGGER surf_move_on_directory AFTER UPDATE OF department,active ON users
WHEN NEW.department IS NOT OLD.department OR NEW.active<>OLD.active
BEGIN
  UPDATE surf_moves SET state='superseded',resolved=datetime('now')
    WHERE state='pending' AND asset IN (SELECT id FROM assets WHERE assigned_user_id=NEW.id);
  INSERT INTO surf_moves(asset,before_values,proposed,created,source)
    SELECT id,json_set(snapshot,'$.personDept',OLD.department,'$.active',OLD.active),
      json_object('holder',NEW.id,'department',NEW.department,'location',location,'group',group_id,
        'holderVersion',NEW.version,'active',NEW.active),datetime('now'),'directory'
    FROM surf_count_live WHERE holder=NEW.id AND category='device' AND status='in_use' AND kind IS NOT NULL;
END;

-- One latest comparison per observation key, with one run per Tokyo day.
CREATE TABLE surf_intune_runs (
  day TEXT PRIMARY KEY NOT NULL, event_id TEXT NOT NULL REFERENCES operations(event_id),
  collected TEXT NOT NULL
);
CREATE TABLE surf_intune_results (
  observation TEXT PRIMARY KEY NOT NULL, asset TEXT REFERENCES assets(id), tag TEXT NOT NULL,
  serial TEXT, device TEXT, holder TEXT, os TEXT, state TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES operations(event_id)
);
CREATE INDEX surf_serial_check ON assets(serial_number) WHERE serial_number IS NOT NULL;
CREATE VIEW surf_intune_compare AS
SELECT 'device:'||m.device_id AS observation,a.id AS asset,m.asset_tag AS tag,m.serial,m.device_id AS device,
  m.user_id AS holder,m.os,
  CASE WHEN a.id IS NULL THEN 'unknown'
    WHEN a.category<>'device' OR a.status='retired' THEN 'status'
    WHEN a.serial_number IS NOT m.serial OR EXISTS (
      SELECT 1 FROM assets b WHERE b.serial_number=m.serial AND b.id<>a.id) THEN 'serial'
    WHEN m.managed<>1 THEN 'unmanaged'
    WHEN a.assigned_user_id IS NOT m.user_id OR a.status<>'in_use' OR person.active<>1 THEN 'holder'
    WHEN a.os IS NOT NULL AND a.os<>m.os THEN 'os'
    ELSE 'matched' END AS state
FROM surf_mock_devices m LEFT JOIN assets a ON a.asset_tag=m.asset_tag
JOIN users person ON person.id=m.user_id
UNION ALL
SELECT 'missing:'||a.id,a.id,a.asset_tag,a.serial_number,NULL,NULL,NULL,'missing'
FROM assets a LEFT JOIN surf_equipment p ON p.asset_id=a.id
WHERE a.category='device' AND a.status='in_use' AND a.serial_number IS NOT NULL
  AND (p.kind IN ('pc','mobile') OR p.kind IS NULL)
  AND NOT EXISTS (SELECT 1 FROM surf_mock_devices m WHERE m.asset_tag=a.asset_tag);


-- Keep each imported observation. Apply by the (campaign,asset) primary
-- key, rather than scanning all JSON input rows once for each asset.
CREATE TABLE surf_inspections (
  event_id TEXT NOT NULL REFERENCES operations(event_id),campaign TEXT NOT NULL,asset TEXT NOT NULL,
  revision INTEGER NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('verified','reported')), memo TEXT NOT NULL,
  PRIMARY KEY(event_id,asset), FOREIGN KEY(campaign,asset) REFERENCES surf_count_items(campaign,asset)
);
CREATE TRIGGER surf_apply_inspection AFTER INSERT ON surf_inspections
BEGIN
  UPDATE surf_count_items SET status=NEW.outcome,note=NEW.memo,revision=revision+1,last_event=NEW.event_id
    WHERE campaign=NEW.campaign AND asset=NEW.asset AND revision=NEW.revision;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Inspection version changed') END;
END;

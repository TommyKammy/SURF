-- Company ledger extends the existing asset. Its tag, version, assignment,
-- location and group remain authoritative across editor, import and sync.
CREATE TABLE surf_equipment (
  asset_id TEXT PRIMARY KEY NOT NULL REFERENCES assets(id),
  kind TEXT NOT NULL CHECK(kind IN ('pc','mobile','peripheral')),
  product TEXT NOT NULL CHECK(length(trim(product))>0),
  department TEXT NOT NULL CHECK(length(trim(department))>0)
);

-- Compare against the live directory. Never guess a kind for a legacy device
-- or overwrite the recorded department on reassignment or directory sync.
CREATE VIEW surf_asset_ledger AS
SELECT a.id AS asset_id, p.kind AS equipment_kind, p.product,
  p.department AS asset_department, person.department AS user_department,
  CASE
    WHEN a.category<>'device' THEN 'category'
    WHEN p.asset_id IS NULL THEN 'unregistered'
    WHEN person.active=0 THEN 'inactive'
    WHEN person.id IS NOT NULL AND p.department IS NOT trim(person.department) THEN 'department'
    WHEN a.status='in_use' AND a.assigned_user_id IS NULL THEN 'unassigned'
    WHEN a.status IN ('in_stock','retired') AND a.assigned_user_id IS NOT NULL THEN 'assigned'
    WHEN NULLIF(trim(a.location),'') IS NULL THEN 'location'
  END AS ledger_issue
FROM assets a LEFT JOIN surf_equipment p ON p.asset_id=a.id
LEFT JOIN users person ON person.id=a.assigned_user_id
WHERE a.category='device' OR p.asset_id IS NOT NULL;

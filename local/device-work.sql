-- Only the isolated demo seeds these tables. Device and app identities are
-- controlled by the provider fixture, never by the form or the operator.
CREATE TABLE surf_mock_devices (
  device_id TEXT PRIMARY KEY NOT NULL,
  asset_tag TEXT COLLATE NOCASE NOT NULL UNIQUE,
  serial TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  os TEXT NOT NULL,
  managed INTEGER NOT NULL CHECK(managed IN (0,1))
);
CREATE TABLE surf_mock_apps (
  app_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
CREATE TABLE surf_mock_deployments (
  device_id TEXT NOT NULL REFERENCES surf_mock_devices(device_id),
  app_id TEXT NOT NULL REFERENCES surf_mock_apps(app_id),
  provider TEXT NOT NULL CHECK(provider IN ('pending','failed','installed')),
  installed INTEGER NOT NULL CHECK(installed IN (0,1)),
  attempt INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY(device_id,app_id)
);
CREATE TABLE surf_device_jobs (
  parent TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  request_id TEXT NOT NULL UNIQUE REFERENCES catalog_requests(id),
  deploy_task TEXT NOT NULL UNIQUE REFERENCES ticket_tasks(ticket_id),
  check_task TEXT NOT NULL UNIQUE REFERENCES ticket_tasks(ticket_id),
  asset_tag TEXT NOT NULL COLLATE NOCASE,
  app TEXT NOT NULL,
  binding TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','ready','waiting','failed','unknown','mismatch','verified','blocked')),
  version INTEGER NOT NULL DEFAULT 1,
  last_event TEXT REFERENCES operations(event_id)
);
CREATE TABLE surf_device_attempts (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  parent TEXT NOT NULL REFERENCES surf_device_jobs(parent),
  version INTEGER NOT NULL,
  provider TEXT NOT NULL,
  installed INTEGER NOT NULL,
  result TEXT NOT NULL,
  UNIQUE(parent,version)
);

CREATE VIEW surf_device_state AS
SELECT j.*,d.os,d.device_id,d.serial,app.app_id,
  CASE WHEN r.state='approved' AND r.ticket_id=j.parent AND r.item_id='trial-custom-app'
      AND p.active=1 AND d.user_id=p.id AND d.managed=1 AND app.enabled=1
      AND a.status='in_use' AND a.category='device' AND a.assigned_user_id=p.id
      AND a.serial_number=d.serial AND a.group_id='helpdesk'
    THEN json_array(d.device_id,d.serial,app.app_id,p.id,a.id,a.version) END AS observed,
  COALESCE(dep.provider,'none') AS provider,COALESCE(dep.installed,0) AS installed,
  COALESCE(dep.attempt,0) AS attempt,COALESCE(dep.revision,0) AS revision
FROM surf_device_jobs j JOIN catalog_requests r ON r.id=j.request_id
JOIN users p ON p.id=r.requester_id
LEFT JOIN surf_mock_devices d ON d.asset_tag=j.asset_tag
LEFT JOIN assets a ON a.asset_tag=j.asset_tag
LEFT JOIN surf_mock_apps app ON app.name=j.app
LEFT JOIN surf_mock_deployments dep ON dep.device_id=d.device_id AND dep.app_id=app.app_id;

-- A positive service response alone cannot release the tasks. Recheck the
-- inventory and device observation on every route to completion.
CREATE VIEW surf_pending_devices AS
SELECT parent,deploy_task,check_task FROM surf_device_state
WHERE status<>'verified' OR observed IS NULL OR binding IS NOT observed
   OR provider<>'installed' OR installed<>1;

CREATE TRIGGER surf_device_completion BEFORE UPDATE OF status,group_id,merged_into_id ON tickets
WHEN (NEW.status IN ('resolved','closed') OR NEW.group_id<>OLD.group_id OR NEW.merged_into_id IS NOT NULL)
 AND EXISTS(SELECT 1 FROM surf_pending_devices j WHERE OLD.id IN (j.parent,j.deploy_task,j.check_task))
BEGIN
  SELECT RAISE(ABORT,'Device verification required');
END;

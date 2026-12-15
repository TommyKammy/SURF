-- Synthetic, company-specific pilot data only.
INSERT INTO assets(id,asset_tag,name,category,status,group_id,assigned_user_id,serial_number,created_at,updated_at)
VALUES('daea0000-0000-4000-8000-000000000001','PC-DEMO-01','検証用PC','device','in_use','helpdesk',
  'requester','SYNTH-001',strftime('%FT%H:%M:%fZ','now'),strftime('%FT%H:%M:%fZ','now'));
INSERT INTO surf_mock_devices VALUES('managed-001','PC-DEMO-01','SYNTH-001','requester','Windows 11',1);
INSERT INTO surf_mock_apps VALUES('app-001','Demo Editor',1);

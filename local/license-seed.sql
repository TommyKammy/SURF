-- Local demo SaaS licenses and seats (migrations/0038_saas_licenses.sql).
-- Applied only when the ledger tables exist; seats go to the demo personas.
INSERT OR IGNORE INTO saas_licenses
  (id,name,vendor,group_id,seats,cost_per_seat,billing,renews_on,notes,created_by,created_at,updated_at) VALUES
('d0000000-0000-4000-8000-000000000001','Microsoft 365 Business Standard','Microsoft','platform',10,1874,'monthly',
  strftime('%Y-%m-%d','now','+110 days'),'全社員のメール・Office。',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('d0000000-0000-4000-8000-000000000002','Slack プロ','Slack','platform',8,1050,'monthly',
  strftime('%Y-%m-%d','now','+40 days'),'',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('d0000000-0000-4000-8000-000000000003','Adobe Acrobat Pro','Adobe','helpdesk',3,23760,'annual',
  strftime('%Y-%m-%d','now','+16 days'),'年払い。更新の30日前までに席数を見直す。',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('d0000000-0000-4000-8000-000000000004','Zoom プロ','Zoom','helpdesk',2,2125,'monthly',
  strftime('%Y-%m-%d','now','+170 days'),'',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- (license, user) pairs; json_each keeps this under D1's compound SELECT limit.
INSERT OR IGNORE INTO saas_license_assignments (id,license_id,user_id,assigned_by,assigned_at)
SELECT printf('e0000000-0000-4000-8000-%012d', seat.key + 1),
  l.id,u.id,NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')
FROM json_each('[
  ["d0000000-0000-4000-8000-000000000001","requester"],
  ["d0000000-0000-4000-8000-000000000001","agent"],
  ["d0000000-0000-4000-8000-000000000001","platform-agent"],
  ["d0000000-0000-4000-8000-000000000001","admin"],
  ["d0000000-0000-4000-8000-000000000001","manager"],
  ["d0000000-0000-4000-8000-000000000001","service-owner"],
  ["d0000000-0000-4000-8000-000000000002","requester"],
  ["d0000000-0000-4000-8000-000000000002","agent"],
  ["d0000000-0000-4000-8000-000000000002","platform-agent"],
  ["d0000000-0000-4000-8000-000000000002","admin"],
  ["d0000000-0000-4000-8000-000000000003","requester"],
  ["d0000000-0000-4000-8000-000000000003","admin"],
  ["d0000000-0000-4000-8000-000000000004","manager"]
]') AS seat
JOIN saas_licenses l ON l.id = json_extract(seat.value,'$[0]')
JOIN users u ON u.id = json_extract(seat.value,'$[1]');

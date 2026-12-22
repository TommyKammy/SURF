-- Synthetic groups for an explicitly enabled company demo only.
INSERT OR IGNORE INTO support_groups (id,name) VALUES
  ('security','セキュリティ'),('app-lg','業務アプリ L&G'),('app-cs','業務アプリ CS');
INSERT INTO users (id,issuer,subject,name,role,department) VALUES
  ('security-agent','urn:surf:local','security-agent','セキュリティ担当','agent','IT'),
  ('lg-agent','urn:surf:local','lg-agent','L&G 担当','agent','IT'),
  ('cs-agent','urn:surf:local','cs-agent','CS 担当','agent','IT');
INSERT INTO memberships (user_id,group_id) VALUES
  ('security-agent','security'),('lg-agent','app-lg'),('cs-agent','app-cs');

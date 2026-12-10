INSERT INTO users (id,issuer,subject,name,role,department) VALUES
('manager','urn:surf:local','manager','井上 彩','agent','総務'),
('service-owner','urn:surf:local','service-owner','森 健太','agent','IT');
INSERT INTO catalog_managers (user_id,approver_id) VALUES
('requester','manager'),('agent','manager'),('platform-agent','manager'),('admin','manager');
INSERT INTO catalog_owners (item_id,approver_id) VALUES
('pc-loan','service-owner'),('saas-account','service-owner'),('access-grant','service-owner');

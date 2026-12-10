INSERT INTO users (id,issuer,subject,name,role,department) VALUES
('requester','urn:surf:local','requester','佐藤 美咲','requester','総務'),
('agent','urn:surf:local','agent','青木 直樹','agent','IT'),
('platform-agent','urn:surf:local','platform-agent','杉山 遥','agent','IT'),
('admin','urn:surf:local','admin','高橋 蓮','admin','IT');
INSERT INTO memberships (user_id,group_id) VALUES ('agent','helpdesk'),('platform-agent','platform');
INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at,resolved_at) VALUES
('c0000000-0000-4000-8000-000000000001','requester','社内 VPN に接続できない','今朝から VPN 接続時に認証エラーが表示されます。','network',2,3,'open','helpdesk','agent','VPN, 在宅勤務',strftime('%FT%H:%M:%fZ','now','-2 hours'),strftime('%FT%H:%M:%fZ','now','-30 minutes'),NULL),
('c0000000-0000-4000-8000-000000000002','requester','新入社員のアカウント発行','来週入社予定のメンバーの Google Workspace アカウント発行をお願いします。','account',1,2,'pending','helpdesk','agent','入社準備',strftime('%FT%H:%M:%fZ','now','-1 day'),strftime('%FT%H:%M:%fZ','now','-3 hours'),NULL),
('c0000000-0000-4000-8000-000000000003','admin','会議室のディスプレイが映らない','3F 会議室の HDMI を差し直しても画面が表示されません。','device',2,2,'open','helpdesk',NULL,'会議室',strftime('%FT%H:%M:%fZ','now','-1 day'),strftime('%FT%H:%M:%fZ','now','-5 hours'),NULL),
('c0000000-0000-4000-8000-000000000004','requester','プリンターの設定を確認したい','新しい端末にフロアの複合機を登録したいです。','device',1,1,'resolved','helpdesk','agent','',strftime('%FT%H:%M:%fZ','now','-2 days'),strftime('%FT%H:%M:%fZ','now','-1 day'),strftime('%FT%H:%M:%fZ','now','-1 day')),
('c0000000-0000-4000-8000-000000000005','admin','ソフトウェアの更新について','指定バージョンへの更新方法を確認したいです。','software',1,2,'closed','helpdesk','agent','',strftime('%FT%H:%M:%fZ','now','-3 days'),strftime('%FT%H:%M:%fZ','now','-2 days'),strftime('%FT%H:%M:%fZ','now','-2 days')),
('c0000000-0000-4000-8000-000000000006','admin','社内 DNS の設定を確認','社内専用サブドメインの名前解決を確認してください。','network',3,3,'open','platform','platform-agent','基盤',strftime('%FT%H:%M:%fZ','now','-1 hour'),strftime('%FT%H:%M:%fZ','now','-15 minutes'),NULL);
INSERT INTO replies (id,ticket_id,author_id,visibility,body,created_at) VALUES
('r001','c0000000-0000-4000-8000-000000000001','agent','public','ご連絡ありがとうございます。エラーの発生時刻をお知らせください。',strftime('%FT%H:%M:%fZ','now','-30 minutes')),
('r002','c0000000-0000-4000-8000-000000000001','agent','private','管理コンソールの認証ログを確認中。',strftime('%FT%H:%M:%fZ','now','-20 minutes'));
INSERT INTO articles (id,current_version,published_version) VALUES
('b0000000-0000-4000-8000-000000000001',1,1),
('b0000000-0000-4000-8000-000000000002',1,1),
('b0000000-0000-4000-8000-000000000003',1,1),
('b0000000-0000-4000-8000-000000000004',1,1);
INSERT INTO article_versions (article_id,version,title,category,body,visibility,department,author_id,created_at) VALUES
('b0000000-0000-4000-8000-000000000001',1,'VPN に接続できないとき','IT/ネットワーク','## 最初に確認すること
- インターネットに接続できるか確認します。
- VPN クライアントを再起動します。
- 多要素認証の通知を承認します。

エラーが続く場合は、発生時刻とエラー表示を添えて起票してください。','company',NULL,'admin',strftime('%FT%H:%M:%fZ','now','-1 day')),
('b0000000-0000-4000-8000-000000000002',1,'パスワードを忘れたとき','IT/アカウント','## パスワードのリセット
ログイン画面で「パスワードを忘れた場合」を選び、画面の案内に従います。

多要素認証を利用できない場合はヘルプデスクにご連絡ください。','company',NULL,'admin',strftime('%FT%H:%M:%fZ','now','-2 days')),
('b0000000-0000-4000-8000-000000000003',1,'入社前の社内アカウント準備','総務/入社手続き','## 総務向けチェックリスト
- 入社日と部署を確認します。
- 必要な権限を申請します。','department','総務','admin',strftime('%FT%H:%M:%fZ','now','-3 days')),
('b0000000-0000-4000-8000-000000000004',1,'チケットの初動トリアージ','IT/サポート運用','## 初動対応
影響範囲と緊急度を確認し、該当する担当グループを割り当てます。','staff',NULL,'admin',strftime('%FT%H:%M:%fZ','now','-4 days'));
UPDATE tickets SET kind = 'request' WHERE id = 'c0000000-0000-4000-8000-000000000002';

-- A periodic review is advice, never a replacement approval or an extension.
CREATE TABLE policy_review_events (
  version_id TEXT NOT NULL REFERENCES policy_versions(id),
  seq INTEGER NOT NULL CHECK(seq>0),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  assignee TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK(action IN ('request','retain','revise','retire')),
  note TEXT NOT NULL CHECK(length(trim(note))>0),
  PRIMARY KEY(version_id,seq)
) WITHOUT ROWID;
CREATE TRIGGER policy_review_fixed BEFORE UPDATE ON policy_review_events
BEGIN SELECT RAISE(ABORT,'Immutable policy review'); END;
CREATE TRIGGER policy_review_keep BEFORE DELETE ON policy_review_events
BEGIN SELECT RAISE(ABORT,'Permanent policy review'); END;
CREATE TABLE policy_review_reads (
  user_id TEXT NOT NULL REFERENCES users(id),
  version_id TEXT NOT NULL REFERENCES policy_versions(id),
  seq INTEGER NOT NULL,
  event_key TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY(user_id,version_id,seq,event_key)
) WITHOUT ROWID;

-- Resolve succession before filtering expiry. An expired edition must not
-- bring an older one back into force. Pending and scheduled versions coexist.
CREATE VIEW policy_effective_heads AS
  SELECT v.id,v.code,v.revision,v.effective,v.expires,v.audience,v.classification,v.allow_ai
  FROM policy_versions v JOIN policy_decisions d ON d.version_id=v.id AND d.outcome='approved'
  WHERE v.effective<=date('now','+9 hours')
    AND NOT EXISTS (SELECT 1 FROM policy_withdrawals w WHERE w.code=v.code)
    AND NOT EXISTS (SELECT 1 FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id
      WHERE n.code=v.code AND n.revision>v.revision AND nd.outcome='approved'
        AND n.effective<=date('now','+9 hours'));

CREATE VIEW policy_calendar AS
  SELECT h.id,coalesce(e.seq,0) AS seq,e.event_id,e.assignee,e.action,e.note,o.occurred_at,
    min(coalesce(h.expires,'9999-12-31'),coalesce(date(coalesce((
      SELECT date(p.occurred_at,'+9 hours') FROM policy_review_events r
      JOIN operations p ON p.event_id=r.event_id WHERE r.version_id=h.id AND r.action='retain'
      ORDER BY r.seq DESC LIMIT 1),h.effective),'+365 days'),'9999-12-31')) AS due,
    (SELECT n.id FROM policy_versions n WHERE n.code=h.code ORDER BY n.revision DESC LIMIT 1) AS latest,
    (SELECT min(n.effective) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id
      WHERE n.code=h.code AND n.revision>h.revision AND nd.outcome='approved'
        AND n.effective>date('now','+9 hours')) AS successor
  FROM policy_effective_heads h LEFT JOIN policy_review_events e ON e.version_id=h.id
    AND e.seq=(SELECT max(last.seq) FROM policy_review_events last WHERE last.version_id=h.id)
  LEFT JOIN operations o ON o.event_id=e.event_id;

CREATE VIEW policy_expired_sources AS
  SELECT id,code FROM policy_effective_heads WHERE expires<date('now','+9 hours')
    AND audience='company' AND classification='internal' AND allow_ai=1;
ALTER TABLE policy_reply_stops ADD COLUMN cause TEXT NOT NULL DEFAULT 'revision' CHECK(cause IN ('revision','expiry'));
-- Bind the expiry set as well, including expiry of a first edition with no pair.
DROP VIEW policy_reply_snapshot;
CREATE VIEW policy_reply_snapshot AS
  SELECT coalesce(group_concat(id||sha||previous||old_sha,','),'') ||
    coalesce((SELECT '|'||group_concat(id,',') FROM (SELECT id FROM policy_expired_sources ORDER BY id)),'') AS stamp
    FROM (SELECT * FROM policy_impact_pairs ORDER BY id);

-- An article approval is version-specific. A later review can enable a
-- different version, never remove the stop or revive a pending reply.
CREATE TABLE policy_reply_stops (
  article_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  policy_id TEXT NOT NULL REFERENCES policy_versions(id),
  reason TEXT NOT NULL CHECK(reason IN ('limit','permission','exception','removed','wording')),
  stopped_at TEXT NOT NULL,
  PRIMARY KEY(article_id,version),
  FOREIGN KEY(article_id,version) REFERENCES article_versions(article_id,version)
) WITHOUT ROWID;
CREATE TRIGGER policy_reply_stop_fixed BEFORE UPDATE ON policy_reply_stops
BEGIN SELECT RAISE(ABORT,'Immutable policy stop'); END;
CREATE TRIGGER policy_reply_stop_keep BEFORE DELETE ON policy_reply_stops
BEGIN SELECT RAISE(ABORT,'Permanent policy stop'); END;

-- Recheck the active revision pairs inside the claim / posting transaction.
CREATE VIEW policy_reply_snapshot AS
  SELECT coalesce(group_concat(id||sha||previous||old_sha,','),'') AS stamp
    FROM (SELECT * FROM policy_impact_pairs ORDER BY id);

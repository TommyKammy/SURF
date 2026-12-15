-- Capture the publication generation BEFORE ranking. A later commit must
-- see the same generation, including a publish followed by an unpublish.
CREATE TABLE assist_publication_clock (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL
);
INSERT INTO assist_publication_clock VALUES(1,0);
CREATE TRIGGER assist_publication_new AFTER INSERT ON articles WHEN NEW.published_version IS NOT NULL
BEGIN UPDATE assist_publication_clock SET revision=revision+1; END;
CREATE TRIGGER assist_publication_change AFTER UPDATE OF published_version ON articles
WHEN NEW.published_version IS NOT OLD.published_version
BEGIN UPDATE assist_publication_clock SET revision=revision+1; END;
CREATE TRIGGER assist_publication_remove AFTER DELETE ON articles WHEN OLD.published_version IS NOT NULL
BEGIN UPDATE assist_publication_clock SET revision=revision+1; END;
CREATE TRIGGER assist_publication_policy AFTER INSERT ON policy_decisions WHEN NEW.outcome='approved'
BEGIN UPDATE assist_publication_clock SET revision=revision+1; END;
CREATE TRIGGER assist_publication_withdraw AFTER INSERT ON policy_withdrawals
BEGIN UPDATE assist_publication_clock SET revision=revision+1; END;

CREATE TRIGGER assist_publication_stop AFTER INSERT ON policy_reply_stops
BEGIN UPDATE assist_publication_clock SET revision=revision+1; END;

-- Policy dates are interpreted in Japan. Midnight may activate an edition
-- without any database write. This short-lived stamp only guards in-flight work.
CREATE VIEW assist_publication AS
  SELECT revision||'/'||date('now','+9 hours') AS stamp FROM assist_publication_clock WHERE id=1;

-- Historical staff suggestions with article evidence require fresh review.
ALTER TABLE ticket_assist_runs ADD COLUMN article_policy_stamp TEXT;
ALTER TABLE ticket_assist_runs ADD COLUMN source_blocked INTEGER NOT NULL DEFAULT 0 CHECK(source_blocked IN (0,1));

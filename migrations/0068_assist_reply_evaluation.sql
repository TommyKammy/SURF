-- One human judgement per original reply and replacement publication.
-- The reproducible references and a digest are enough; never copy ticket
-- text, article bodies or quoted policy text to the audit table.
CREATE TABLE assist_reply_evaluations (
  reply_id TEXT NOT NULL REFERENCES replies(id),
  source TEXT NOT NULL CHECK(source IN ('article','policy')),
  source_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  ordinal INTEGER NOT NULL CHECK((source='article' AND ordinal=0) OR (source='policy' AND ordinal>0)),
  verdict TEXT NOT NULL CHECK(verdict IN ('better','same','worse')),
  preview TEXT NOT NULL CHECK(length(preview)=64),
  event_id TEXT UNIQUE NOT NULL REFERENCES operations(event_id),
  PRIMARY KEY(reply_id,source,source_id,revision,ordinal)
);
CREATE TRIGGER assist_evaluation_fixed BEFORE UPDATE ON assist_reply_evaluations
BEGIN SELECT RAISE(ABORT,'Append-only evaluation'); END;
CREATE TRIGGER assist_evaluation_keep BEFORE DELETE ON assist_reply_evaluations
BEGIN SELECT RAISE(ABORT,'Append-only evaluation'); END;

CREATE INDEX assist_article_effect ON assist_reply_jobs(article_id,article_version,finished_at DESC)
  WHERE state='answered';
CREATE INDEX assist_policy_effect ON policy_auto_jobs(grant_seq,finished_at DESC)
  WHERE state='answered';

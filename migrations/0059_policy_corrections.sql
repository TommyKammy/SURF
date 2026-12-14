-- A decision is for a delivered automated reply, never a draft or a requester.
CREATE TABLE policy_corrections (
  original_id TEXT PRIMARY KEY NOT NULL REFERENCES assist_reply_jobs(reply_id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  decision TEXT NOT NULL CHECK(decision IN ('send','skip')),
  correction_id TEXT UNIQUE REFERENCES replies(id),
  reason TEXT,
  sources TEXT NOT NULL CHECK(json_valid(sources) AND json_array_length(sources)>0),
  CHECK((decision='send' AND correction_id IS NOT NULL AND correction_id=event_id AND reason IS NULL)
    OR (decision='skip' AND correction_id IS NULL AND reason IS NOT NULL AND length(trim(reason))>0))
);
CREATE TRIGGER policy_correction_fixed BEFORE UPDATE ON policy_corrections
BEGIN SELECT RAISE(ABORT,'Immutable correction'); END;
CREATE TRIGGER policy_correction_keep BEFORE DELETE ON policy_corrections
BEGIN SELECT RAISE(ABORT,'Permanent correction'); END;
CREATE INDEX assist_reply_edition ON assist_reply_jobs(article_id,article_version) WHERE state='answered';

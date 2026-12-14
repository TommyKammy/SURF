-- Questions are separate from public replies. They never fulfil the human SLA.
ALTER TABLE assist_reply_jobs ADD COLUMN dialogue INTEGER NOT NULL DEFAULT 0 CHECK(dialogue IN (0,1));
CREATE TABLE assist_dialogs (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  run_id TEXT UNIQUE NOT NULL REFERENCES ticket_assist_runs(id),
  question TEXT NOT NULL CHECK(question IN ('service','symptom')),
  step INTEGER NOT NULL DEFAULT 1 CHECK(step IN (1,2)),
  state TEXT NOT NULL DEFAULT 'asking' CHECK(state IN ('asking','checking','human','answered')),
  started_at TEXT NOT NULL,
  reason TEXT CHECK(reason IN ('requested','tried','uncertain','restricted','unconfirmed'))
);
CREATE TABLE assist_dialog_turns (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  ticket_id TEXT NOT NULL REFERENCES assist_dialogs(ticket_id),
  step INTEGER NOT NULL CHECK(step IN (1,2)),
  question TEXT NOT NULL CHECK(question IN ('service','symptom')),
  answer TEXT NOT NULL,
  tried TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(ticket_id,step)
);
CREATE TRIGGER assist_dialog_answer AFTER UPDATE OF state ON assist_reply_jobs
WHEN NEW.dialogue=1 AND NEW.state='answered'
BEGIN
  UPDATE assist_dialogs SET state='answered',reason=NULL WHERE run_id=NEW.run_id AND state='checking';
END;
CREATE TRIGGER assist_dialog_consent_fixed BEFORE UPDATE OF dialogue ON assist_reply_jobs
BEGIN SELECT RAISE(ABORT,'Immutable intake consent'); END;
CREATE TRIGGER assist_dialog_turn_fixed BEFORE UPDATE ON assist_dialog_turns
BEGIN SELECT RAISE(ABORT,'Immutable dialogue'); END;
CREATE TRIGGER assist_dialog_turn_keep BEFORE DELETE ON assist_dialog_turns
BEGIN SELECT RAISE(ABORT,'Immutable dialogue'); END;

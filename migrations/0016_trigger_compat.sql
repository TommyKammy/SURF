-- Trigger compatibility for databases that were started with an earlier
-- distribution of this project. The migration ledger skips files that were
-- already applied, so edits to 0004, 0006 and 0009 cannot repair those
-- databases. Recreate only the behavioral triggers here, in one ledgered
-- migration, so existing and fresh databases converge on the same schema.
--
-- This file intentionally changes no rows. Existing users, memberships,
-- operations/audit records, tickets, approvals, SLA alerts and delivery
-- events are preserved. The SLA trigger only observes alerts inserted after
-- this migration; old alerts are not replayed into the delivery outbox.
DROP TRIGGER IF EXISTS membership_user_version_insert;
DROP TRIGGER IF EXISTS membership_user_version_delete;
DROP TRIGGER IF EXISTS membership_user_version_update;
CREATE TRIGGER membership_user_version_insert AFTER INSERT ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id = NEW.user_id; END;
CREATE TRIGGER membership_user_version_delete AFTER DELETE ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id = OLD.user_id; END;
CREATE TRIGGER membership_user_version_update AFTER UPDATE ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id IN (OLD.user_id,NEW.user_id); END;

DROP TRIGGER IF EXISTS delivery_sla_alert;
CREATE TRIGGER delivery_sla_alert AFTER INSERT ON ticket_sla_alerts
BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('sla-alert:' || NEW.id,'ticket.sla.alert','ticket',NEW.ticket_id,NULL,json_object('ticketId',NEW.ticket_id,'alertId',NEW.id,'target',NEW.target,'kind',NEW.kind,'dueAt',NEW.due_at,'remainingMinutes',NEW.remaining_minutes,'overdueMinutes',NEW.overdue_minutes,'groupId',NEW.group_id),'ticket.sla.alert:' || NEW.id,NEW.created_at); END;

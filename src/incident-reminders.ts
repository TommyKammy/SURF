import { oncallAt } from './absences.js';
import { committed, statement, type Context } from './store.js';

export const reminderPrefix = 'incident-reminder:';

// JST 09:00 is UTC midnight. Only catch up for the current local day and
// never queue a reminder on the same local date as the latest reply.
export function reminderWindow(iso: string) {
  const instant = new Date(iso);
  if (instant.getUTCHours() >= 15) return null;
  const day = instant.toISOString().slice(0,10);
  const cutoff = new Date(Date.parse(day+'T00:00:00Z') - 9*3600000).toISOString();
  return {day,cutoff,prefix:reminderPrefix+day+':'};
}

const due = `FROM surf_pending_replies p WHERE p.received_at < ? AND p.since < ?
  AND NOT EXISTS (SELECT 1 FROM delivery_events e WHERE e.id=? || p.ticket_id)`;

export async function dueReminders(ctx:Context, now:string) {
  if (!ctx.company?.intake) return null;
  const window = reminderWindow(now);
  if (!window) return null;
  const {cutoff,prefix} = window;
  return await statement(ctx,`SELECT 1 ${due} LIMIT 1`,cutoff,cutoff,prefix).first() ? window : null;
}

// The scan and its audit entry commit together. Re-evaluate the latest public
// reply in the write, using the existing public-reply preference and outbox.
// This is a reminder of a reply, never an additional conversation entry.
export function enqueueReminders(ctx:Context, window:NonNullable<ReturnType<typeof reminderWindow>>,
  event:string, now:string, limit:number) {
  const {prefix,cutoff,day} = window;
  return statement(ctx,`INSERT INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    SELECT ? || p.ticket_id,'ticket.reply.public','ticket',p.ticket_id,NULL,
      json_object('reminderDay',?,'replyId',p.reply_id,'since',p.since,'operation',?),
      ? || p.ticket_id,?
    ${due} AND ${committed} ORDER BY p.received_at,p.ticket_id LIMIT ?
    ON CONFLICT(id) DO NOTHING`,
    prefix,day,event,prefix,now,cutoff,cutoff,prefix,event,limit);
}

// Shared by fan-out and the final atomic sink write. The current assignee
// and eligible stand-in receive the notice. Unassigned cases use the on-call
// rotation or the group, excluding the requester and approval-only accounts.
export const replyAudience = `t.merged_into_id IS NULL AND u.id<>t.requester_id
  AND u.active=1 AND u.role IN ('agent','admin')
  AND EXISTS (SELECT 1 FROM surf_reply_policy policy
    WHERE u.id NOT IN (SELECT value FROM json_each(policy.approvers)))
  AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id=t.group_id AND g.active=1)
  AND (u.id=t.assignee_id OR (t.assignee_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM agent_absences ab WHERE ab.user_id=t.assignee_id AND ab.stand_in_id=u.id
    AND ab.state='active' AND ab.starts_at<=e.created_at AND ab.ends_at>e.created_at))
    OR (t.assignee_id IS NULL AND EXISTS (SELECT 1 FROM memberships m
      WHERE m.user_id=u.id AND m.group_id=t.group_id)
      AND u.id=COALESCE(${oncallAt('t.group_id','e.created_at',
        'ou.id<>t.requester_id AND ou.id NOT IN (SELECT value FROM surf_reply_policy,json_each(approvers))')},u.id)))`;

export const reminderCurrent = `EXISTS (
  SELECT 1 FROM surf_pending_replies p WHERE p.ticket_id=t.id
    AND p.reply_id=json_extract(e.payload,'$.replyId')
    AND p.since=json_extract(e.payload,'$.since')
    AND date(?,'+9 hours')=json_extract(e.payload,'$.reminderDay')
    AND COALESCE((SELECT email FROM delivery_preferences
      WHERE user_id=u.id AND kind='public_reply'),1)=1)`;

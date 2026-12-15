// Satisfaction surveys and monthly reports (SMB operations, item 9): the
// requester rates a resolved ticket once; each month's report is fixed once on
// the 1st (JST) and mailed to the recipients an administrator chose.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
const cookies = {};
const DAY = 86_400_000;

before(async () => {
  app = await start();
  origin = app.url.origin;
  // A group of its own, so the backdated month holds only this file's tickets.
  await app.db.batch([
    app.db.prepare(`INSERT INTO support_groups (id,name) VALUES ('survey-desk','満足度の試験')`),
    app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES ('survey-agent','urn:surf:local','survey-agent','試験 担当','agent','IT')`),
    app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('survey-agent','survey-desk')`),
  ]);
  for (const persona of ['requester', 'agent', 'platform-agent', 'admin', 'survey-agent']) {
    cookies[persona] = await login(persona);
  }
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, persona);
  return response.headers.get('set-cookie').split(';')[0];
}

async function raw(persona, path, { method, body, key } = {}) {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const headers = { origin, cookie: cookies[persona] };
  if (verb !== 'GET') headers['idempotency-key'] = key ?? randomUUID();
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(origin + '/api/v1/' + path, { method: verb, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

async function call(persona, path, options) {
  const result = await raw(persona, path, options);
  assert.ok(result.status < 300, `${path}: ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

const first = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const all = async (sql, ...args) => (await app.db.prepare(sql).bind(...args).all()).results;
const iso = (offset) => new Date(Date.now() + offset).toISOString();

/** A requester's ticket in the group, with the status given (resolved `resolvedAgo` ms ago). */
async function ticket({ group = 'survey-desk', status = 'resolved', resolvedAgo = 0, category = 'other' } = {}) {
  const { targetId } = await call('requester', 'tickets', {
    body: { title: `満足度の試験 ${randomUUID().slice(0, 8)}`, description: '満足度の試験です。', category, impact: 3, urgency: 3 },
  });
  await app.db.prepare(`UPDATE tickets SET group_id = ?, assignee_id = CASE WHEN ? = 'survey-desk' THEN 'survey-agent' END,
      status = ?, resolved_at = CASE WHEN ? IN ('resolved','closed') THEN ? END, version = version + 1 WHERE id = ?`)
    .bind(group, group, status, status, iso(-resolvedAgo), targetId).run();
  return targetId;
}

const answer = (id, body, persona = 'requester', key) => raw(persona, `tickets/${id}/survey`, { body, key });

test('the requester rates a resolved ticket once and staff of its group see the answer', async () => {
  const id = await ticket();
  const mine = await call('requester', `tickets/${id}`);
  assert.equal(mine.ticket.can_answer_survey, true);
  assert.equal(mine.ticket.survey, null);
  assert.equal((await call('survey-agent', `tickets/${id}`)).ticket.can_answer_survey, false);

  // The resolved notice invites the answer.
  await call('admin', 'deliveries/process', { body: { limit: 100 } });
  const notice = await first(`SELECT m.body FROM delivery_messages m JOIN delivery_events e ON e.id = m.event_id
    WHERE e.event_type = 'ticket.status.changed' AND m.target_id = ? AND m.recipient_user_id = 'requester' LIMIT 1`, id);
  assert.match(notice.body, /満足度をお知らせください（14日以内）/);

  assert.equal((await answer(id, { rating: 4 }, 'survey-agent')).status, 403);
  for (const body of [{}, { rating: 0 }, { rating: 6 }, { rating: 3.5 }, { rating: '4' }, { rating: 3, comment: 'x'.repeat(1001) }]) {
    assert.equal((await answer(id, body)).status, 400, JSON.stringify(body).slice(0, 40));
  }
  const key = randomUUID();
  const saved = await answer(id, { rating: 2, comment: '  返事が遅かった  ' }, 'requester', key);
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.deepEqual([saved.body.survey.rating, saved.body.survey.comment], [2, '返事が遅かった']);
  const replay = await answer(id, { rating: 2, comment: '  返事が遅かった  ' }, 'requester', key);
  assert.deepEqual([replay.status, replay.body.replay], [200, true]);
  const again = await answer(id, { rating: 5 });
  assert.deepEqual([again.status, again.body.code], [409, 'SURVEY_ANSWERED']);
  const row = await first('SELECT rating,group_id,assignee_id,category,resolved_at IS NOT NULL AS has_resolved FROM ticket_surveys WHERE ticket_id = ?', id);
  assert.deepEqual({ ...row }, { rating: 2, group_id: 'survey-desk', assignee_id: 'survey-agent', category: 'other', has_resolved: 1 });
  const operation = await first(`SELECT detail FROM operations WHERE action = 'ticket.survey' AND target_id = ?`, id);
  assert.equal(JSON.parse(operation.detail).rating, 2);

  // The answer shows to the requester and the group's staff, not to other agents.
  const afterAnswer = await call('requester', `tickets/${id}`);
  assert.deepEqual([afterAnswer.ticket.can_answer_survey, afterAnswer.ticket.survey.rating], [false, 2]);
  assert.equal((await call('survey-agent', `tickets/${id}`)).ticket.survey.comment, '返事が遅かった');
  assert.equal((await call('admin', `tickets/${id}`)).ticket.survey.rating, 2);
  assert.equal((await raw('platform-agent', `tickets/${id}`)).status, 404);

  // Reopening and resolving again keeps the one answer.
  await app.db.prepare(`UPDATE tickets SET status = 'open', resolved_at = NULL, version = version + 1 WHERE id = ?`).bind(id).run();
  await app.db.prepare(`UPDATE tickets SET status = 'resolved', resolved_at = ?, version = version + 1 WHERE id = ?`).bind(iso(0), id).run();
  assert.equal((await answer(id, { rating: 5 })).body.code, 'SURVEY_ANSWERED');
  assert.equal((await first('SELECT COUNT(*) AS n FROM ticket_surveys WHERE ticket_id = ?', id)).n, 1);

  // Only resolved or closed tickets within 14 days of the resolution.
  const open = await ticket({ status: 'open' });
  const late = await ticket({ resolvedAgo: 15 * DAY });
  const closed = await ticket({ status: 'closed', resolvedAgo: 13 * DAY });
  assert.equal((await answer(open, { rating: 4 })).body.code, 'SURVEY_CLOSED');
  assert.equal((await answer(late, { rating: 4 })).body.code, 'SURVEY_CLOSED');
  assert.equal((await call('requester', `tickets/${late}`)).ticket.can_answer_survey, false);
  assert.equal((await answer(closed, { rating: 5 })).status, 201);
  assert.equal((await answer(randomUUID(), { rating: 4 })).status, 404);

  await assert.rejects(app.db.prepare(`UPDATE ticket_surveys SET rating = 5 WHERE ticket_id = ?`).bind(id).run(), /Append-only ticket surveys/);
  await assert.rejects(app.db.prepare(`DELETE FROM ticket_surveys WHERE ticket_id = ?`).bind(id).run(), /Append-only ticket surveys/);
});

test('the monthly figures count JST months, and low ratings follow the viewer', async () => {
  // February 2024 (JST): two created inside its bounds, one just before and one just after.
  const inside = [await ticket({ category: 'account' }), await ticket({ status: 'open', category: 'device' })];
  const before = await ticket({ category: 'account' });
  const afterwards = await ticket({ status: 'open' });
  const place = (id, createdAt, resolvedAt) => app.db.batch([
    app.db.prepare('UPDATE tickets SET created_at = ?, resolved_at = ?, version = version + 1 WHERE id = ?').bind(createdAt, resolvedAt, id),
    app.db.prepare('UPDATE ticket_sla SET created_at = ?, resolved_at = ? WHERE ticket_id = ?').bind(createdAt, resolvedAt, id),
  ]);
  await place(inside[0], '2024-01-31T15:30:00.000Z', '2024-02-02T01:00:00.000Z'); // Feb 1 00:30 JST
  await place(inside[1], '2024-02-29T14:59:59.000Z', null); // Feb 29 23:59 JST, still open
  await place(before, '2024-01-31T14:59:00.000Z', '2024-02-29T15:00:00.000Z'); // created Jan 31 JST, resolved Mar 1 00:00 JST
  await place(afterwards, '2024-02-29T15:00:00.000Z', null); // Mar 1 00:00 JST
  await app.db.batch([
    app.db.prepare(`INSERT INTO ticket_surveys (ticket_id,requester_id,rating,comment,resolved_at,group_id,assignee_id,category,answered_at,event_id)
      VALUES (?,'requester',5,'',?,'survey-desk','survey-agent','account','2024-02-03T00:00:00.000Z',?)`).bind(inside[0], '2024-02-02T01:00:00.000Z', randomUUID()),
    app.db.prepare(`INSERT INTO ticket_surveys (ticket_id,requester_id,rating,comment,resolved_at,group_id,assignee_id,category,answered_at,event_id)
      VALUES (?,'requester',1,'遅い',?,'survey-desk','survey-agent','account','2024-02-29T14:00:00.000Z',?)`).bind(before, '2024-02-29T15:00:00.000Z', randomUUID()),
  ]);

  const view = await call('survey-agent', 'reports/monthly?month=2024-02');
  assert.deepEqual([view.fixed, view.scope, view.canFix, view.canManage], [null, 'visible', false, false]);
  const report = view.report;
  assert.deepEqual([report.from, report.to], ['2024-01-31T15:00:00.000Z', '2024-02-29T14:59:59.999Z']);
  assert.deepEqual([report.created, report.resolved, report.backlog], [2, 1, 2]);
  assert.deepEqual(report.byCategory, [
    { category: 'account', created: 1, resolved: 1 }, { category: 'device', created: 1, resolved: 0 },
  ]);
  assert.deepEqual(report.satisfaction, {
    responses: 2, average: 3, distribution: [1, 0, 0, 0, 1], low: 1, resolvedTickets: 1, answeredTickets: 1, ratePercent: 100,
  });
  assert.deepEqual([report.previous.month, report.previous.created, report.previous.resolved], ['2024-01', 1, 0]);
  assert.deepEqual(view.lowRatings.map((row) => [row.ticketId, row.rating, row.comment, row.assignee]), [[before, 1, '遅い', '試験 担当']]);

  // A past window judges the SLA as of its end: a ticket resolved later is not
  // resolved yet then, instead of being skipped.
  const january = await call('survey-agent', 'reports?from=2024-01-01T00:00:00.000Z&to=2024-01-31T14:59:59.999Z');
  const judged = january.sla.resolution;
  assert.deepEqual([january.summary.target_count, january.skipped, judged.met + judged.missed, judged.open + judged.breached_open],
    [1, [], 0, 1]);

  // Another group's agent counts only what they can read.
  const other = await call('platform-agent', 'reports/monthly?month=2024-02');
  assert.deepEqual([other.report.created, other.report.satisfaction.responses, other.lowRatings.length], [0, 0, 0]);
  assert.equal((await raw('requester', 'reports/monthly?month=2024-02')).status, 403);
  assert.equal((await raw('admin', 'reports/monthly?month=2024-13')).status, 400);
  assert.equal((await raw('admin', 'reports/monthly?month=2999-01')).status, 400);
});

test('each month is fixed once and mailed to the recipients chosen at that time', async () => {
  // Recipients: an executive without a staff role, and a user with no mail address.
  await app.db.batch([
    app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES ('exec','urn:surf:local','exec','経営 一子','requester','経営企画')`),
    app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES ('no-mail','urn:surf:local','no-mail','宛先 なし','requester','総務')`),
  ]);
  await app.db.prepare(`UPDATE delivery_destinations SET active = 0 WHERE user_id = 'no-mail' AND channel = 'email'`).run();
  assert.equal((await raw('agent', 'reports/monthly/recipients')).status, 403);
  assert.equal((await raw('agent', 'reports/monthly/recipients/exec', { method: 'PUT', body: { active: true, version: null } })).status, 403);
  const added = await raw('admin', 'reports/monthly/recipients/exec', { method: 'PUT', body: { active: true, version: null } });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.equal((await raw('admin', 'reports/monthly/recipients/exec', { method: 'PUT', body: { active: true, version: null } })).status, 409);
  assert.equal((await raw('admin', 'reports/monthly/recipients/ghost', { method: 'PUT', body: { active: true, version: null } })).body.code, 'RECIPIENT_INVALID');
  await call('admin', 'reports/monthly/recipients/no-mail', { method: 'PUT', body: { active: true, version: null } });
  await call('admin', 'reports/monthly/recipients/agent', { method: 'PUT', body: { active: true, version: null } });
  // Turned off before the month is fixed: not mailed.
  await call('admin', 'reports/monthly/recipients/agent', { method: 'PUT', body: { active: false, version: 1 } });
  assert.equal((await raw('admin', 'reports/monthly/recipients/agent', { method: 'PUT', body: { active: true, version: 1 } })).status, 409);
  const list = await call('admin', 'reports/monthly/recipients');
  assert.deepEqual(list.recipients.map((row) => [row.userId, row.active, row.address !== null]),
    [['no-mail', true, false], ['exec', true, true], ['agent', false, true]]);
  assert.ok(!list.users.some((user) => user.id === 'exec'));

  // Concurrent scans fix the due month (the previous one after the 1st 09:00 JST) once.
  const scans = await Promise.all([1, 2, 3].map(() => call('admin', 'reports/monthly/scan', { body: { automatic: true } })));
  const month = scans[0].month;
  assert.equal(scans.filter((result) => result.fixed).length, 1, JSON.stringify(scans));
  const fixed = scans.find((result) => result.fixed);
  assert.deepEqual([fixed.mailed, fixed.skipped], [1, 1]);
  assert.equal((await first('SELECT COUNT(*) AS n FROM monthly_reports WHERE month = ?', month)).n, 1);
  assert.equal((await first(`SELECT COUNT(*) AS n FROM operations WHERE action = 'report.monthly' AND target_id = ?`, `monthly-report:${month}`)).n, 1);
  const mail = await all('SELECT user_id,address,subject,body FROM report_mailings WHERE month = ?', month);
  assert.deepEqual(mail.map((row) => row.user_id), ['exec']);
  const [year, number] = month.split('-');
  assert.equal(mail[0].subject, `月次レポート: ${year}年${Number(number)}月`);
  assert.match(mail[0].body, /受付 \d+件（前月 \d+件）/);
  assert.match(mail[0].body, new RegExp(`#reports\\?view=monthly&month=${month}`));
  const idle = await call('admin', 'reports/monthly/scan', { body: { automatic: true } });
  assert.deepEqual([idle.operationId, idle.fixed], [null, false]);

  // The fixed month shows the stored report; a recipient added now gets no mail for it.
  await call('admin', 'reports/monthly/recipients/agent', { method: 'PUT', body: { active: true, version: 2 } });
  const stored = await call('agent', `reports/monthly?month=${month}`);
  assert.deepEqual([stored.scope, stored.fixed.automatic, stored.fixed.mailed, stored.canFix], ['organization', true, 1, false]);
  assert.ok(stored.months.includes(month));
  assert.deepEqual(stored.mailings, []);
  assert.deepEqual((await call('admin', `reports/monthly?month=${month}`)).mailings.map((row) => row.name), ['経営 一子']);
  assert.equal((await first('SELECT COUNT(*) AS n FROM report_mailings WHERE month = ?', month)).n, 1);

  // Fixing by hand: past months only, once.
  assert.equal((await raw('admin', 'reports/monthly', { body: { month } })).body.code, 'REPORT_FIXED');
  assert.equal((await raw('admin', 'reports/monthly', { body: { month: stored.current } })).body.code, 'MONTH_NOT_OVER');
  assert.equal((await raw('agent', 'reports/monthly', { body: { month: '2024-02' } })).status, 403);
  const key = randomUUID();
  const manual = await raw('admin', 'reports/monthly', { body: { month: '2024-02' }, key });
  assert.equal(manual.status, 201, JSON.stringify(manual.body));
  assert.equal((await raw('admin', 'reports/monthly', { body: { month: '2024-02' }, key })).body.replay, true);
  const february = await call('admin', 'reports/monthly?month=2024-02');
  assert.deepEqual([february.fixed.automatic, february.fixed.mailed, february.scope], [false, 2, 'organization']);
  assert.equal(february.report.satisfaction.responses, 2);

  await assert.rejects(app.db.prepare(`UPDATE monthly_reports SET mailed = 0 WHERE month = ?`).bind(month).run(), /fixed once/);
  await assert.rejects(app.db.prepare(`DELETE FROM report_mailings WHERE month = ?`).bind(month).run(), /Append-only report mailings/);
  await assert.rejects(app.db.prepare(`DELETE FROM report_recipients WHERE user_id = 'exec'`).run(), /turned off, not deleted/);
});

test('month-end resolution and backlog survive later reopen and resolution in the next JST month',async()=>{
  const id=await ticket({status:'open'});
  const start='2023-04-27T01:00:00.000Z';
  const resolve='2023-04-30T14:59:59.999Z';
  const reopen='2023-04-30T15:00:00.000Z';
  const transition=(status,at)=>app.db.prepare(`UPDATE tickets SET status=?,updated_at=?,resolved_at=?,
      version=version+1 WHERE id=?`).bind(status,at,status==='resolved'?at:null,id);
  await app.db.batch([
    app.db.prepare('UPDATE tickets SET created_at=?,version=version+1 WHERE id=?').bind(start,id),
    app.db.prepare('UPDATE ticket_sla SET created_at=? WHERE ticket_id=?').bind(start,id),
    transition('resolved',resolve),transition('open',reopen),
    transition('resolved','2023-05-02T02:00:00.000Z'),
  ]);
  const {report}=await call('survey-agent','reports/monthly?month=2023-04');
  assert.deepEqual([report.created,report.resolved,report.backlog,report.satisfaction.resolvedTickets],[1,1,0,1]);
  assert.notEqual(report.mttrHours,null);
  const during=await call('survey-agent','reports?from='+start+'&to='+reopen);
  assert.deepEqual([during.counts.open,during.counts.resolved,during.mttr.sample],[1,0,0]);
  const other=await call('platform-agent','reports?from='+start+'&to='+resolve);
  assert.equal(other.counts.total,0);
});

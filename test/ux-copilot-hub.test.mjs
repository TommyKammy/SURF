import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedGaps } from '../local/assist-gaps-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { browser, ok, site } from './company-helpers.mjs';
import { CHROME_BIN, chromeAvailable, sleep } from './chrome.mjs';

async function standardSite(t) {
  const app = await start();
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  function call(path, cookie, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
    const headers = { origin };
    if (cookie) headers.cookie = cookie;
    if (body) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = key;
    }
    return fetch(origin + '/api/v1/' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function login(persona) {
    const response = await call('local/login', null, { persona });
    assert.equal(response.status, 200, persona);
    return response.headers.get('set-cookie').split(';')[0];
  }
  return { ...app, origin, call, login };
}

async function publishArticle(s, admin, fields) {
  const response = await s.call('articles', admin, {
    category: 'IT/テスト', visibility: 'company', publication: 'publish', ...fields,
  });
  return (await ok(response)).targetId;
}

function policyPayload(code, title, body, extra = {}) {
  return {
    code, title, edition: '1.0', owner: '情報システム部', classification: 'internal', audience: 'company',
    effective: '2026-01-01', reviewer: 'agent', filename: code + '.md', ai: true,
    bytes: Buffer.from(body).toString('base64'), ...extra,
  };
}

async function publishPolicy(s, admin, reviewer, code, title, body, extra = {}) {
  const created = await ok(await s.call('policies', admin, policyPayload(code, title, body, extra)));
  const detail = await ok(await s.call('policies/' + created.targetId, admin));
  await ok(await s.call('policies/' + created.targetId + '/decision', reviewer, {
    outcome: 'approved', sha256: detail.source.sha256, bodySha256: detail.body_sha256,
  }));
  return created.targetId;
}

async function createIntakeTicket(s, cookie, fields) {
  const response = await s.call('tickets', cookie, {
    intakeVersion: '1', impact: 1, urgency: 1, ...fields,
  });
  const data = await ok(response);
  return data.ticket;
}

async function insertStandardTicket(s, fields) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const {
    requester = 'requester', title, description, category = 'network', impact = 1, urgency = 1,
    status = 'open', group = 'helpdesk', assignee = null, resolvedAt = null, kind = 'incident',
    parent = null, mergedInto = null,
  } = fields;
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind,parent_ticket_id,merged_into_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, requester, title, description, category, impact, urgency, status, group, assignee,
    '', now, now, resolvedAt, kind, parent, mergedInto,
  ).run();
  return id;
}

async function tableCounts(s) {
  const result = {};
  for (const table of ['ticket_assist_runs', 'replies', 'assist_reply_jobs', 'operations']) {
    result[table] = await s.db.prepare(`SELECT count(*) AS n FROM ${table}`).first('n');
  }
  return result;
}

const EXCERPT_SECRET = 'SECRET-PRIVATE-MEMO-DO-NOT-LEAK';

test('standard mode copilot is staff-only, isolates articles, policies and resolved tickets, and never writes', async (t) => {
  const s = await standardSite(t);
  const [admin, agent, requester, platformAgent] = await Promise.all([
    s.login('admin'), s.login('agent'), s.login('requester'), s.login('platform-agent'),
  ]);
  await s.db.prepare("UPDATE users SET department='IT' WHERE id='requester'").run();
  const deptIt = await s.db.prepare("SELECT id FROM departments WHERE title='IT'").first('id');

  const companyPolicy = await publishPolicy(s, admin, agent, 'ZP-001', 'ZephyrVPN 認証規程',
    '第1条（認証エラー）\nZephyrVPN の認証エラー時はクライアントを再起動して認証ログを確認する。');
  const deptPolicy = await publishPolicy(s, admin, agent, 'ZP-IT', '部門向け規程',
    '第1条（部門認証）\nDeptITPolicyWord の認証時は IT 部門の設定を確認する。',
    { audience: 'department', scope: deptIt });
  const otherDeptPolicy = await publishPolicy(s, admin, agent, 'ZP-SM', '総務向け規程',
    '第1条（総務備品）\nSoumuPolicyWord の備品は総務で管理する。',
    { audience: 'department', scope: await s.db.prepare("SELECT id FROM departments WHERE title='総務'").first('id') });
  const groupPolicy = await publishPolicy(s, admin, agent, 'ZP-HD', 'ヘルプデスク規程',
    '第1条（受付）\nHelpdeskGroupPolicyWord の受付手順はヘルプデスクで確認する。',
    { audience: 'group', scope: 'helpdesk' });
  const confidentialPolicy = await publishPolicy(s, admin, agent, 'ZP-SEC', '機密監査規程',
    '第1条（機密）\nConfidentialPolicyWord の監査記録は限定公開とする。',
    { classification: 'confidential', audience: 'staff' });

  const companyArticle = await publishArticle(s, admin, {
    title: 'ZephyrVPN 接続エラーの確認手順',
    body: 'ZephyrVPN で認証エラーが出たらクライアントを再起動し、認証ログを確認してから再試行します。',
  });
  const deptArticle = await publishArticle(s, admin, {
    title: 'ZephyrVPN 社内ネットワーク設定',
    body: 'ZephyrVPN の社内ネットワーク設定と認証プロファイルを確認します。',
    visibility: 'department', department: 'IT',
  });
  const otherDeptArticle = await publishArticle(s, admin, {
    title: 'ZephyrVPN 総務向け案内',
    body: 'ZephyrVPN の総務向け案内と認証エラー時の連絡先です。',
    visibility: 'department', department: '総務',
  });
  const stoppedArticle = await publishArticle(s, admin, {
    title: 'ZephyrVPN 停止対象の記事',
    body: 'ZephyrVPN の認証エラーはこの古い手順を使います。',
  });
  await s.db.prepare(`INSERT INTO policy_reply_stops(article_id,version,policy_id,reason,stopped_at)
    VALUES (?,1,?,'limit',?)`).bind(stoppedArticle, companyPolicy, new Date().toISOString()).run();

  const current = await insertStandardTicket(s, {
    title: 'ZephyrVPN の認証エラーについて',
    description: 'ZephyrVPN に接続すると認証エラーが表示されます。',
    category: 'network', impact: 1, urgency: 1,
  });
  const now = new Date().toISOString();
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'public',?,?)`).bind(crypto.randomUUID(), current, 'requester', '追加情報です。', now).run();

  const matched = await insertStandardTicket(s, {
    title: 'ZephyrVPN 認証エラーの解決例',
    description: 'ZephyrVPN の認証エラーを解決した手順です。',
    category: 'network', status: 'resolved', resolvedAt: now,
  });
  const longPublic = 'ZephyrVPN の認証エラーはクライアントを再起動し、証明書を更新すると解決します。' + '詳しい手順を確認してください。'.repeat(14);
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'public',?,?)`).bind(crypto.randomUUID(), matched, 'agent', longPublic,
    new Date(Date.now() - 5000).toISOString()).run();
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'private',?,?)`).bind(crypto.randomUUID(), matched, 'agent', EXCERPT_SECRET, now).run();
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'public',?,?)`).bind(crypto.randomUUID(), matched, 'requester', '最新は依頼者のお礼です。',
    new Date(Date.now() + 1000).toISOString()).run();
  const otherGroup = await insertStandardTicket(s, {
    title: 'ZephyrVPN 認証エラーの解決例（別グループ）',
    description: 'ZephyrVPN の認証エラーを別グループで解決しました。',
    category: 'network', status: 'resolved', resolvedAt: now, group: 'platform', requester: 'admin',
  });
  const unrelated = await insertStandardTicket(s, {
    title: 'プリンターの用紙交換について',
    description: '用紙を補充する手順を確認したいです。',
    category: 'network', status: 'resolved', resolvedAt: now,
  });
  const child = await insertStandardTicket(s, {
    title: 'ZephyrVPN 認証エラーの子チケット',
    description: 'ZephyrVPN の認証エラーに関する子作業です。',
    category: 'network', status: 'resolved', resolvedAt: now, parent: current,
  });
  const merged = await insertStandardTicket(s, {
    title: 'ZephyrVPN 認証エラーの統合済み',
    description: 'ZephyrVPN の認証エラーは統合済みです。',
    category: 'network', status: 'resolved', resolvedAt: now, mergedInto: matched,
  });
  const otherGroupOpen = await insertStandardTicket(s, {
    title: 'プラットフォームの作業',
    description: '別グループのチームだけが閲覧できます。',
    category: 'other', group: 'platform', requester: 'admin',
  });

  const before = await tableCounts(s);
  const copilot = await ok(await s.call('tickets/' + current + '/copilot', agent));
  assert.equal(copilot.ticketId, current);
  assert.equal(copilot.ticketVersion, 1);
  assert.equal(copilot.summary.replyCount, 1);
  assert.equal(copilot.summary.lastSpeaker, 'requester');
  assert.equal(copilot.summary.channel, 'portal');
  const articleIds = copilot.articles.map((article) => article.id);
  assert.ok(articleIds.includes(companyArticle));
  assert.ok(articleIds.includes(deptArticle));
  assert.equal(articleIds.includes(otherDeptArticle), false);
  assert.equal(articleIds.includes(stoppedArticle), false);
  assert.ok(copilot.articles.length <= 3);
  assert.ok(copilot.articles.every((article) => article.body && article.excerpt && article.version === 1));
  assert.deepEqual(copilot.policies.map((policy) => policy.id).sort(), [companyPolicy, deptPolicy].sort());
  const companyResult = copilot.policies.find((policy) => policy.id === companyPolicy);
  assert.equal(companyResult.code, 'ZP-001');
  assert.match(companyResult.quote, /ZephyrVPN/);
  assert.match(companyResult.label, /ZephyrVPN 認証規程/);
  assert.equal(copilot.similarTickets.some((ticket) => ticket.id === matched), true);
  assert.equal(copilot.similarTickets.some((ticket) => [otherGroup, unrelated, child, merged, current].includes(ticket.id)), false);
  const resolved = copilot.similarTickets.find((ticket) => ticket.id === matched);
  assert.ok(resolved.resolutionExcerpt.startsWith('ZephyrVPN の認証エラーはクライアントを再起動'));
  assert.equal(resolved.resolutionExcerpt.includes(EXCERPT_SECRET), false);
  assert.ok(Array.from(resolved.resolutionExcerpt).length <= 181);
  assert.ok(copilot.questions.length <= 2);
  assert.ok(copilot.questions.includes('表示されたエラーの文言や番号を、機密情報を除いて教えてください。'));

  for (const [title, body, expected] of [
    ['DeptITPolicyWord の相談', 'DeptITPolicyWord の認証について教えてください。', deptPolicy],
    ['HelpdeskGroupPolicyWord の相談', 'HelpdeskGroupPolicyWord の受付について教えてください。', groupPolicy],
  ]) {
    const ticket = await insertStandardTicket(s, { title, description: body, category: 'other' });
    const data = await ok(await s.call('tickets/' + ticket + '/copilot', agent));
    assert.equal(data.policies.some((policy) => policy.id === expected), true, title);
  }
  for (const [title, body, excluded] of [
    ['SoumuPolicyWord の相談', 'SoumuPolicyWord の備品について教えてください。', otherDeptPolicy],
    ['ConfidentialPolicyWord の相談', 'ConfidentialPolicyWord の監査について教えてください。', confidentialPolicy],
  ]) {
    const ticket = await insertStandardTicket(s, { title, description: body, category: 'other' });
    const data = await ok(await s.call('tickets/' + ticket + '/copilot', agent));
    assert.equal(data.policies.some((policy) => policy.id === excluded), false, title);
  }

  assert.equal((await s.call('tickets/not-a-uuid/copilot', agent)).status, 400);
  assert.equal((await s.call('tickets/' + current + '/copilot', requester)).status, 403);
  assert.equal((await s.call('tickets/' + otherGroupOpen + '/copilot', agent)).status, 404);
  assert.equal((await s.call('tickets/' + merged + '/copilot', admin)).status, 404);
  assert.equal((await s.call('tickets/c0000000-0000-4000-8000-999999999999/copilot', admin)).status, 404);

  const p1 = await insertStandardTicket(s, {
    title: '全社 VPN が停止しています', description: '全社で VPN に接続できません。',
    category: 'network', impact: 3, urgency: 3,
  });
  const p1copilot = await ok(await s.call('tickets/' + p1 + '/copilot', agent));
  assert.ok(p1copilot.summary.caution.length > 0);
  const p1assist = await ok(await s.call('tickets/' + p1 + '/assist', agent));
  assert.equal(p1assist.status, 'ineligible');
  const after = await tableCounts(s);
  assert.deepEqual(after, before);
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM ticket_assist_runs WHERE ticket_id IN (?,?)').bind(current, p1).first('n'), 0);
});

test('company structured intake copilot works for all channels, unassigned and P1/P2 tickets across modes', async (t) => {
  const s = await site(t, 'alpha', {
    intake: true, channelDemo: true, proxies: { agent: ['requester'] }, approvers: ['platform-agent'],
  });
  const [admin, agent, requester, platformAgent] = await Promise.all([
    s.login('admin'), s.login('agent'), s.login('requester'), s.login('platform-agent'),
  ]);
  const article = await publishArticle(s, admin, {
    title: 'Zephyr アプリの起動エラー手順',
    body: 'Zephyr アプリが起動しない場合はキャッシュを削除して再起動します。',
    category: 'IT/アプリ',
  });
  const resolved = await createIntakeTicket(s, requester, {
    title: 'Zephyr アプリの起動エラー（解決済み）',
    description: '以前の起動エラー相談です。',
    topic: 'app', application: 'TypeScript', impact: 1, urgency: 1,
  });
  const resolvedAt = new Date().toISOString();
  await s.db.prepare("UPDATE tickets SET status='resolved',resolved_at=?,assignee_id='agent' WHERE id=?")
    .bind(resolvedAt, resolved.id).run();
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'public',?,?)`).bind(crypto.randomUUID(), resolved.id, 'agent',
    'Zephyr アプリのキャッシュを削除すると起動しました。', new Date(Date.now() - 1000).toISOString()).run();
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'private',?,?)`).bind(crypto.randomUUID(), resolved.id, 'agent', EXCERPT_SECRET, resolvedAt).run();

  const current = await createIntakeTicket(s, requester, {
    title: 'Zephyr アプリが起動できずエラーになります',
    description: '朝から Zephyr アプリが起動できず、エラーが表示されます。',
    topic: 'app', application: 'TypeScript', impact: 2, urgency: 2,
  });
  const row = await s.db.prepare('SELECT group_id,assignee_id,priority FROM tickets WHERE id=?').bind(current.id).first();
  assert.equal(row.group_id, 'helpdesk');
  assert.equal(row.assignee_id, null);
  assert.equal(row.priority, 2);

  const copilot = await ok(await s.call('tickets/' + current.id + '/copilot', agent));
  assert.equal(copilot.summary.status, 'open');
  assert.equal(copilot.summary.priority, 2);
  assert.equal(copilot.summary.channel, 'portal');
  assert.equal(copilot.summary.application, 'TypeScript');
  assert.equal(copilot.summary.incidentState, 'open');
  assert.ok(copilot.summary.caution.length > 0);
  assert.ok(copilot.articles.some((item) => item.id === article));
  assert.ok(copilot.policies.length === 0);
  assert.ok(copilot.similarTickets.some((item) => item.id === resolved.id));
  assert.equal(copilot.similarTickets.find((item) => item.id === resolved.id).resolutionExcerpt.includes(EXCERPT_SECRET), false);
  assert.ok(copilot.questions.length > 0);
  assert.ok(copilot.questions.includes('表示されたエラーの文言や番号を、機密情報を除いて教えてください。'));

  const unassignedAssist = await ok(await s.call('tickets/' + current.id + '/assist', agent));
  assert.equal(unassignedAssist.status, 'ineligible');
  assert.equal((await s.call('tickets/' + current.id + '/assist', requester)).status, 403);

  // A requester reply leaves the caution and articles in place.
  await ok(await s.call('tickets/' + current.id + '/replies', requester, {
    visibility: 'public', body: '追加の状況です。画面にはエラーとだけ表示されます。',
  }));
  const mid = await ok(await s.call('tickets/' + current.id + '/copilot', agent));
  assert.equal(mid.summary.replyCount, 1);
  assert.equal(mid.summary.lastSpeaker, 'requester');
  assert.ok(mid.articles.some((item) => item.id === article));
  assert.ok(mid.questions.length > 0);

  // A staff reply (even a private note) stops automatic clarifying questions.
  await ok(await s.call('tickets/' + current.id + '/replies', agent, {
    visibility: 'private', body: '社内メモを確認します。',
  }));
  const afterStaff = await ok(await s.call('tickets/' + current.id + '/copilot', agent));
  assert.equal(afterStaff.questions.length, 0);

  const proxy = await createIntakeTicket(s, agent, {
    title: '電話受付の動作確認', description: '電話で受けた問い合わせです。',
    topic: 'other', impact: 1, urgency: 1, channel: 'phone', onBehalfOf: 'requester',
  });
  const proxyCopilot = await ok(await s.call('tickets/' + proxy.id + '/copilot', agent));
  assert.equal(proxyCopilot.summary.channel, 'phone');
  assert.equal(proxyCopilot.summary.priority, 4);
  assert.equal(proxyCopilot.summary.caution, '');

  const email = await createIntakeTicket(s, requester, {
    title: 'メール受付の動作確認', description: 'メールで送信した問い合わせです。',
    topic: 'mail', impact: 1, urgency: 1, channel: 'email', channelCompany: 'alpha', messageId: 'mail-copilot-1',
  });
  const emailCopilot = await ok(await s.call('tickets/' + email.id + '/copilot', agent));
  assert.equal(emailCopilot.summary.channel, 'email');
  assert.equal(emailCopilot.summary.priority, 4);

  const teams = await createIntakeTicket(s, requester, {
    title: 'Teams 受付の動作確認', description: 'Teams から送信した問い合わせです。',
    topic: 'teams', impact: 1, urgency: 1, channel: 'teams', channelCompany: 'alpha', messageId: 'teams-copilot-1',
  });
  const teamsCopilot = await ok(await s.call('tickets/' + teams.id + '/copilot', agent));
  assert.equal(teamsCopilot.summary.channel, 'teams');
  assert.equal(teamsCopilot.summary.application, 'Teams');

  const security = await createIntakeTicket(s, requester, {
    title: 'Zephyr アプリへの不正アクセスの疑い', description: '身に覚えのないアクセスがありました。',
    topic: 'security', impact: 1, urgency: 1,
  });
  const securityCopilot = await ok(await s.call('tickets/' + security.id + '/copilot', admin));
  assert.ok(securityCopilot.summary.caution.length > 0);
  assert.ok(securityCopilot.articles.some((item) => item.id === article));

  const sap = await createIntakeTicket(s, requester, {
    title: 'SAP の伝票登録エラー', description: 'SAP で伝票を登録するとエラーになります。',
    topic: 'app', application: 'SAP', impact: 1, urgency: 1,
  });
  assert.equal((await s.call('tickets/' + sap.id + '/copilot', agent)).status, 404);
  const sapAdmin = await ok(await s.call('tickets/' + sap.id + '/copilot', admin));
  assert.equal(sapAdmin.summary.application, 'SAP');

  const merged = await createIntakeTicket(s, requester, {
    title: '統合されるチケット', description: '統合の確認用です。', topic: 'other', impact: 1, urgency: 1,
  });
  await s.db.prepare('UPDATE tickets SET merged_into_id=? WHERE id=?').bind(current.id, merged.id).run();
  assert.equal((await s.call('tickets/' + merged.id + '/copilot', admin)).status, 404);

  assert.equal((await s.call('tickets/' + current.id + '/copilot', platformAgent)).status, 403);
  assert.equal((await s.call('tickets/' + current.id + '/copilot', requester)).status, 403);
  assert.equal((await s.call('tickets/not-a-uuid/copilot', agent)).status, 400);
  assert.equal((await s.call('tickets/c0000000-0000-4000-8000-999999999999/copilot', admin)).status, 404);

  const beforeRead = await tableCounts(s);
  for (const [id, cookie] of [
    [current.id, agent], [proxy.id, agent], [email.id, agent], [teams.id, agent],
    [security.id, admin], [sap.id, admin],
  ]) {
    await ok(await s.call('tickets/' + id + '/copilot', cookie));
  }
  const after = await tableCounts(s);
  assert.deepEqual(after, beforeRead);
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM ticket_assist_runs WHERE ticket_id=?').bind(current.id).first('n'), 0);
});

test('Chrome: company intake staff copilot inserts a cited article reply without auto-sending', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, channelDemo: true, proxies: { agent: ['requester'] } });
  const [admin, agent, requester] = await Promise.all([
    s.login('admin'), s.login('agent'), s.login('requester'),
  ]);
  const articleBody = 'アプリのキャッシュを削除してから再起動してください。\nそれでも直らない場合は画面のメッセージを添えて連絡します。';
  const articleId = await publishArticle(s, admin, {
    title: 'Zephyr アプリの起動エラー手順', body: articleBody, category: 'IT/アプリ',
  });
  const resolved = await createIntakeTicket(s, requester, {
    title: 'Zephyr アプリの起動エラー（解決済み）',
    description: '以前の起動エラー相談です。', topic: 'app', application: 'TypeScript', impact: 1, urgency: 1,
  });
  const resolvedAt = new Date().toISOString();
  await s.db.prepare("UPDATE tickets SET status='resolved',resolved_at=?,assignee_id='agent' WHERE id=?")
    .bind(resolvedAt, resolved.id).run();
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'public',?,?)`).bind(crypto.randomUUID(), resolved.id, 'agent',
    'Zephyr アプリのキャッシュを削除すると起動しました。', resolvedAt).run();

  const ticket = await createIntakeTicket(s, requester, {
    title: 'Zephyr アプリが起動できずエラーになります',
    description: '朝から Zephyr アプリが起動できず、エラーが表示されます。',
    topic: 'app', application: 'TypeScript', impact: 2, urgency: 2,
  });
  const row = await s.db.prepare('SELECT group_id,assignee_id,priority FROM tickets WHERE id=?').bind(ticket.id).first();
  assert.equal(row.assignee_id, null);
  assert.equal(row.priority, 2);

  await browser(t, async ({ evaluate, until }) => {
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"agent\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"agent\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#reports\"]')");
    await evaluate("location.hash='#ticket/" + ticket.id + "'");
    await until("!!document.querySelector('[data-ticket-copilot]:not([hidden]) .copilot-card')");
    const cardText = await evaluate("document.querySelector('[data-ticket-copilot]').innerText");
    assert.match(cardText, /コパイロット支援/);
    assert.match(cardText, /関連ナレッジ記事/);
    assert.match(cardText, /Zephyr アプリの起動エラー手順/);
    assert.match(cardText, /類似の解決済みチケット/);
    assert.match(cardText, new RegExp('INC-' + String(resolved.number).padStart(4, '0')));
    assert.match(cardText, /表示されたエラーの文言や番号を、機密情報を除いて教えてください。/);
    assert.equal(await evaluate("document.querySelector('.copilot-card').open"), true);
    assert.equal(await evaluate("document.querySelector('[data-ticket-assist]') === null || document.querySelector('[data-ticket-assist]').hidden"), true);
    await evaluate("document.querySelector('[data-copilot-insert-article]').click()");
    await until("document.querySelector('#reply textarea[name=\"body\"]').value.length > 0");
    const values = await evaluate(`({
      body: document.querySelector('#reply textarea[name="body"]').value,
      citation: document.querySelector('#reply [name="citation"]').value,
      citationText: document.querySelector('#reply [name="citation"]').selectedOptions[0].textContent,
      focused: document.activeElement === document.querySelector('#reply textarea[name="body"]')
    })`);
    assert.equal(values.body, articleBody);
    assert.equal(values.citation, articleId + ':1');
    assert.match(values.citationText, /Zephyr アプリの起動エラー手順/);
    assert.equal(values.focused, true);
    await sleep(150);
    assert.equal(await s.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id=?').bind(ticket.id).first('n'), 0);
    await evaluate("document.querySelector('#reply button.primary').click()");
    await until("document.querySelector('[data-conversation-history]')?.innerText.includes('キャッシュを削除')");
    const reply = await s.db.prepare(`SELECT visibility,body,article_id,article_version,author_id
      FROM replies WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1`).bind(ticket.id).first();
    assert.equal(reply.visibility, 'public');
    assert.equal(reply.body, articleBody);
    assert.equal(reply.article_id, articleId);
    assert.equal(reply.article_version, 1);
    assert.equal(reply.author_id, 'agent');
  });
});

test('Chrome: reports shows three tabs and AI Operations hub works in standard mode; requester is blocked', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  await browser(t, async ({ evaluate, until, cdp }) => {
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#reports\"]')");
    await evaluate("document.querySelector('#nav a[href=\"#reports\"]').click()");
    await until("document.querySelector('#main h1')?.textContent==='運用・レポート' && !!document.querySelector('.reports-tabs')");
    await sleep(1100);
    const tabs = await evaluate(`[...document.querySelectorAll('.tabs a')].map(a => ({
      href: a.getAttribute('href'), text: a.textContent.trim()
    }))`);
    assert.equal(await evaluate("document.querySelectorAll('.tabs a').length"), 2);
    assert.deepEqual(tabs, [
      { href: '#reports', text: '期間の集計' },
      { href: '#reports?view=monthly', text: '月次レポート' },
    ]);
    const hubLink = await evaluate(`(() => {
      const a = document.querySelector('#main a.ai-hub-link');
      return a ? { href: a.getAttribute('href'), text: a.textContent.trim() } : null;
    })()`);
    assert.match(hubLink.text, /AI 運用/);
    assert.equal(hubLink.href, '#assist');

    await evaluate("document.querySelector('#nav a[href=\"#assist\"]').click()");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-copilot]') && !!document.querySelector('[data-assist-hub-automation]')");
    assert.match(await evaluate("document.querySelector('#main h1').textContent"), /AI 運用/);
    const hubText = await evaluate("document.querySelector('#main').innerText");
    assert.match(hubText, /担当者コパイロット/);
    assert.match(hubText, /有効/);
    assert.match(hubText, /全チャネル・全優先度・会社別受付対応/);
    assert.match(hubText, /現在のモード/);
    assert.match(hubText, /未設定/);
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-mode]').textContent"), '未設定');
    assert.equal(await evaluate("document.querySelectorAll('[data-assist-hub-stages] [aria-current=\"step\"]').length"), 0);
    assert.match(await evaluate("document.querySelector('[data-assist-hub-quota]').textContent"), /0 \/ 20/);
    const options = await evaluate("[...document.querySelector('#assist-hub-mode').elements.mode.options].map(o => o.value).filter(Boolean)");
    assert.ok(options.includes('shadow') && options.includes('paused'));
    await evaluate(`(() => { const f=document.querySelector('#assist-hub-mode'); f.elements.mode.value='paused'; f.requestSubmit(); })()`);
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='停止'");
    assert.equal(await evaluate("fetch('/api/v1/assist/mode').then(r=>r.json()).then(d=>d.mode)"), 'paused');

    await evaluate("window.confirm=()=>false");
    await evaluate(`(() => { const f=document.querySelector('#assist-hub-mode'); f.elements.mode.value='normal'; f.requestSubmit(); })()`);
    await sleep(150);
    assert.equal(await evaluate("fetch('/api/v1/assist/mode').then(r=>r.json()).then(d=>d.mode)"), 'paused');
    await evaluate("window.confirm=()=>true");
    await evaluate(`(() => { const f=document.querySelector('#assist-hub-mode'); f.elements.mode.value='normal'; f.requestSubmit(); })()`);
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='未設定'");
    assert.equal(await evaluate("fetch('/api/v1/assist/mode').then(r=>r.json()).then(d=>d.mode)"), 'normal');

    await evaluate("document.querySelector('#main .tabs a[href=\"#assist?view=shadow\"]').click()");
    await until("location.hash==='#assist?view=shadow' && document.querySelector('#main h1')?.textContent==='観測結果' && !!document.querySelector('.shadow-settings')");
    await evaluate("document.querySelector('#main .tabs a[href=\"#assist\"]').click()");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-copilot]')");
    await evaluate("document.querySelector('#main .tabs a[href=\"#assist?view=report\"]').click()");
    await until("location.hash==='#assist?view=report' && !!document.querySelector('#main .tabs a[href=\"#assist?view=monitor\"]')");
    await evaluate("document.querySelector('#main .tabs a[href=\"#assist?view=monitor\"]').click()");
    await until("location.hash==='#assist?view=monitor' && document.querySelector('#main h1')?.textContent==='運用品質'");
    await evaluate("document.querySelector('#main .tabs a[href=\"#assist?view=shadow\"]').click()");
    await until("location.hash==='#assist?view=shadow' && !!document.querySelector('#main .tabs a[href=\"#assist?view=gaps\"]')");
    await evaluate("document.querySelector('#main .tabs a[href=\"#assist?view=gaps\"]').click()");
    await until("location.hash==='#assist?view=gaps' && !!document.querySelector('.gap-filters') && document.querySelector('#main h1')?.textContent==='ナレッジ改善'");

    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'requester'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: s.origin + '/?requester=1#assist' });
    await until("location.search==='?requester=1' && document.querySelector('#main h1')?.textContent==='権限がありません。'");
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-copilot],.assist-hub-card')"), false);
  });
});

test('Chrome: company intake AI Operations hub shows copilot active and automatic replies disabled', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true });
  const admin = await s.login('admin');
  const modePut = await s.call('assist/mode', admin, { version: 1, mode: 'shadow' }, 'PUT');
  assert.equal(modePut.status, 409);
  assert.equal((await modePut.json()).code, 'CONFLICT');
  await browser(t, async ({ evaluate, until, cdp }) => {
    const requests = [];
    cdp.on('Network.requestWillBeSent', ({ request }) => requests.push(request.url));
    await cdp.send('Network.enable');
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#assist\"]')");
    await evaluate("document.querySelector('#nav a[href=\"#assist\"]').click()");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-copilot]') && !!document.querySelector('[data-assist-hub-automation]')");
    const text = await evaluate("document.querySelector('#main').innerText");
    assert.match(text, /担当者コパイロット/);
    assert.match(text, /有効/);
    assert.match(text, /全チャネル・全優先度・会社別受付対応/);
    assert.match(text, /会社別構造化受付モードでは自動返信・自動転送は無効です（担当者コパイロットが全チケットで動作します）。/);
    assert.equal(await evaluate("!!document.querySelector('#assist-hub-mode')"), false);
    const companyTabs = await evaluate("[...document.querySelectorAll('#main .tabs a')].map(a => a.textContent.trim())");
    assert.deepEqual(companyTabs, ['ホーム', 'ナレッジ改善', '効果レポート']);
    for (const view of ['shadow', 'improvement', 'monitor', 'quality']) {
      assert.equal(await evaluate(`!!document.querySelector('#main .tabs a[href="#assist?view=${view}"]')`), false);
    }
    await sleep(150);
    assert.deepEqual(requests.filter((url) => /\/api\/v1\/(assist\/mode|reports\/monitor)/.test(url)), []);

    await evaluate("location.hash='#assist?view=shadow'");
    await until("location.hash==='#assist?view=shadow' && !!document.querySelector('[data-ai-company-notice]')");
    assert.equal(await evaluate("!!document.querySelector('#shadow-mode')"), false);
    assert.equal(await evaluate("document.querySelectorAll('#main .tabs a').length"), 3);
    assert.match(await evaluate("document.querySelector('[data-ai-company-notice]').innerText"), /会社別構造化受付モードでは自動返信・自動転送は無効です/);
    assert.equal(await evaluate("!!document.querySelector('[data-ai-company-notice] a[href=\"#assist\"]')"), true);
    await sleep(100);
    assert.deepEqual(requests.filter((url) => /\/api\/v1\/reports\/(shadow|improvement|monitor|quality)|api\/v1\/assist\/mode/.test(url)), []);

    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: s.origin + '/?agent=1#assist' });
    await until("location.search==='?agent=1' && !!document.querySelector('[data-assist-hub-copilot]')");
    assert.equal(await evaluate("!!document.querySelector('#nav a[href=\"#assist\"]')"), true);
    assert.match(await evaluate("document.querySelector('[data-assist-hub-gaps]')?.innerText ?? ''"), /ナレッジ改善/);
    assert.equal(await evaluate("!!document.querySelector('#assist-hub-mode')"), false);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main .tabs a')].map(a => a.textContent.trim())"), ['ホーム', 'ナレッジ改善', '効果レポート']);
    assert.equal(await evaluate("!!document.querySelector('#main .tabs a[href=\"#assist?view=shadow\"]')"), false);
    assert.equal(await evaluate("!!document.querySelector('#main .tabs a[href=\"#assist?view=gaps\"]')"), true);
  });
});

async function draflowNotice(s, ticketId, body, createdAt = new Date().toISOString(), author = 'agent') {
  const id = crypto.randomUUID();
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    id, author, crypto.randomUUID(), 'draflow.run', ticketId, 'draflow-notice-test',
    crypto.randomUUID(), createdAt, JSON.stringify({ operation: 'notice', status: 'done' }),
  ).run();
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'public',?,?)`).bind(id, ticketId, author, body, createdAt).run();
  return id;
}

test('active auditor grant blocks the copilot API and policy quote queries', async (t) => {
  const s = await standardSite(t);
  const [admin, agent] = await Promise.all([s.login('admin'), s.login('agent')]);
  const policy = await publishPolicy(s, admin, agent, 'AUD-001', '監査確認規程',
    '第1条（監査確認）\nAuditorPolicyWord の規程本文です。');
  const ticket = await insertStandardTicket(s, {
    title: 'AuditorPolicyWord の相談', description: 'AuditorPolicyWord について確認したいです。', category: 'other',
  });
  const before = await ok(await s.call('tickets/' + ticket + '/copilot', agent));
  assert.ok(before.policies.some((item) => item.id === policy));
  const grant = await s.call('governance/auditors', admin, { userId: 'agent', reason: 'コパイロット監査試験' });
  assert.ok(grant.status === 200 || grant.status === 201, String(grant.status));
  assert.equal((await s.call('tickets/' + ticket + '/copilot', agent)).status, 403);
});

test('similar resolved tickets re-authorize per SQL and exclude Draflow notices', async (t) => {
  const s = await standardSite(t);
  const agent = await s.login('agent');
  const now = new Date().toISOString();
  const current = await insertStandardTicket(s, {
    title: 'NoticerX の同期エラー', description: 'エラーが出ます。', category: 'network',
  });
  await draflowNotice(s, current, 'Draflow通知: 状況を確認中です。', now);
  const resolvedHuman = await insertStandardTicket(s, {
    title: 'NoticerX 同期エラーの解決', description: 'NoticerX の同期エラーを解決しました。',
    category: 'network', status: 'resolved', resolvedAt: now,
  });
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'public',?,?)`).bind(crypto.randomUUID(), resolvedHuman, 'agent',
    '担当者が対応した解決手順です。', new Date(Date.now() - 5000).toISOString()).run();
  await draflowNotice(s, resolvedHuman, 'Draflow自動案内: 解決しました。', now);
  const resolvedOnlyNotice = await insertStandardTicket(s, {
    title: 'NoticerX 同期エラーの通知のみ', description: 'NoticerX の同期エラー通知のみです。',
    category: 'network', status: 'resolved', resolvedAt: now,
  });
  await draflowNotice(s, resolvedOnlyNotice, 'Draflowだけの自動案内です。', now);

  const first = await ok(await s.call('tickets/' + current + '/copilot', agent));
  assert.ok(first.questions.length > 0, 'Draflow notice must not suppress clarifying questions');
  const human = first.similarTickets.find((item) => item.id === resolvedHuman);
  assert.ok(human, 'matching resolved ticket is returned');
  assert.equal(human.resolutionExcerpt, '担当者が対応した解決手順です。');
  for (const item of first.similarTickets) assert.equal(item.resolutionExcerpt.includes('Draflow'), false);
  const noticeOnly = first.similarTickets.find((item) => item.id === resolvedOnlyNotice);
  if (noticeOnly) assert.equal(noticeOnly.resolutionExcerpt, '');

  await s.db.prepare("UPDATE tickets SET group_id='platform' WHERE id=?").bind(resolvedHuman).run();
  const after = await ok(await s.call('tickets/' + current + '/copilot', agent));
  assert.equal(after.similarTickets.some((item) => item.id === resolvedHuman), false);
  assert.equal(JSON.stringify(after).includes('担当者が対応した解決手順です。'), false);
});

test('copilot verifies policy body hashes before quoting tampered clauses', async (t) => {
  const s = await standardSite(t);
  const [admin, agent] = await Promise.all([s.login('admin'), s.login('agent')]);
  const tampered = await publishPolicy(s, admin, agent, 'TMP-001', '改ざん候補規程',
    '第1条（改ざん）\nTamperPolicyWord の条文です。');
  const valid = await publishPolicy(s, admin, agent, 'TMP-002', '正常規程',
    '第1条（正常）\nTamperPolicyWord の正常な条文です。');
  const ticket = await insertStandardTicket(s, {
    title: 'TamperPolicyWord の相談', description: 'TamperPolicyWord の適用を確認したいです。', category: 'other',
  });
  const before = await ok(await s.call('tickets/' + ticket + '/copilot', agent));
  assert.deepEqual(before.policies.map((item) => item.id).sort(), [tampered, valid].sort());
  await s.db.prepare('UPDATE policy_versions SET body=? WHERE id=?')
    .bind('第1条（改ざん）\nTamperPolicyWord を改ざんしました。', tampered).run();
  const after = await ok(await s.call('tickets/' + ticket + '/copilot', agent));
  assert.equal(after.policies.some((item) => item.id === tampered), false);
  assert.equal(after.policies.some((item) => item.id === valid), true);
  assert.ok(after.policies.every((item) => !item.quote.includes('改ざんしました')));
});

test('stopped article citations are rejected with 409 unless the original idempotency receipt replays', async (t) => {
  const s = await standardSite(t);
  const [admin, agent] = await Promise.all([s.login('admin'), s.login('agent')]);
  const policy = await publishPolicy(s, admin, agent, 'STP-001', '停止確認規程',
    '第1条（停止確認）\nStopCitePolicyWord の規定です。');
  const article = await publishArticle(s, admin, {
    title: 'StopCitePolicyWord の確認手順', body: '停止検証用の本文です。',
  });
  const ticket = await insertStandardTicket(s, {
    title: 'StopCitePolicyWord の相談', description: 'StopCitePolicyWord について教えてください。', category: 'other',
  });
  const before = await ok(await s.call('tickets/' + ticket + '/copilot', agent));
  assert.ok(before.articles.some((item) => item.id === article));
  const key = crypto.randomUUID();
  const payload = { visibility: 'public', body: '引用記事を停止する前の公開返信です。', articleId: article, articleVersion: 1 };
  const first = await s.call('tickets/' + ticket + '/replies', agent, payload, 'POST', key);
  assert.equal(first.status, 201);
  const firstData = await first.json();
  const reply = await s.db.prepare('SELECT id,article_id,article_version FROM replies WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1')
    .bind(ticket).first();
  assert.equal(reply.article_id, article);

  await s.db.prepare(`INSERT INTO policy_reply_stops(article_id,version,policy_id,reason,stopped_at)
    VALUES (?,1,?,'limit',?)`).bind(article, policy, new Date().toISOString()).run();
  const replay = await s.call('tickets/' + ticket + '/replies', agent, payload, 'POST', key);
  assert.ok([200, 201].includes(replay.status), String(replay.status));
  const replayData = await replay.json();
  assert.equal(replayData.replay, true);
  assert.equal(replayData.operationId, firstData.operationId);
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id=?').bind(ticket).first('n'), 1);
  assert.deepEqual(await s.db.prepare('SELECT id FROM replies WHERE ticket_id=?').bind(ticket).first('id'), reply.id);

  const stopped = await s.call('tickets/' + ticket + '/replies', agent, {
    visibility: 'public', body: '停止した記事を新しい操作で引用します。', articleId: article, articleVersion: 1,
  });
  assert.equal(stopped.status, 409);
  const body = await stopped.json();
  assert.equal(body.code, 'CONFLICT');
  assert.match(body.message, /規程との整合性確認/);
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id=?').bind(ticket).first('n'), 1);
  const after = await ok(await s.call('tickets/' + ticket + '/copilot', agent));
  assert.equal(after.articles.some((item) => item.id === article), false);
});

test('Chrome: reply insertion refuses pinned, private, oversized and overflowing drafts without mutating', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const [admin] = await Promise.all([s.login('admin')]);
  const normalTitle = 'SafeInsertX の確認手順';
  const longTitle = 'SafeInsertX の長い手順 SafeInsertLong';
  await publishArticle(s, admin, { title: normalTitle, body: '再起動してから確認します。' });
  await publishArticle(s, admin, { title: longTitle, body: 'SafeInsertX ' + 'あ'.repeat(8100) });
  const ticket = await insertStandardTicket(s, {
    title: 'SafeInsertX の起動エラー', description: '朝から起動できず、エラーが表示されます。', category: 'software',
  });
  await browser(t, async ({ evaluate, until }) => {
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"agent\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"agent\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#reports\"]')");
    await evaluate("location.hash='#ticket/" + ticket + "'");
    await until("!!document.querySelector('[data-ticket-copilot]:not([hidden]) .copilot-card')");
    const clickArticle = async (title) => evaluate(`(() => {
      const item=[...document.querySelectorAll('.copilot-item')].find(el=>el.innerText.includes(${JSON.stringify(title)}));
      item.querySelector('[data-copilot-insert-article]').click();
    })()`);
    const clickQuestion = async () => evaluate("document.querySelector('[data-copilot-insert-question]').click()");
    const state = () => evaluate(`(() => { const f=document.querySelector('#reply');
      return { body:f.elements.body.value, citation:f.elements.citation.value, assistId:f.dataset.assistId ?? null,
        privateChecked:f.querySelector('input[name="visibility"][value="private"]').checked }; })()`);

    await clickArticle('SafeInsertLong');
    await sleep(100);
    assert.deepEqual(await state(), { body: '', citation: '', assistId: null, privateChecked: false });

    await evaluate(`(() => { const f=document.querySelector('#reply');
      f.dataset.assistId='pinned-assist'; f.elements.body.value='   '; f.elements.citation.value=''; })()`);
    await clickArticle(normalTitle);
    await sleep(100);
    assert.equal((await state()).body, '   ');
    assert.equal((await state()).citation, '');
    assert.equal((await state()).assistId, 'pinned-assist');
    await clickQuestion();
    await sleep(100);
    assert.equal((await state()).body, '   ');
    assert.equal((await state()).assistId, 'pinned-assist');

    await evaluate(`(() => { const f=document.querySelector('#reply');
      delete f.dataset.assistId; f.elements.body.value='内部メモ'; f.elements.citation.value='';
      f.querySelector('input[name="visibility"][value="private"]').checked=true; })()`);
    await clickQuestion();
    await sleep(100);
    assert.equal((await state()).body, '内部メモ');
    assert.equal((await state()).privateChecked, true);

    await evaluate(`(() => { const f=document.querySelector('#reply');
      f.querySelector('input[name="visibility"][value="public"]').checked=true;
      f.elements.body.value='あ'.repeat(8000); })()`);
    await clickQuestion();
    await sleep(100);
    const overflow = await state();
    assert.equal(overflow.body.length, 8000);
    assert.equal(overflow.body, 'あ'.repeat(8000));
  });
});

test('Chrome: out-of-list copilot citation persists across lazy load and ticket re-render', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const admin = await s.login('admin');
  const articleBody = '引用を保持するための本文です。';
  const articleId = await publishArticle(s, admin, { title: 'CitePersistX の確認手順', body: articleBody });
  const ticket = await insertStandardTicket(s, {
    title: 'CitePersistX の同期エラー', description: 'エラーが出ます。', category: 'network',
  });
  await browser(t, async ({ evaluate, until }) => {
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"agent\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"agent\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#reports\"]')");
    await evaluate("location.hash='#ticket/" + ticket + "'");
    await until("!!document.querySelector('[data-ticket-copilot]:not([hidden]) .copilot-card')");
    await evaluate(`(() => {
      const item=[...document.querySelectorAll('.copilot-item')].find(el=>el.innerText.includes('CitePersistX の確認手順'));
      item.querySelector('[data-copilot-insert-article]').click();
    })()`);
    await until("document.querySelector('#reply textarea[name=\"body\"]').value.length > 0");
    assert.equal(await evaluate("document.querySelector('#reply [name=\"citation\"]').value"), articleId + ':1');
    await evaluate(`(() => {
      const original=window.fetch.bind(window);
      window.__citeArticlesLoaded=false;
      window.fetch=async (input, init) => {
        const url=typeof input==='string'?input:input.url;
        const response=await original(input, init);
        if (url.includes('/api/v1/articles')) {
          const data=await response.clone().json();
          data.articles=(data.articles??[]).filter(a=>a.id!==${JSON.stringify(articleId)});
          window.__citeArticlesLoaded=true;
          return new Response(JSON.stringify(data), {status:200, headers:{'content-type':'application/json'}});
        }
        return response;
      };
      document.querySelector('#reply [name="citation"]').dispatchEvent(new Event('focus'));
    })()`);
    await until("window.__citeArticlesLoaded === true");
    await sleep(150);
    const afterLoad = await evaluate(`(() => { const s=document.querySelector('#reply [name="citation"]');
      return { value:s.value, text:s.selectedOptions[0]?.textContent ?? '' }; })()`);
    assert.equal(afterLoad.value, articleId + ':1');
    assert.match(afterLoad.text, /CitePersistX の確認手順/);

    await evaluate("location.hash='#home'");
    await until("location.hash==='#home' && !document.querySelector('#main').hasAttribute('aria-busy')");
    await evaluate("location.hash='#ticket/" + ticket + "'");
    await until("!!document.querySelector('#reply textarea[name=\"body\"]') && document.querySelector('#main h1')?.textContent.includes('CitePersistX')");
    const restored = await evaluate(`(() => { const f=document.querySelector('#reply'); const s=f.querySelector('[name="citation"]');
      return { body:f.elements.body.value, citation:s.value, text:s.selectedOptions[0]?.textContent ?? '' }; })()`);
    assert.equal(restored.body, articleBody);
    assert.equal(restored.citation, articleId + ':1');
    assert.match(restored.text, /CitePersistX の確認手順/);
  });
});

test('Chrome: active auditor hides copilot and #assist and AI operations reports', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const admin = await s.login('admin');
  const ticket = await insertStandardTicket(s, {
    title: '監査対象のチケット', description: '通常の問い合わせです。', category: 'other',
  });
  const grant = await s.call('governance/auditors', admin, { userId: 'admin', reason: 'コパイロット監査UI試験' });
  assert.ok(grant.status === 200 || grant.status === 201, String(grant.status));
  assert.equal((await s.call('tickets/' + ticket + '/copilot', admin)).status, 403);
  await browser(t, async ({ evaluate, until, cdp }) => {
    const requests = [];
    cdp.on('Network.requestWillBeSent', ({ request }) => requests.push(request.url));
    await cdp.send('Network.enable');
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#reports\"]')");
    await evaluate("location.hash='#ticket/" + ticket + "'");
    await until("!!document.querySelector('#reply')");
    await sleep(200);
    assert.equal(await evaluate("!!document.querySelector('[data-ticket-copilot],.ticket-copilot')"), false);
    assert.deepEqual(requests.filter((url) => /\/copilot/.test(url)), []);

    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && document.querySelector('#main h1')?.textContent==='権限がありません。'");
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-copilot],.assist-hub-card')"), false);

    await evaluate("location.hash='#reports'");
    await until("location.hash==='#reports' && !!document.querySelector('.reports-tabs')");
    assert.equal(await evaluate("!!document.querySelector('a.ai-hub-link')"), false);

    await evaluate("location.hash='#reports?view=shadow'");
    await until("location.hash==='#reports?view=shadow' && !!document.querySelector('.reports-tabs')");
    await sleep(150);
    assert.equal(await evaluate("!!document.querySelector('#shadow-mode')"), false);
    assert.equal(await evaluate("!!document.querySelector('.tabs a[href=\"#reports?view=shadow\"]')"), false);
    assert.deepEqual(requests.filter((url) => /\/api\/v1\/(reports\/(shadow|improvement|monitor|quality)|assist\/mode)/.test(url)), []);
  });
});

test('Chrome: #assist?tab=gaps preview and refresh actions work end-to-end', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  await seedGaps(s);
  await browser(t, async ({ evaluate, until }) => {
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"agent\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"agent\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#assist\"]')");
    await evaluate("document.querySelector('#nav a[href=\"#assist\"]').click()");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-copilot]')");
    await evaluate("location.hash='#assist?tab=gaps'");
    await until("location.hash==='#assist?view=gaps' && document.querySelectorAll('.gap-cases tbody tr').length===3");
    await evaluate("document.querySelector('.gap-cases [data-action=\"gap-preview\"]').click()");
    await until("!!document.querySelector('#dialog[open] #knowledge-assist')");
    assert.match(await evaluate("document.querySelector('#dialog[open]').innerText"), /RoomBoard/);
    await evaluate("document.querySelector('#dialog [data-action=\"close\"]')?.click()");
    await sleep(100);
    await evaluate("document.querySelector('[data-action=\"shadow-refresh\"]').click()");
    await until("location.hash==='#assist?view=gaps' && !document.querySelector('#main').hasAttribute('aria-busy') && document.querySelectorAll('.gap-cases tbody tr').length===3");
  });
});

test('copilot only cites current internal policies with allow_ai enabled', async (t) => {
  const s = await standardSite(t);
  const [admin, agent] = await Promise.all([s.login('admin'), s.login('agent')]);
  const disallowed = await publishPolicy(s, admin, agent, 'AIA-001', 'AI 不許可規程',
    '第1条（AI 不許可）\nAllowAiPolicyWord の不許可条文です。', { ai: false });
  const allowed = await publishPolicy(s, admin, agent, 'AIA-002', 'AI 許可規程',
    '第1条（AI 許可）\nAllowAiPolicyWord の許可条文です。', { ai: true });
  const ticket = await insertStandardTicket(s, {
    title: 'AllowAiPolicyWord の相談', description: 'AllowAiPolicyWord の適用を確認したいです。', category: 'other',
  });
  const data = await ok(await s.call('tickets/' + ticket + '/copilot', agent));
  assert.equal(data.policies.some((item) => item.id === disallowed), false);
  assert.equal(data.policies.some((item) => item.id === allowed), true);
});

test('Chrome: ?cite does not overwrite Copilot citation or explicit clear after re-render', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const admin = await s.login('admin');
  const articleA = await publishArticle(s, admin, { title: 'CiteUrlX A の手順', body: 'A の本文です。' });
  const articleB = await publishArticle(s, admin, { title: 'CiteUrlX B の手順', body: 'B の本文です。' });
  const ticket1 = await insertStandardTicket(s, {
    title: 'CiteUrlX のエラー', description: 'CiteUrlX のエラーが出ます。', category: 'network',
  });
  const ticket2 = await insertStandardTicket(s, {
    title: 'CiteUrlX の質問', description: 'CiteUrlX の質問です。', category: 'network',
  });
  const citeA = articleA + ':1';
  const citeB = articleB + ':1';
  await browser(t, async ({ evaluate, until, cdp }) => {
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"agent\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"agent\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#reports\"]')");
    await evaluate("location.hash='#tickets?id=" + ticket1 + "&cite=" + citeA + "'");
    await until("document.querySelector('#item-detail #reply [name=\"citation\"]')?.value===" + JSON.stringify(citeA)
      + " && !!document.querySelector('#item-detail [data-ticket-copilot] .copilot-card')");
    await evaluate(`(() => {
      const item=[...document.querySelectorAll('#item-detail .copilot-item')].find(el=>el.innerText.includes('CiteUrlX B の手順'));
      item.querySelector('[data-copilot-insert-article]').click();
    })()`);
    await until("document.querySelector('#item-detail #reply [name=\"citation\"]').value===" + JSON.stringify(citeB));
    const inserted = await evaluate(`(() => { const f=document.querySelector('#item-detail #reply');
      return { body:f.elements.body.value, citation:f.elements.citation.value,
        touched:f.elements.citation.dataset.citationTouched ?? null }; })()`);
    assert.equal(inserted.body, 'B の本文です。');
    assert.equal(inserted.citation, citeB);
    assert.equal(inserted.touched, '1');

    await evaluate("location.hash='#home'");
    await until("location.hash==='#home' && !document.querySelector('#main').hasAttribute('aria-busy')");
    await evaluate("location.hash='#tickets?id=" + ticket1 + "&cite=" + citeA + "'");
    await until("document.querySelector('#item-detail #reply [name=\"citation\"]')?.value===" + JSON.stringify(citeB));
    await evaluate("document.querySelector('#item-detail #reply [name=\"citation\"]').dispatchEvent(new Event('focus'))");
    await sleep(150);
    const restored = await evaluate(`(() => { const f=document.querySelector('#item-detail #reply');
      return { body:f.elements.body.value, citation:f.elements.citation.value }; })()`);
    assert.equal(restored.body, 'B の本文です。');
    assert.equal(restored.citation, citeB);

    await cdp.send('Page.navigate', { url: s.origin + '/?clear=1#tickets?id=' + ticket2 + '&cite=' + citeA });
    await until("document.querySelector('#item-detail #reply [name=\"citation\"]')?.value===" + JSON.stringify(citeA));
    await evaluate(`(() => {
      const select=document.querySelector('#item-detail #reply [name="citation"]');
      select.value=''; select.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await sleep(100);
    assert.equal(await evaluate("document.querySelector('#item-detail #reply [name=\"citation\"]').value"), '');
    await evaluate("location.hash='#home'");
    await until("location.hash==='#home' && !document.querySelector('#main').hasAttribute('aria-busy')");
    await evaluate("location.hash='#tickets?id=" + ticket2 + "&cite=" + citeA + "'");
    await until("!!document.querySelector('#item-detail #reply [name=\"citation\"]')");
    await evaluate("document.querySelector('#item-detail #reply [name=\"citation\"]').dispatchEvent(new Event('focus'))");
    await sleep(150);
    assert.equal(await evaluate("document.querySelector('#item-detail #reply [name=\"citation\"]').value"), '');
  });
});

test('Chrome: auditor status granted mid-session blocks #assist and refreshes navigation', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const admin = await s.login('admin');
  await browser(t, async ({ evaluate, until }) => {
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"agent\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"agent\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#assist\"]')");
    const grant = await s.call('governance/auditors', admin, { userId: 'agent', reason: 'セッション中監査付与' });
    assert.ok(grant.status === 200 || grant.status === 201, String(grant.status));
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && document.querySelector('#main h1')?.textContent==='権限がありません。'");
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-copilot],.assist-hub-card')"), false);
    await until("!document.querySelector('#nav a[href=\"#assist\"]')");
  });
});

test('Chrome: failed governance status hides #assist navigation fail-closed', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  await browser(t, async ({ evaluate, until, cdp }) => {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const real = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === 'string' ? input : input.url;
          if (url.includes('/api/v1/governance/status')) {
            return Promise.resolve(new Response(JSON.stringify({ message: 'failure' }),
              { status: 500, headers: { 'content-type': 'application/json' } }));
          }
          return real(input, init);
        };
      })();`,
    });
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"agent\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"agent\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#reports\"]')");
    assert.equal(await evaluate("!!document.querySelector('#nav a[href=\"#assist\"]')"), false);
  });
});

test('Chrome: AI Operations hub shows effective inactive status then updates after enabling local auto-reply', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const admin = await s.login('admin');
  await browser(t, async ({ evaluate, until }) => {
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#assist\"]')");
    await evaluate("document.querySelector('#nav a[href=\"#assist\"]').click()");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-automation]')");
    const card = () => evaluate("document.querySelector('[data-assist-hub-automation]').innerText");
    const initial = await card();
    assert.match(initial, /未設定/);
    assert.match(initial, /自動返信・自動転送が設定されていないため、AI は依頼者への返信・転送を行いません。/);
    assert.match(initial, /有効にするには自動返信・自動転送の設定を行ってください。/);
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-automation] [data-assist-hub-status]').dataset.assistHubStatus"), 'inactive');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-automation] [data-assist-hub-status]').className"), 'badge rejected');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-inactive]').getAttribute('role')"), 'note');
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-inactive] a[href=\"#assist?view=reply\"]')"), true);
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-reply]').textContent"), '停止（off）（承認記事 0 件）');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-routing]').textContent"), '停止（off）（転送先 0 件）');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-quota]').textContent"), '0 / 20');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-mode]').textContent"), '未設定');

    const articleId = await publishArticle(s, admin, {
      title: 'Marktest WidgetMark 同期の確認手順', body: '## 見出し\n\n- 手順1\n- **手順2**',
    });
    const current = await ok(await s.call('assist/auto-reply', admin));
    const saved = await ok(await s.call('assist/auto-reply', admin, {
      version: current.version, provider: 'local',
      articles: [{ id: articleId, version: 1, keyword: 'WidgetMark' }],
    }, 'PUT'));
    assert.equal(saved.provider, 'local');
    assert.equal(saved.candidates.find(a => a.id === articleId).body, '手順1\n手順2');

    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-status]')?.dataset.assistHubStatus === 'active'");
    const active = await card();
    assert.doesNotMatch(active, /未設定/);
    assert.match(active, /全対象/);
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').className"), 'badge resolved');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').textContent"), '全対象');
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-inactive]')"), false);
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-reply]').textContent"), 'ローカル（社内検索）（承認記事 1 件）');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-routing]').textContent"), '停止（off）（転送先 0 件）');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-mode]').textContent"), '全対象');
  });
});

test('Chrome: AI Operations hub reflects limited-scope mismatch, policy grants, shadow and automatic stop', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const [admin, agent] = await Promise.all([s.login('admin'), s.login('agent')]);
  const articleId = await publishArticle(s, admin, {
    title: 'EffectiveStateAlpha 手順', body: '再起動して確認します。',
  });
  const initialPolicy = await ok(await s.call('assist/auto-reply', admin));
  const enabled = await ok(await s.call('assist/auto-reply', admin, {
    version: initialPolicy.version, provider: 'local',
    articles: [{ id: articleId, version: 1, keyword: 'EffectiveStateAlpha' }],
  }, 'PUT'));
  assert.equal(enabled.provider, 'local');
  const now = new Date().toISOString();
  await s.db.prepare('INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (2,?,?,?)').bind(
    'normal',
    JSON.stringify([{ id: 'limited-scope', category: 'other', kind: 'incident', action: 'answer', target: articleId, revision: 1, policy: 1, since: 2 }]),
    now,
  ).run();

  await browser(t, async ({ evaluate, until }) => {
    const status = () => evaluate("document.querySelector('[data-assist-hub-status]')?.dataset.assistHubStatus ?? ''");
    const refresh = async (expected) => {
      await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
      await until(`document.querySelector('[data-assist-hub-status]')?.dataset.assistHubStatus === '${expected}'`);
    };
    await evaluate("location.href='" + s.origin + "'");
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#assist\"]')");
    await evaluate("document.querySelector('#nav a[href=\"#assist\"]').click()");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-automation]')");

    assert.equal(await status(), 'inactive');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').className"), 'badge rejected');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').textContent"), '動作なし');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-mode]').textContent"), '動作なし');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-reply]').textContent"), 'ローカル（社内検索）（承認記事 1 件） · 現在未適用');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-policy-reply]').textContent"), '停止');
    assert.match(await evaluate("document.querySelector('[data-assist-hub-inactive]').innerText"), /限定運用の承認範囲に一致しないため動作していません/);
    assert.match(await evaluate("document.querySelector('[data-assist-hub-inactive]').innerText"), /観測のみに切り替え/);

    const off = await ok(await s.call('assist/auto-reply', admin, {
      version: enabled.version, provider: 'off', articles: enabled.articles,
    }, 'PUT'));
    assert.equal(off.provider, 'off');
    const policyId = await publishPolicy(s, admin, agent, 'UX4-001', '撮影器具規程',
      '第11条（返納場所）\nビデオカメラの返納場所は映像室とする。', { reply: true });
    const detail = await ok(await s.call('policies/' + policyId, admin));
    const grant = detail.grants.find((item) => item.ordinal === 1);
    assert.ok(grant);
    assert.equal(grant.enabled, false);
    await ok(await s.call('policies/' + policyId + '/auto-reply', admin, {
      sha: detail.body_sha256, seq: grant.seq, ordinal: 1, enabled: true,
    }));
    await ok(await s.call('assist/mode', admin, { version: 2, mode: 'normal' }, 'PUT'));
    await refresh('active');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').className"), 'badge resolved');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').textContent"), '全対象');
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-inactive]')"), false);
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-policy-reply]').textContent"), '有効');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-reply]').textContent"), '停止（off）（承認記事 1 件）');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-routing]').textContent"), '停止（off）（転送先 0 件）');

    const reply = await ok(await s.call('assist/auto-reply', admin));
    const local = await ok(await s.call('assist/auto-reply', admin, {
      version: reply.version, provider: 'local', articles: enabled.articles,
    }, 'PUT'));
    assert.equal(local.provider, 'local');
    await ok(await s.call('assist/mode', admin, { version: 3, mode: 'shadow' }, 'PUT'));
    await refresh('shadow');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').className"), 'badge pending');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').textContent"), '観測のみ');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-mode]').textContent"), '観測のみ');
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-inactive]')"), false);
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-reply]').textContent"), 'ローカル（社内検索）（承認記事 1 件）');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-policy-reply]').textContent"), '停止');

    const ticket = await insertStandardTicket(s, {
      title: '有効状態の確認', description: '画面確認用です。', category: 'other',
    });
    await s.db.batch([
      s.db.prepare(`INSERT INTO assist_watch_cases
        (ticket_id,grant_key,mode_version,action,target,revision,category,kind,acted_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).bind(ticket, 'limited-scope', 2, 'answer', articleId, 1, 'other', 'incident', now),
      s.db.prepare(`INSERT INTO assist_watch_stops(version,ticket_id,reason,affected,denominator,stopped_at)
        VALUES (?,?,?,?,?,?)`).bind(5, ticket, 'unresolved', 1, 2, now),
    ]);
    const stoppedMode = await ok(await s.call('assist/mode', admin));
    assert.equal(stoppedMode.needsApproval, 1);
    await refresh('stopped');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').className"), 'badge rejected');
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-status]').textContent"), '自動停止中');
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-stop]')"), true);
    assert.equal(await evaluate("!!document.querySelector('[data-assist-hub-inactive]')"), false);
  });
});

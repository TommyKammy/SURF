// Extend the report demo through normal Web actions. Select the cases from
// the same review list a support team uses, independently of ticket numbers.
import { seedAssistReport } from './assist-report-fixture.mjs';

export async function seedAssistKnowledge(origin) {
  await seedAssistReport(origin);
  let cookie = '';
  async function api(path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(origin + '/api/v1/' + path, {
      method, body: JSON.stringify(body),
      headers: { cookie, origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    });
    if (!response.ok) throw new Error('Knowledge demo setup failed at ' + path + ' HTTP ' + response.status);
    if (path === 'local/login') cookie = response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }

  async function resolve(handling, body) {
    const { review } = await api('reports/assist');
    const matches = review.filter(row => row.current && row.handling === handling);
    if (matches.length !== 1) throw new Error('Expected one current ' + handling + ' case');
    const { ticketId } = matches[0];
    const path = 'tickets/' + ticketId;
    await api(path + '/replies', { visibility: 'public', body });
    // A later internal note is never part of the reusable resolution.
    await api(path + '/replies', { visibility: 'private', body: '内部メモ：次の定例会で担当者に共有予定。' });
    const { ticket } = await api(path);
    await api(path, {
      version: ticket.version, category: ticket.category, impact: ticket.impact, urgency: ticket.urgency,
      groupId: ticket.group_id, assigneeId: ticket.assignee_id, status: 'resolved', tags: '',
    }, 'PATCH');
    return ticketId;
  }

  await api('local/login', { persona: 'agent' });
  const helpdeskId = await resolve('helpdesk',
    '両面印刷が選べない場合は「用紙の種類」を「普通紙」に戻します。印刷設定を開き直し、両面印刷が選べることを確認してください。');
  const reopenedId = await resolve('reopened',
    '横向きの資料を左右にめくる場合は「短辺とじ」を選びます。最初の2ページを試し刷りし、表裏の上下がそろうことを確認します。');
  await api('local/logout', {});
  await api('local/login', { persona: 'platform-agent' });
  const platformId = await resolve('transferred',
    '予定表の開始曜日が元に戻る場合は、ブラウザー版の Outlook でも同じ曜日を指定して保存します。予定表を読み込み直して表示を確認します。');
  await api('local/logout', {});
  return { helpdeskId, reopenedId, platformId };
}

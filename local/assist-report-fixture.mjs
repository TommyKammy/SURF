// Set up a disposable Worker using its actual Web operations. No direct writes.
import { setTimeout as wait } from 'node:timers/promises';

async function publish(api, keyword, title, body, previous) {
  const { targetId } = await api(previous ? 'articles/' + previous.id : 'articles', {
    title, body, category: 'IT/業務ツール', publication: 'publish', visibility: 'company', version: previous?.version,
  }, previous ? 'PATCH' : 'POST');
  return { id: targetId, version: (previous?.version ?? 0) + 1, keyword };
}

async function examples(api, totals, article, cases) {
  for (const [kind, expected, title, description] of cases) {
    const { targetId } = await api('tickets', {
      title, description, kind, category: article.keyword === '複合機' ? 'device' : 'software',
      impact: 1, urgency: 1, autoReply: 'local',
    });
    const path = 'tickets/' + targetId;
    let data = await api(path);
    for (let i = 0; i < 100 && data.ticket.auto_reply_pending; i++) {
      await wait(40);
      data = await api(path);
    }
    const { ticket, replies } = data;
    const reply = replies[0];
    if (!ticket.assist_followup?.canRespond || !reply?.auto_reply ||
      reply.citation?.articleId !== article.id || reply.citation.version !== article.version) {
      throw new Error('Expected an automatic reply using the approved version for ' + title);
    }
    if (expected === 'unconfirmed') {
      totals.pendingId = targetId;
    } else {
      const resolved = expected === 'resolved' || expected === 'reopened';
      const { ticket: updated } = await api(path + '/assist/outcome', {
        version: ticket.version, replyId: reply.id, outcome: resolved ? 'resolved' : 'unresolved',
      });
      if (updated.assist_followup.handling !== (resolved ? 'resolved' : expected)) {
        throw new Error('Unexpected handling for ' + title);
      }
      if (expected === 'reopened') await api(path + '/resolution', { version: updated.version, action: 'reopen' });
    }
    totals[expected]++;
  }
}

export async function seedAssistReport(origin) {
  const totals = { resolved: 0, reopened: 0, transferred: 0, helpdesk: 0, unconfirmed: 0 };
  let cookie = '';
  async function api(path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(origin + '/api/v1/' + path, {
      method, body: JSON.stringify(body),
      headers: { cookie, origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    });
    if (!response.ok) throw new Error('Report demo setup failed at ' + path + ' HTTP ' + response.status);
    if (path === 'local/login') cookie = response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }

  await api('local/login', { persona: 'admin' });
  await api('assist/escalation', {
    version: 1, provider: 'local', followUp: true, routes: [{ groupId: 'platform', keywords: ['Teams', 'Outlook'] }],
  }, 'PUT');
  const teams = await publish(api, 'Teams', 'Teams でマイクを切り替える',
    '会議中に「その他」から「オーディオの設定」を開きます。\n「マイク」で使いたい機器を選びます。');
  await api('assist/auto-reply', { version: 1, provider: 'local', articles: [teams] }, 'PUT');
  await api('local/login', { persona: 'requester' });
  await examples(api, totals, teams, [
    ['request', 'resolved', 'Teams で外付けマイクを使いたい', '次の会議で使う機器の選び方を教えてください。'],
    ['incident', 'transferred', 'Teams でマイクが反応しません', 'ヘッドセットに替えてから声が相手に届きません。'],
    ['incident', 'transferred', 'Teams のマイクが勝手に切り替わります', '会議中に内蔵の機器に戻ってしまいます。'],
    ['incident', 'reopened', 'Teams でマイクの音が途切れます', '会議の途中から声が聞こえなくなるようです。'],
  ]);

  // Preserve both versions so the team can compare outcomes after an edit.
  await api('local/login', { persona: 'admin' });
  const revised = await publish(api, 'Teams', 'Teams でマイクを選び、音声を確かめる',
    '会議に入る前に「オーディオの設定」を開きます。\n「マイク」で使いたい機器を選びます。\n声に合わせて入力メーターが動くことを確かめてください。', teams);
  const calendar = await publish(api, 'Outlook', 'Outlook の予定表で週の開始曜日を変える',
    '「設定」から「予定表」の「表示」を開きます。\n「週の最初の曜日」で希望の曜日を選び、保存します。');
  const printer = await publish(api, '複合機', '複合機で両面印刷するには',
    '印刷画面で複合機を選び、「印刷設定」を開きます。\n「両面印刷」を選び、用紙の向きに合わせてとじ方を指定します。');
  await api('assist/auto-reply', { version: 2, provider: 'local', articles: [revised, calendar, printer] }, 'PUT');
  await api('local/login', { persona: 'requester' });
  await examples(api, totals, calendar, [
    ['request', 'resolved', 'Outlook の予定表を月曜始まりにしたい', '週の始まりを変更する場所が知りたいです。'],
    ['request', 'resolved', 'Outlook の予定表を日曜始まりに戻したい', '曜日の並びをカレンダーと揃えたいです。'],
    ['request', 'resolved', 'Outlook の予定表で週の開始曜日を変えたい', '当番表と同じ並びにしたいです。'],
    ['incident', 'resolved', 'Outlook の予定表の曜日がずれています', '端末を替えてから週の左端が日曜日になりました。'],
    ['incident', 'transferred', 'Outlook の予定表で開始曜日が戻ってしまう', '翌朝に開くと日曜始まりに戻ります。'],
  ]);
  await examples(api, totals, printer, [
    ['request', 'resolved', '複合機で資料を両面印刷したい', '縦の資料を長辺でとじる方法を知りたいです。'],
    ['incident', 'helpdesk', '複合機の両面印刷を選べません', '印刷画面に両面の項目が見つかりません。'],
    ['incident', 'reopened', '複合機で両面印刷すると裏が逆さになります', '横向きの資料で裏面だけ向きが逆になります。'],
  ]);
  await examples(api, totals, revised, [
    ['request', 'resolved', 'Teams の会議前にマイクの音声を確かめたい', '入室前に声が入るか調べる方法を知りたいです。'],
    ['request', 'resolved', 'Teams のマイクをヘッドセットに変えたい', '内蔵の機器から切り替える手順を教えてください。'],
    ['incident', 'resolved', 'Teams のマイクが声を拾いません', '相手の声は聞こえますが、こちらの声が届きません。'],
    ['request', 'unconfirmed', 'Teams で卓上マイクを選びたい', '会議前に卓上マイクから音が入るか確かめたいです。'],
  ]);
  await api('local/logout', {});
  return totals;
}

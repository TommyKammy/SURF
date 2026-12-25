// Dedicated developer-support demo. The default data directory, regular
// notification runner and production systems are never involved.
import { start } from './runtime.mjs';
import { assistConfig } from './assist-config.mjs';
import { fixture } from './assist-fixture.mjs';

const followup = process.argv.includes('--followup');
const assist = followup ? { enabled:false } : { ...assistConfig(), enabled: true };
const reply = followup || process.argv.includes('--reply');
const escalation = process.argv.includes('--escalation');
const port = Number(process.env.SURF_PORT ?? (followup ? 8801 : reply ? 8800 : escalation ? 8799 : 8798));
const { db, url, mf } = await start({ port, assist });
const origin = url.origin;
let cookie = '';
async function post(path, body, method = 'POST') {
  const res = await fetch(origin + '/api/v1/' + path, {
    method, headers: { cookie, origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('Demo setup failed at ' + path + ' HTTP ' + res.status);
  if (path === 'local/login') cookie = res.headers.get('set-cookie').split(';')[0];
  return res.json();
}
try {
  const { articles: [article], groups: [group], ...ticket } = fixture;
  await db.batch([
    db.prepare('INSERT INTO support_groups(id,name) VALUES(?,?)').bind(group.id, group.name),
    db.prepare("INSERT INTO memberships(user_id,group_id) VALUES('agent',?)").bind(group.id),
    db.prepare("UPDATE sla_category_routes SET group_id=? WHERE category='software'").bind(group.id),
    db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES(?,1,1)').bind(article.id),
    db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES(?,1,?,'IT/開発',?,'company','admin',?)`).bind(article.id, article.title, article.body, new Date().toISOString()),
  ]);
  if (escalation || reply) {
    await post('local/login', { persona:'admin' });
    await post('assist/escalation', { version:1, followUp:followup, provider:'local', routes:[
      { groupId:'platform', keywords:['VPN','DNS','ProxyGateway'] },
      { groupId:group.id, keywords:['ExpensePortal','LedgerBuild', ...(reply ? ['TypeScript'] : [])] },
    ] }, 'PUT');
    if (reply) {
      await post('assist/auto-reply', { version:1, provider:'local',
        articles:[{id:article.id, version:article.version, keyword:'TypeScript'}] }, 'PUT');
    }
    await post('local/logout', {});
  }
  await post('local/login', { persona:'requester' });
  if (!followup) console.log('外部AIを使うには、高橋 蓮でサインインし「AI 運用」→「外部AI」で承認してください。');
  console.log('SURF 開発サポート試験（合成データ専用・停止時に消去・起動時の外部送信なし）');
  if (followup) {
    const sample = { ...ticket, category:'other', impact:1, urgency:1, autoReply:'local' };
    const examples = [
      [ticket.title, 'incident', null],
      ['TypeScript TS2307 の初回セットアップ手順を教えてください', 'request', null],
      ['TypeScript の初回ビルドで TS2307 が出ます', 'incident', 'unresolved'],
      ['TypeScript の TS2307 について導入手順を知りたい', 'request', 'resolved'],
    ];
    for (const [title, kind, outcome] of examples) {
      const { targetId:id } = await post('tickets', { ...sample, title, kind });
      let job;
      for (let i=0; i<100; i++) {
        job = await db.prepare(`SELECT j.reply_id,t.version,t.number FROM assist_reply_jobs j
          JOIN tickets t ON t.id=j.ticket_id WHERE j.ticket_id=? AND j.state='answered'`).bind(id).first();
        if (job) break;
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      if (!job) throw new Error('Demo auto-reply missing for ' + title);
      if (outcome) {
        const result = await post('tickets/' + id + '/assist/outcome', { version:job.version, replyId:job.reply_id, outcome });
        const expected = outcome === 'resolved' ? 'resolved' : 'transferred';
        if (result.ticket.assist_followup.handling !== expected) throw new Error('Unexpected demo follow-up');
      }
      const label = !outcome ? '佐藤 美咲  解決確認待ち' :
        outcome === 'resolved' ? '佐藤 美咲  自己解決済み' : '青木 直樹  アプリ開発チームへ引き継ぎ済み';
      console.log(label, job.number, origin + '/#tickets?id=' + id);
    }
  } else if (reply) {
    const sample = { ...ticket, category:'other', impact:1, urgency:1, autoReply:'local' };
    const answered = await post('tickets', sample);
    const handoff = await post('tickets', { ...sample, title:'TypeScript の TS2307 が解決しない',
      description:'公開記事の手順を試しましたが同じエラーが続きます。担当者に調査をお願いします。' });
    console.log('自動一次返信の試験（ローカル判定）');
    console.log('佐藤 美咲  自動返信 ' + origin + '/#tickets?id=' + answered.targetId);
    console.log('青木 直樹  手順を試した後の自動移管 ' + origin + '/#tickets?id=' + handoff.targetId);
  } else {
    const externalAssist = ['openai','opencode-go'].filter(provider => !!assist[provider]);
    const result = await post('tickets', { ...ticket, impact:1, urgency:1, externalAssist });
    console.log('青木 直樹  TypeScript の回答案 ' + origin + '/#tickets?id=' + result.targetId);
  }
  if (escalation) {
    const base = { category:'other', impact:1, urgency:1 };
    const vpn = await post('tickets', { ...base, kind:'incident',
      title:'VPN の手順を試しましたが接続できません', description:'VPN の手順は確認済みです。' });
    const app = await post('tickets', { ...base, kind:'request',
      title:'ExpensePortal の申請履歴を確認したい', description:'ExpensePortal で申請一覧を開けません。' });
    console.log('自動移管の試験（ローカル判定）');
    console.log('杉山 遥  ' + origin + '/#tickets?id=' + vpn.targetId);
    console.log('青木 直樹  ' + origin + '/#tickets?id=' + app.targetId);
  }
  await post('local/logout', {});
} catch (error) {
  await mf.dispose();
  throw error;
}

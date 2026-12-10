// WORK_PLAN.md 段階0 の合成データ。HTTP/D1 ベンチとブラウザベンチで
// 同じ 1 万チケット・1 千記事を再生成するため、生成処理だけをここに置く。
export const TICKET_TARGET = 10_000;
export const ARTICLE_TARGET = 1_000;
export const INSERT_CHUNK = 100;
export const TICKET_BASE_TIME = Date.parse('2026-12-01T00:00:00.000Z');
export const ARTICLE_BASE_TIME = Date.parse('2026-11-01T00:00:00.000Z');

const categories = ['account', 'device', 'network', 'software', 'other'];
const statuses = ['open', 'pending', 'resolved', 'closed'];
const ticketTitle = (index) => `合成チケット ${String(index).padStart(5, '0')} ${index % 7 === 0 ? 'VPN 接続' : '業務端末'} の確認`;
export const ticketId = (index) => `c1000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
export const articleId = (index) => `b1000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const iso = (base, index) => new Date(base + index * 1000).toISOString();

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function count(db, table) {
  return (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n;
}

async function seedTickets(db, target) {
  const existing = await count(db, 'tickets');
  const needed = target - existing;
  assert(needed >= 0, `既存チケット ${existing} 件が目標 ${target} 件を超えています`);
  const insert = `INSERT INTO tickets
    (id, requester_id, title, description, category, impact, urgency, status, group_id,
     assignee_id, tags, created_at, updated_at, resolved_at, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  for (let offset = 0; offset < needed; offset += INSERT_CHUNK) {
    const statements = [];
    const end = Math.min(offset + INSERT_CHUNK, needed);
    for (let index = offset; index < end; index += 1) {
      const number = index + 1;
      const status = statuses[index % statuses.length];
      const group = index % 3 === 0 ? 'platform' : 'helpdesk';
      const updated = iso(TICKET_BASE_TIME, index);
      const resolved = status === 'resolved' || status === 'closed' ? updated : null;
      statements.push(db.prepare(insert).bind(
        ticketId(number),
        'requester',
        ticketTitle(number),
        `性能ベースライン用の合成チケットです。影響範囲 ${index % 5 + 1}、確認手順 ${number}。`,
        categories[index % categories.length],
        index % 3 + 1,
        (index * 2) % 3 + 1,
        status,
        group,
        group === 'platform' ? 'platform-agent' : 'agent',
        index % 10 === 0 ? 'VPN, 合成' : '合成',
        iso(TICKET_BASE_TIME, index),
        updated,
        resolved,
        index % 4 === 0 ? 'request' : 'incident',
      ));
    }
    await db.batch(statements);
  }
  const total = await count(db, 'tickets');
  assert(total === target, `チケット生成件数が ${total} 件で、目標 ${target} 件と一致しません`);
}

async function seedArticles(db, target) {
  const existing = await count(db, 'articles');
  const needed = target - existing;
  assert(needed >= 0, `既存記事 ${existing} 件が目標 ${target} 件を超えています`);
  const insertArticle = 'INSERT INTO articles (id, current_version, published_version) VALUES (?, 1, 1)';
  const insertVersion = `INSERT INTO article_versions
    (article_id, version, title, category, body, visibility, department, author_id, created_at)
    VALUES (?, 1, ?, ?, ?, 'company', NULL, 'admin', ?)`;
  for (let offset = 0; offset < needed; offset += INSERT_CHUNK) {
    const statements = [];
    const end = Math.min(offset + INSERT_CHUNK, needed);
    for (let index = offset; index < end; index += 1) {
      const number = index + 1;
      const vpn = index % 5 === 0;
      const title = `合成ナレッジ ${String(number).padStart(4, '0')} ${vpn ? 'VPN 接続手順' : 'アカウント手順'}`;
      const body = `${title}の合成本文です。${vpn
        ? '社外から VPN に接続する前に、多要素認証とクライアントの更新を確認します。'
        : 'アカウントの発行、変更、停止の順序を確認します。'} 手順番号 ${number}。`;
      statements.push(db.prepare(insertArticle).bind(articleId(number)));
      statements.push(db.prepare(insertVersion).bind(
        articleId(number), title, 'IT/ネットワーク', body, iso(ARTICLE_BASE_TIME, index),
      ));
    }
    await db.batch(statements);
  }
  const total = await count(db, 'articles');
  assert(total === target, `記事生成件数が ${total} 件で、目標 ${target} 件と一致しません`);
}

export async function seedSyntheticData(db, {
  tickets = TICKET_TARGET,
  articles = ARTICLE_TARGET,
} = {}) {
  await seedTickets(db, tickets);
  await seedArticles(db, articles);
  return { tickets: await count(db, 'tickets'), articles: await count(db, 'articles') };
}

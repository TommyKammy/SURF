import { defaultModels, type AssistProvider } from './assist-provider.js';
import type { Env } from './identity.js';

export type Provider = 'local' | AssistProvider;
export type Db = D1DatabaseSession;
export type Group = { id: string; name: string };
export type Ticket = {
  id: string; version: number; requester_id: string; group_id: string; category: string;
  title: string; description: string; kind: string; priority: number; eligible: number; structured?: number; assignee_id?: string | null;
  application?: string | null;
};
export type ReplySelection = { id: string; version: number; keywords: string[] };

// Stored settings can still contain legacy single-keyword selections. Convert
// every read to the current multi-keyword shape without rewriting history.
export function normalizeReplySelections(raw: unknown): ReplySelection[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value) => {
    if (!value || typeof value !== 'object') return [];
    const item = value as { id?: unknown; version?: unknown; keyword?: unknown; keywords?: unknown };
    if (typeof item.id !== 'string' || typeof item.version !== 'number'
      || !Number.isSafeInteger(item.version)) return [];
    const values = Array.isArray(item.keywords)
      ? item.keywords
      : typeof item.keyword === 'string' ? [item.keyword] : [];
    return [{
      id: item.id,
      version: item.version,
      keywords: values.filter((keyword): keyword is string => typeof keyword === 'string'),
    }];
  });
}
export const providers = ['openai','opencode-go'] as const;
export const models = { local: 'local-extractive-v2', ...defaultModels };
export const keyFor = (env: Env, provider: AssistProvider) =>
  (provider === 'openai' ? env.OPENAI_API_KEY : env.OPENCODE_GO_API_KEY)?.trim();

export function assistProviders(env: Env) {
  return providers.filter(p => !!keyFor(env, p));
}

export const eligible = `t.status='open' AND t.merged_into_id IS NULL AND t.parent_ticket_id IS NULL
  AND t.routing_source <> 'catalog' AND EXISTS (SELECT 1 FROM users req WHERE req.id=t.requester_id AND req.active=1)
  AND NOT EXISTS (SELECT 1 FROM outage_tickets ot WHERE ot.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.ticket_id=t.id)`;
export const latest = `s.rowid=(SELECT max(last.rowid) FROM ticket_assist_runs last WHERE last.ticket_id=t.id)`;

// A direct handoff has no automatic reply or outcome receipt to skip.
// Read the latest public update even if the conversation has been paginated.
export function exchangeFields(afterAnswer:boolean) {
  const filter = afterAnswer ? 'AND r.rowid>sent.rowid AND r.id IS NOT f.event_id' : '';
  const conversation = `FROM replies r WHERE r.ticket_id=t.id AND r.visibility='public' ${filter}
    AND r.author_id<>'surf-assist'
    AND NOT EXISTS (SELECT 1 FROM draflow_notice_replies n WHERE n.reply_id=r.id)`;
  return `'requesterReply',(SELECT substr(r.body,1,241) ${conversation}
      AND r.author_id=t.requester_id ORDER BY r.rowid DESC LIMIT 1),
    'lastSpeaker',(SELECT CASE WHEN r.author_id=t.requester_id THEN 'requester' ELSE 'staff' END
      ${conversation} ORDER BY r.rowid DESC LIMIT 1)`;
}

export function protectedReason(ticket: Ticket) {
  const text = (ticket.title + ' ' + ticket.description).normalize('NFKC');
  const ja = /[ぁ-んァ-ヶ一-龯]/.test(text);
  if (ticket.priority <= 2 || /全社|全員|複数人|広域|全拠点|everyone|all (?:users|employees)|company.wide|outage/i.test(text))
    return ja ? '優先度または影響範囲から、担当者による初動が必要です。' : 'Priority or affected scope requires immediate human review.';
  if (/不正|漏えい|漏洩|紛失|置き忘れ|盗難|(?:携帯|スマホ|端末|パソコン|PC|USB|社員証|カード).{0,8}(?:無くし|なくし|落とし)|\b(?:lost|stolen) (?:my |the |a )?(?:phone|laptop|device|badge)\b|フィッシング|マルウェア|乗っ取|身に覚え|権限|承認依頼|本人認証|多要素認証|二段階認証|認証コード|秘密鍵|アクセス(?:許可|申請)|アカウント.{0,12}(?:発行|作成|削除|停止)|本人確認|phishing|breach|malware|suspicious|privilege|grant access|request access|access request|admin rights|(?:create|delete|disable) an? account|\b(?:mfa|2fa|otp)\b|(?:passcode|token|authorization)\s*[:=]|password\s*(?:[:=]|is\b)|(?:パスワード|認証コード)\s*[:=：はが]|BEGIN [^-]*PRIVATE KEY|api.?key|secret|bearer\s|sk-[a-z0-9]{12}/i.test(text))
    return ja ? 'セキュリティや権限に関係するため、担当者が確認してください。' : 'Security or access issues require human verification.';
  return '';
}

export function caution(ticket: Ticket) {
  const reason = protectedReason(ticket);
  if (reason) return reason;
  const text = (ticket.title + ' ' + ticket.description).normalize('NFKC');
  const ja = /[ぁ-んァ-ヶ一-龯]/.test(text);
  if (/有人|人間|担当者に|担当者と|試し(?:た|まし)|(?:解決|改善)(?:しない|せず|しま(?:せん|したが))|手順通り|実施済|試行済|(?:導入|インストール|セットアップ)済|already (?:installed|set up)|human|live agent|already tried|still (?:fails|broken|not working)|didn.t work/i.test(text))
    return ja ? '有人対応の希望または試行済みの手順があります。' : 'The requester wants a person or has already tried the steps.';
  return '';
}

// All Web calls reserve against a single rolling cap in their own write.
const dayAgo = "strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours')";
export const quotaUsed = `((SELECT count(*) FROM ticket_assist_runs WHERE provider<>'local' AND created_at>=${dayAgo})
  + (SELECT count(*) FROM assist_routing_jobs WHERE consent IS NOT NULL AND started_at>=${dayAgo})
  + (SELECT count(*) FROM assist_reply_jobs WHERE provider<>'local' AND started_at>=${dayAgo})
  + (SELECT count(*) FROM assist_knowledge_runs WHERE provider<>'local' AND started_at>=${dayAgo}))`;
export const withinBudget = quotaUsed + ' < 20';

// An abstention is a comparison result too. Discard it if staff acted
// first or a mode switch invalidated a pending model decision.
export const keptOutcome = `CASE WHEN EXISTS (
  SELECT 1 FROM assist_shadow_cases c JOIN ticket_assist_runs s ON s.id=c.run_id
  WHERE c.run_id=job.run_id AND (c.human_event IS NOT NULL
    OR s.mode_version<>(SELECT max(version) FROM assist_modes)))
  THEN 'changed' ELSE ? END`;

// Shared by automated handoff and public reply, including their final writes.
// t is the live ticket and s its original, unreviewed recommendation.
export const untouchedTicket = `s.mode_version=(SELECT max(version) FROM assist_modes)
  AND t.version=s.ticket_version AND t.version=1 AND t.assignee_id IS NULL
  AND t.group_id='helpdesk' AND t.priority IN (3,4) AND t.routing_source IN ('request','category')
  AND s.state='ready' AND s.provider='local' AND ` + latest + ` AND ` + eligible + `
  AND EXISTS (SELECT 1 FROM support_groups source WHERE source.id=t.group_id AND source.active=1)
  AND NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM ticket_assist_reviews r WHERE r.run_id=s.id)
  AND NOT EXISTS (SELECT 1 FROM ticket_merges m WHERE m.target_ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.target_type='ticket' AND a.target_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM asset_tickets a WHERE a.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM changes c WHERE c.ticket_id=t.id)`;

export const untouched = 's.policy_ref IS NULL AND ' + untouchedTicket;

// Only a claimed final turn can extend the original 60-second window.
export const dialogueWindow = "d.started_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 minutes')";
export const unattended = untouched + ` AND (CASE WHEN EXISTS (
    SELECT 1 FROM assist_dialogs d WHERE d.run_id=s.id)
  THEN EXISTS (SELECT 1 FROM assist_dialogs d JOIN assist_reply_jobs ar ON ar.run_id=d.run_id
    WHERE d.run_id=s.id AND d.state='checking' AND ${dialogueWindow}
      AND ar.policy_version=(SELECT max(version) FROM assist_reply_policies))
  ELSE s.created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 seconds') END)`;

export function keywordIn(text: string, word: string) {
  const term = word.toLowerCase();
  // Short identifiers like DNS should not match "mydnsproxy".
  let index = text.indexOf(term);
  while (index !== -1) {
    const left = index && /[a-z0-9]/.test(term[0]) && /[a-z0-9]/.test(text[index-1]);
    const right = /[a-z0-9]$/.test(term) && /[a-z0-9]/.test(text[index+term.length] ?? '');
    if (!left && !right) return true;
    index = text.indexOf(term, index+1);
  }
  return false;
}

// Intake needs at least one grant for the ticket type. Reservation and the
// final write also require the exact approved article revision or destination.
// In all three queries s, p and t are the original run, policy and ticket.
// A direct reply grant does not authorize using clarification text for that article.
export const dialogueScope = `j.provider='local'
  AND EXISTS (SELECT 1 FROM assist_reply_policies jp WHERE jp.version=j.policy_version AND jp.provider='local')
  AND ((SELECT scopes FROM assist_modes WHERE version=s.mode_version) IS NULL
  OR EXISTS (SELECT 1 FROM assist_dialog_grants dg WHERE dg.version=s.mode_version
    AND dg.policy=j.policy_version AND dg.category=t.category AND dg.kind=t.kind))`;

export function inScope(action:'answer'|'transfer', exact=false) {
  const consent = action==='answer' && exact ? ` AND (json_extract(x.value,'$.dialogue')=1 OR NOT EXISTS
      (SELECT 1 FROM assist_dialogs d WHERE d.run_id=s.id))` : '';
  const target=action==='answer'
    ? " AND json_extract(x.value,'$.target')=a.id AND json_extract(x.value,'$.revision')=v.version"
    : " AND json_extract(x.value,'$.target')=g.id";
  return `EXISTS (SELECT 1 FROM assist_modes m WHERE m.version=s.mode_version AND m.mode<>'paused'
    AND p.provider='local'
    AND (m.scopes IS NULL OR EXISTS (SELECT 1 FROM json_each(m.scopes) x
      WHERE json_extract(x.value,'$.action')='${action}' AND json_extract(x.value,'$.policy')=p.version
        AND json_extract(x.value,'$.category')=t.category AND json_extract(x.value,'$.kind')=t.kind
        ${exact?target:''}${consent})))`;
}

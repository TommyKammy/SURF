import { checkReplies, notStopped, sameSnapshot } from './policy-reply.js';
import { assistPaused, metered } from './assist-usage.js';
import { externalApproved } from './assist-external.js';
import { inScope, dialogueScope, caution, keptOutcome, keyFor, keywordIn, models, normalizeReplySelections, unattended, withinBudget, type Db, type Provider, type ReplySelection, type Ticket } from './assist-common.js';
import { efforts, providerAdvice } from './assist-provider.js';
import { approvedText, restrictedText } from './assist-reply-policy.js';
import { samePublication, searchTerms, type AssistArticle } from './assist-search.js';
import { activeActor, staffTicket, statement, type Context } from './store.js';
import type { Env } from './identity.js';

type AutomaticTicket = Ticket & { run:string; dialogue:number; providerInput?:{title:string;description:string}; shadow:number; reply_provider:Provider|null; approvals:string|null };

export type ReplyReason =
  | 'matched'
  | 'priority_not_p4'
  | 'account_category'
  | 'restricted_reply'
  | 'protected_human'
  | 'category_route'
  | 'creation_rule'
  | 'policy_review'
  | 'policy_stopped'
  | 'article_not_found'
  | 'clarify_required'
  | 'keyword_mismatch'
  | 'multiple_keywords'
  | 'keyword_not_in_title'
  | 'top_article_mismatch'
  | 'other_title_term_missing'
  | 'error_code_mismatch'
  | 'competing_article'
  | 'excerpt_unavailable'
  | 'no_articles_selected';

type FailureReason = Exclude<ReplyReason, 'matched'>;
export type ReplyArticleRef = { id: string; version: number; title: string };
export type ReplyDecision =
  | { outcome:'reply'; reason:'matched'; article:AssistArticle; excerpt:string }
  | { outcome:'no_reply'; reason:FailureReason; related?: ReplyArticleRef };

// Require two independent title terms, including at least one selected keyword
// that would qualify on its own. Keywords on the same article are alternatives;
// a match on another article is ambiguity.
function strongMatchDecision(ticket: Ticket, approvals: ReplySelection[], article: AssistArticle): FailureReason | null {
  const title = ticket.title.normalize('NFKC').toLowerCase();
  const text = title + '\n' + ticket.description.normalize('NFKC').toLowerCase();
  const matched = approvals.map((item) => ({
    item,
    keywords: item.keywords.filter((keyword) => keywordIn(text, keyword)),
  })).filter((item) => item.keywords.length > 0);
  if (matched.length === 0) return 'keyword_mismatch';
  if (matched.length > 1) return 'multiple_keywords';
  const { item, keywords } = matched[0];
  if (item.id !== article.id || item.version !== article.version) return 'top_article_mismatch';
  const titleKeywords = keywords.filter((keyword) => keywordIn(title, keyword));
  if (titleKeywords.length === 0) return 'keyword_not_in_title';
  const headline = article.title.normalize('NFKC').toLowerCase();
  const terms = searchTerms(headline, false);
  const codes = terms.filter(term => /[a-z]/.test(term) && /\d/.test(term));
  if (codes.some(code => !keywordIn(title, code))) return 'error_code_mismatch';
  if (codes.length && (text.match(/\b[a-z]{1,12}[-_]?\d{3,}\b/g) ?? []).some(code => !codes.includes(code))) {
    return 'error_code_mismatch';
  }
  if (titleKeywords.some((keyword) => {
    const word = keyword.toLowerCase();
    return terms.some(term => !word.includes(term) && !term.includes(word)
      && !/^\d+$/.test(term) && keywordIn(title, term));
  })) return null;
  return 'other_title_term_missing';
}

function strongMatch(ticket: Ticket, approvals: ReplySelection[], article: AssistArticle) {
  return strongMatchDecision(ticket, approvals, article) === null;
}

export function restrictedReply(ticket:Ticket) {
  const text = ticket.title + '\n' + ticket.description;
  // Objections, corrected descriptions and requests to stop do not
  // authorize a new automatic answer, even with a literal code match.
  const objection = /では(?:ない|なく|ありません)|じゃ(?:ない|なく)|と(?:は)?異な|別の(?:問題|エラー)|解決済|返信(?:は)?(?:不要|しない)|自動返信.{0,10}(?:希望しな|不要)|\b(?:not|instead of|do not reply|already resolved|no reply|wrong error)\b/i;
  // A whole-document procedure may change data outside the requested
  // selection. Let a person check the scope before suggesting changes.
  const limitedScope = /選択(?:範囲|部分|した.{1,10})(?:のみ|だけ)|変更せず|\b(?:only (?:the )?selected|without (?:changing|modifying|affecting))\b/i;
  const normalized = text.normalize('NFKC');
  return restrictedText(text) || objection.test(normalized) || limitedScope.test(normalized) || ticket.description.length > 1600;
}

export function replyDecision(ticket:Ticket, approvals:string, local:{decision:string;articles:AssistArticle[]}): ReplyDecision {
  if (local.decision !== 'answer' || caution(ticket)) {
    if (caution(ticket)) return { outcome:'no_reply', reason:'protected_human' };
    return { outcome:'no_reply', reason:local.decision === 'clarify' ? 'clarify_required' : 'article_not_found' };
  }
  const text = ticket.title + '\n' + ticket.description;
  const [article] = local.articles;
  const excerpt = article && approvedText(article);
  // The ranked search is substring-based. "paper" may match PaperDesk,
  // but only a complete term in a second result makes it competing evidence.
  const terms = searchTerms(text, false);
  const competing = local.articles.slice(1).find(other => {
    const content = (other.title + '\n' + other.body).normalize('NFKC').toLowerCase();
    return terms.some(term => keywordIn(content, term));
  });
  if (!excerpt) {
    return {
      outcome:'no_reply',
      reason:article ? 'excerpt_unavailable' : 'article_not_found',
      ...(article ? { related: { id: article.id, version: article.version, title: article.title } } : {}),
    };
  }
  if (competing) {
    return {
      outcome:'no_reply',
      reason:'competing_article',
      related: { id: competing.id, version: competing.version, title: competing.title },
    };
  }
  const failure = strongMatchDecision(ticket, normalizeReplySelections(JSON.parse(approvals)), article);
  if (failure) {
    return {
      outcome:'no_reply',
      reason:failure,
      ...(failure === 'top_article_mismatch'
        ? { related: { id: article.id, version: article.version, title: article.title } }
        : {}),
    };
  }
  return { outcome:'reply', reason:'matched', article, excerpt };
}

export function supported(ticket:Ticket, approvals:string, local:{decision:string;articles:AssistArticle[]}) {
  const decision = replyDecision(ticket, approvals, local);
  return decision.outcome === 'reply' ? { article: decision.article, excerpt: decision.excerpt } : null;
}

async function ask(db:Db, ticket:AutomaticTicket, approvals:string) {
  const text = (ticket.title + '\n' + ticket.description).normalize('NFKC').toLowerCase();
  const known = normalizeReplySelections(JSON.parse(approvals))
    .some(item => item.keywords.some(keyword => keywordIn(text, keyword)));
  const result = await db.prepare(`INSERT INTO assist_dialogs(ticket_id,run_id,question,started_at)
    SELECT t.id,s.id,?,? FROM assist_reply_jobs j JOIN tickets t ON t.id=j.ticket_id
    JOIN ticket_assist_runs s ON s.id=j.run_id AND s.ticket_id=t.id
    JOIN assist_modes m ON m.version=s.mode_version
    WHERE j.run_id=? AND j.dialogue=1 AND j.state='pending' AND m.mode='normal' AND ${dialogueScope}
      AND j.policy_version=(SELECT max(version) FROM assist_reply_policies) AND (` + unattended + ')')
    .bind(known ? 'symptom' : 'service',new Date().toISOString(),ticket.run).run();
  return result.meta.changes > 0;
}

const jobs = ` FROM assist_reply_jobs j JOIN tickets t ON t.id=j.ticket_id
  JOIN ticket_assist_runs s ON s.id=j.run_id AND s.ticket_id=t.id
  JOIN assist_reply_policies p ON p.version=j.policy_version
  JOIN articles a ON a.id=s.article_id AND a.published_version=s.article_version
  JOIN article_versions v ON v.article_id=a.id AND v.version=s.article_version`;

// This predicate is evaluated before sending to a provider and again in
// the transaction that posts. No client or model supplies the reply text.
const allowed = `SELECT 1` + jobs + `
  WHERE j.run_id=? AND j.state=? AND p.provider=j.provider
    AND p.version=(SELECT max(version) FROM assist_reply_policies)
    AND ${inScope('answer',true)} AND t.priority=4 AND t.category<>'account' AND s.decision='answer'
    AND s.article_id=? AND s.article_version=? AND v.visibility='company'
    AND v.title=? AND v.body=? AND s.draft=? AND ${sameSnapshot} AND ${samePublication} AND ${notStopped}
    AND EXISTS (SELECT 1 FROM json_each(p.articles) item
      WHERE json_extract(item.value,'$.id')=a.id AND json_extract(item.value,'$.version')=v.version)
    AND NOT EXISTS (SELECT 1 FROM assist_routing_jobs h WHERE h.ticket_id=t.id AND h.state<>'pending')
    AND (` + unattended + ')';

async function finish(db: Db, run: string, outcome: string, failed = false) {
  await db.prepare(`UPDATE assist_reply_jobs AS job SET state=?,outcome=${keptOutcome},finished_at=?
    WHERE run_id=? AND state IN ('pending','running')`)
    .bind(failed ? 'failed' : 'kept', outcome, new Date().toISOString(), run).run();
}

// A ticket with no applicable answer may still follow its separately
// authorized escalation policy. A committed attempt consumes the automatic
// decision for this ticket, even on timeout, refusal, or changed context.
export async function replyAfterCreate(db: Db, ticket: AutomaticTicket, env: Env,
  local?: {decision:string; articles:AssistArticle[]; policyBound?:boolean; sourceConflict?:boolean; publication:string|null}): Promise<'route'|'stop'|'ask'> {
  const provider = ticket.reply_provider;
  if (!provider || !ticket.approvals) return 'route';
  const run = ticket.run;
  try {
    if (local?.sourceConflict) {
      await finish(db,run,'policy_impact');
      return 'stop';
    }
    if (local?.policyBound) {
      await finish(db,run,'insufficient_evidence');
      return 'stop';
    }
    if (restrictedReply(ticket) || (provider !== 'local' && ticket.providerInput && ticket.providerInput.description.length>1600)) {
      await finish(db, run, 'restricted');
      return 'stop';
    }
    const match = local?.publication && supported(ticket,ticket.approvals,local);
    if (!match) {
      if (ticket.dialogue && local && !caution(ticket) && await ask(db,ticket,ticket.approvals)) return 'ask';
      await finish(db, run, !local || local.decision !== 'answer' || caution(ticket) ? 'no_answer' : 'insufficient_evidence');
      return 'route';
    }
    const { article, excerpt } = match;
    const check=await checkReplies(db,[article.id],true);
    if(check.blocked.has(article.id) || check.articles[0]?.version!==article.version) {
      await finish(db,run,'policy_impact');
      return 'stop';
    }
    const expected = (state:string) => [run,state,article.id,article.version,article.title,article.body,excerpt,check.stamp,local.publication];
    const model = models[provider];
    if (provider !== 'local') {
      const key = keyFor(env, provider);
      if (!key) {
        await finish(db, run, 'unavailable', true);
        return 'stop';
      }
      const claim = await db.prepare(`UPDATE assist_reply_jobs SET state='running',started_at=?,model=?,effort=?
        WHERE run_id=? AND state='pending' AND EXISTS (` + allowed + ') AND NOT ' + assistPaused
        + ' AND ' + externalApproved(provider, 'reply') + ' AND ' + withinBudget)
        .bind(new Date().toISOString(), model, efforts[provider], run, ...expected('pending')).run();
      if (!claim.meta.changes || !await db.prepare(allowed).bind(...expected('running')).first()) {
        await finish(db, run, 'changed_or_limit');
        return 'stop';
      }
      const advice = await metered(db,run,'reply','reply',provider,model,usage=>providerAdvice(provider, key, model, {
        title:ticket.providerInput?.title ?? ticket.title, description:ticket.providerInput?.description ?? ticket.description, kind:ticket.kind, category:ticket.category,
        articles:[article], groups:[],
      },fetch,usage));
      if (advice.action !== 'answer' || advice.articleId !== article.id) {
        await finish(db, run, 'not_confirmed');
        return 'stop';
      }
    }

    if (ticket.shadow) {
      const result = await db.prepare(`UPDATE assist_reply_jobs SET state='kept',outcome='shadow_answer',
        article_id=?,article_version=?,model=?,finished_at=?
        WHERE run_id=? AND EXISTS (` + allowed + ')')
        .bind(article.id,article.version,model,new Date().toISOString(),run,
          ...expected(provider==='local' ? 'pending' : 'running')).run();
      if (!result.meta.changes) await finish(db, run, 'changed');
      return 'stop';
    }
    const reply = crypto.randomUUID();
    const at = new Date().toISOString();
    const state = provider === 'local' ? 'pending' : 'running';
    // The deferred FK makes it impossible to commit the authorization without
    // its reply. Only the winner of this exact, single-use ID can post.
    const [result] = await db.batch([
      db.prepare(`UPDATE assist_reply_jobs SET state='answered',outcome='approved',reply_id=?,
        article_id=?,article_version=?,model=?,started_at=coalesce(started_at,?),finished_at=?
        WHERE run_id=? AND state=? AND EXISTS (` + allowed + ')')
        .bind(reply, article.id, article.version, model, at, at, run, state, ...expected(state)),
      db.prepare(`INSERT INTO users(id,issuer,subject,name,role,active,email)
        SELECT 'surf-assist','urn:surf:system','surf-assist','SURF Assist','requester',0,?
        WHERE EXISTS(SELECT 1 FROM assist_reply_jobs WHERE reply_id=?)
        ON CONFLICT(id) DO NOTHING`).bind(reply + '@system.invalid', reply),
      db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at,article_id,article_version)
        SELECT j.reply_id,j.ticket_id,'surf-assist','public',s.draft,j.finished_at,j.article_id,j.article_version
        FROM assist_reply_jobs j JOIN ticket_assist_runs s ON s.id=j.run_id WHERE j.reply_id=?`).bind(reply),
      db.prepare(`UPDATE tickets SET updated_at=?,version=version+1
        WHERE id=? AND EXISTS (SELECT 1 FROM replies WHERE id=? AND ticket_id=tickets.id)`).bind(at,ticket.id,reply),
    ]);
    if (!result.meta.changes) await finish(db, run, 'changed');
  } catch {
    await finish(db, run, 'unavailable', true);
  }
  return 'stop';
}

export async function answered(ctx: Context, id: string) {
  const job = await statement(ctx, `SELECT j.provider,j.model,j.effort,j.finished_at AS answeredAt,j.reply_id AS replyId
    FROM assist_reply_jobs j JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ` + activeActor + `
    WHERE t.id=? AND j.state='answered' AND ` + staffTicket + `
    UNION ALL SELECT 'local',s.model,NULL,j.finished_at,j.reply_id FROM policy_auto_jobs j
    JOIN ticket_assist_runs s ON s.id=j.run_id JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ` + activeActor + `
    WHERE t.id=? AND j.state='answered' AND ` + staffTicket, ctx.actor.id,id,ctx.actor.id,id).first();
  return job ? { ...job, status:'answered', suggestion:null, availableProviders:[] } : null;
}

import { caution, type Ticket } from './assist-common.js';
import { articleDraft, type AssistAdvice } from './assist-provider.js';
import { issueTerms, searchTerms, type AssistArticle } from './assist-search.js';

// A selected product is stronger evidence than a shared symptom. Require
// its full name in the article title (e.g. Word must not match WordPress).
function targetsApplication(title: string, application: string) {
  const normalize = (s:string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  const name = normalize(application);
  const text = normalize(title);
  const word = /[a-z0-9_]/;
  if (!name) return false;
  for (let i=text.indexOf(name); i>=0; i=text.indexOf(name,i+1)) {
    if (word.test(name[0]) && word.test(text[i-1] || '')) continue;
    if (word.test(name.at(-1)!) && word.test(text[i+name.length] || '')) continue;
    return true;
  }
  return false;
}

export function localAdvice(ticket: Ticket, articles: AssistArticle[], groupId: string | null): AssistAdvice {
  const ja = /[ぁ-んァ-ヶ一-龯]/.test(ticket.title + ticket.description);
  const {application} = ticket;
  const [first, next] = application ? articles.filter(a=>targetsApplication(a.title,application)) : articles;
  const risk = caution(ticket);
  const base = { groupId, articleId: null };
  if (risk || !first) return {
    ...base, action: 'escalate',
    reason: risk || (ja ? '該当する公開記事がありません。担当者による確認が必要です。' : 'No matching published article. A person should review this.'),
    draft: ja ? 'お問い合わせありがとうございます。担当者が内容を確認します。' : 'Thank you. A support agent will review your request.',
  };
  const draft = articleDraft(first.body);
  const query=ticket.title + '\n' + ticket.description;
  const terms=application ? issueTerms(query,application) : searchTerms(query);
  const titleMatch = terms.some(term => first.title.normalize('NFKC').toLowerCase().includes(term));
  if (!draft || !titleMatch || next?.score === first.score) return {
    ...base, action: 'clarify',
    reason: ja ? '適用できる手順を一つに絞れません。対象や発生状況を確認してください。' : 'No clear procedure. Check the affected service or symptom.',
    draft: ja ? '問題が起きる操作と、画面に表示される内容を教えていただけますか。機密情報は伏せてください。'
      : 'At which step does the problem occur? Please omit any sensitive details.',
  };
  return {
    ...base, action: 'answer', draft, articleId: first.id,
    reason: ja ? '問い合わせの語句と一致した公開記事から手順を抜粋しました。' : 'The steps are from a matching published article.',
  };
}

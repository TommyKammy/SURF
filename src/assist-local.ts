import { caution, type Ticket } from './assist-common.js';
import { articleDraft, type AssistAdvice } from './assist-provider.js';
import { searchTerms, type AssistArticle } from './assist-search.js';

export function localAdvice(ticket: Ticket, articles: AssistArticle[], groupId: string | null): AssistAdvice {
  const ja = /[ぁ-んァ-ヶ一-龯]/.test(ticket.title + ticket.description);
  const [first, next] = articles;
  const risk = caution(ticket);
  const base = { groupId, articleId: null };
  if (risk || !first) return {
    ...base, action: 'escalate',
    reason: risk || (ja ? '該当する公開記事がありません。担当者による確認が必要です。' : 'No matching published article. A person should review this.'),
    draft: ja ? 'お問い合わせありがとうございます。担当者が内容を確認します。' : 'Thank you. A support agent will review your request.',
  };
  const draft = articleDraft(first.body);
  const titleMatch = searchTerms(ticket.title + '\n' + ticket.description)
    .some(term => first.title.toLowerCase().includes(term));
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

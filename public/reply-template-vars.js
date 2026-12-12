/**
 * Variables of reply templates. A template body holds tokens such as
 * {{依頼者名}} (or the English {{requester}}); inserting the template replaces
 * them on the screen with the ticket's values, so the agent sees and edits
 * exactly the text that will be sent. Unknown tokens are left as written.
 * Pure functions: the caller supplies the formatters.
 */
export const templateVariables = [
  { key: 'requester', ja: '依頼者名', en: 'requester', labelJa: '依頼者名', labelEn: 'Requester name' },
  { key: 'number', ja: '受付番号', en: 'number', labelJa: '受付番号', labelEn: 'Ticket number' },
  { key: 'assignee', ja: '担当者名', en: 'assignee', labelJa: '担当者名', labelEn: 'Assignee name' },
  { key: 'due', ja: '期限', en: 'due', labelJa: '期限（解決）', labelEn: 'Due (resolution)' },
];

const byToken = new Map(templateVariables.flatMap((variable) => [
  [variable.ja, variable.key], [variable.en, variable.key],
]));

/** The token to write for a variable in the given language. */
export function variableToken(key, language) {
  const variable = templateVariables.find((entry) => entry.key === key);
  return variable ? `{{${language === 'en' ? variable.en : variable.ja}}}` : '';
}

/**
 * Expand the tokens of `body` with `values` ({ requester, number, kind,
 * assignee, dueAt }). `format` gives { number(value, kind), time(iso),
 * unassigned, noDue }. Returns the text and the tokens it did not know.
 */
export function expandTemplate(body, values, format) {
  const unknown = [];
  const text = String(body ?? '').replace(/\{\{\s*([^{}\n]{1,40}?)\s*\}\}/g, (token, name) => {
    const key = byToken.get(name);
    if (!key) {
      unknown.push(token);
      return token;
    }
    if (key === 'requester') return values.requester ?? '';
    if (key === 'number') return values.number === null || values.number === undefined ? '' : format.number(values.number, values.kind);
    if (key === 'assignee') return values.assignee || format.unassigned;
    return values.dueAt ? format.time(values.dueAt) : format.noDue;
  });
  return { text, unknown };
}

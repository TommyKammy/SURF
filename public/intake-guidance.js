// Requester-side suggestions only. Never infer identity, priority, consent,
// or a destination. The submitted fields still go through normal intake.
const fold = value => value.normalize('NFKC').toLowerCase();
const word = /[a-z0-9_]/;
function mentions(text, name) {
  const term = fold(name).trim();
  if (!term) return false;
  let index = text.indexOf(term);
  while (index >= 0) {
    if (!(word.test(term[0]) && word.test(text[index-1] || '')) &&
        !(word.test(term.at(-1)) && word.test(text[index+term.length] || ''))) return true;
    index = text.indexOf(term, index+1);
  }
  return false;
}

const services = {
  network:['VPN','Wi-Fi','DNS'], mail:['Outlook'], mobile:['iPhone','iPad','Android'], pc:['PC'],
};
const products = ['Excel','Word','PowerPoint','Edge','Chrome','Firefox','Zoom','TypeScript','OneDrive','SharePoint','Slack'];
const topics = [
  ['network','network',/ネットワーク|無線lan|有線lan|インターネット|\b(?:vpn|wi-?fi|dns|network|internet)\b/],
  ['teams','software',/\bteams\b|チームズ/],
  ['mail','software',/メール|\b(?:outlook|e-?mail)\b/],
  ['pc','device',/パソコン|プリンタ|モニター|\b(?:pc|laptop|printer|monitor)\b/],
  ['mobile','device',/スマホ|スマートフォン|携帯電話|\b(?:iphone|ipad|android|smartphone)\b/],
];
const security = /不正アクセス|フィッシング|不審|身に覚え|盗難|紛失|情報漏[え洩]|マルウェア|ウイルス感染|\b(?:phishing|malware|suspicious|stolen|data breach|unauthorized access)\b/;
// A grammatical subject alone is not a disclosed value. Keep the warning
// for explicit assignments and unknown values, even after a normal sentence.
const ordinaryProblems = [
  /^(?:[わ分]か(?:りません|らない)|忘れました|違う|違います|正しくない|変更済み)(?![a-z0-9_])/,
  /^(?:届か|通ら)(?:ない|なく)(?![a-z0-9_])/,
  /^(?:届き|通り)ません(?![a-z0-9_])/,
  /^(?:来|送られ|送信され|受け取れ|入力でき|使え|変更でき|リセットでき)(?:ない|なく|ません)(?![a-z0-9_])/,
  /^(?:(?:勝手に)?(?:(?:変更|リセット)され|届く|届きまし)|(?:有効)?期限(?:切れ|が切れ)|(?:ロック|無効|失効)(?:され|して|です))(?![a-z0-9_])/,
  /^(?:expired|locked|incorrect|invalid|(?:not|no longer) (?:working|arriving|accepted|valid))\b/,
];
function containsSecret(text) {
  if (/-----begin .*private key/.test(text)) return true;
  const assignments=/(?:パスワード|認証コード|暗証番号|password|passcode|token|secret|api[ _-]?key)\s*([:=]|は|が|\bis\b)\s*/g;
  for (const match of text.matchAll(assignments)) {
    const value=text.slice(match.index+match[0].length);
    if (value && (/[=:]/.test(match[1]) || !ordinaryProblems.some(pattern=>pattern.test(value)))) return true;
  }
  return false;
}
const subjects = {
  network:['ネットワーク','Network'], teams:['Teams','Teams'], mail:['メール','Email'],
  pc:['PC・周辺機器','Computer or peripheral'], mobile:['モバイル端末','Mobile device'],
  other:['アカウント','Account'], app:['アプリ','Application'], security:['セキュリティ','Security'],
};

// An optional hierarchy can vary by company. Only suggest a unique, complete
// path whose leaf is in the current tree and mentioned in the request.
function detailPath(tree, text) {
  const paths = [];
  for (const [top, groups] of Object.entries(tree || {})) {
    for (const [sub, items] of Object.entries(groups)) {
      for (const label of items.length ? items : [sub]) {
        if (label.length < 3 || /その他|^other$/i.test(label) || !mentions(text,label)) continue;
        paths.push(items.length ? [top,sub,label] : [top,sub]);
      }
    }
  }
  return paths.length === 1 ? paths[0] : [];
}

function mentionedApplications(description, text, registered) {
  const apps = [...registered, ...products].filter(name => mentions(text,name) ||
    (name.includes(' ') && mentions(text,name.replaceAll(' ',''))));
  // An unlisted name needs an explicit app label. Never promote a random
  // identifier from a message to an application or a shared subject line.
  const named = description.normalize('NFKC').matchAll(/(?:アプリ(?:名)?|アプリケーション|\bapp(?:lication)?)\s*(?:名は|は|:)?\s*[「『"]([\p{L}][\p{L}\d ._+-]{1,49})[」』"]/giu);
  const known = apps[0];
  for (const [,value] of named) {
    const name = value.trim();
    if (name && !apps.some(item=>fold(item).replaceAll(' ','')===fold(name).replaceAll(' ',''))) apps.push(name);
  }
  return {apps,known};
}

// Standard intake has no structured target. Use the same product names,
// boundaries and explicitly named apps when preparing a staff question.
export const aliases = {エクセル:'Excel',ワード:'Word',パワーポイント:'PowerPoint',チームズ:'Teams',
  アウトルック:'Outlook',スラック:'Slack',クローム:'Chrome',ズーム:'Zoom'};
export function softwareTargets(description,registered=[]) {
  const text=fold(description);
  const {apps}=mentionedApplications(description,text,registered);
  const services=['Teams','Outlook'].filter(name=>mentions(text,name));
  for (const [alias,name] of Object.entries(aliases)) {
    if (alias==='ワード' ? /(?<![ァ-ヶー])ワード(?![ァ-ヶー])/.test(text) : text.includes(alias)) services.push(name);
  }
  return new Set([...apps,...services].map(name=>fold(Object.hasOwn(aliases,name) ? aliases[name] : name)));
}

export function intakeAdvice(description, config, en=false) {
  const text = fold(description.trim());
  const local = (ja,english) => en ? english : ja;
  if (text.length < 3) return null;
  if (containsSecret(text)) return {question:local('パスワードや認証コードは削除してから送信してください。',
    'Remove passwords and verification codes before sending.')};
  const risk = security.test(text) || /\b(?:lost|missing) (?:my |the |a )?(?:laptop|phone|device|badge)\b/.test(text);
  const registered = config?.applications.map(a=>a.name) || [];
  const {apps,known}=mentionedApplications(description,text,registered);
  const application = apps[0];
  const matches = topics.filter(([, , pattern])=>pattern.test(text));
  const sameService = apps.length===1 && matches.length===1 &&
    matches[0][2].test(fold(application));
  if (!sameService && (apps.length || (!matches.length && /アプリ|ソフトウェア|\b(?:app|application|software)\b/.test(text)))) {
    matches.push(['app','software']);
  }
  if (!matches.length && /アカウント|パスワード|認証コード|暗証番号|ログイン|\b(?:account|password|passcode|login|sign in)\b/.test(text)) {
    matches.push(['other','account']);
  }
  if (!risk && (new Set(apps.map(fold)).size > 1 || matches.length > 1)) {
    return {ambiguous:true,question:local('複数の対象が見つかりました。主な問題はどれですか？ 下の項目で選択してください。',
      'Which service is most affected? Select it in the form below.')};
  }
  if (!risk && !matches.length) return {ambiguous:true,question:local('どのアプリや機器で起きていますか？ 詳細に名前を追加してください。',
    'Which app or device is affected? Add its name to the description.')};
  const [topic,category] = risk ? ['security','other'] : matches[0];
  const option = config?.topics.find(item=>item.id===topic);
  if (config && !option) return null;
  const service = services[topic]?.find(name => mentions(text,name));
  const subject = topic==='app' && known ? known : service || subjects[topic][Number(en)];
  // Compose the shared subject line from recognized terms, never a slice
  // of free text which may contain names, contact details or private data.
  const code = text.match(/\b(?:ts|ora-|err-)\d{3,6}\b/i)?.[0].toUpperCase();
  const failed = /できな|できません|失敗|エラー|つながら|繋がら|開かな|動かな|起動しな|切れる|\b(?:fail(?:s|ed)?|error|cannot|unable|disconnects?)\b/.test(text);
  const issue = risk ? local('に関する報告',' report')
    : /ビルド|\bbuild\b/.test(text) && (failed || code) ? local('のビルドエラー',' build error')
    : failed && /ログイン|サインイン|\b(?:login|log in|sign in)\b/.test(text) ? local('のログインエラー',' sign-in issue')
    : failed && topic==='network' ? local('の接続トラブル',' connection issue')
    : failed || code ? local('の不具合',' issue') : local('についての問い合わせ',' inquiry');
  const title = subject + issue + (code && !risk ? ` (${code})` : '');
  if (title.length > 140) return null;
  let question = '';
  if (risk) question = local('機密情報は記載せず、影響度と緊急度を確認してください。','Omit confidential information and review the impact and urgency.');
  else if (topic==='app' && !application) question = local('どのアプリですか？ アプリ名を確認してください。','Which application is affected? Check the application name.');
  else if (!failed && !code && !/教えて|方法|手順|したい|[?]|\b(?:how|need|want)\b/.test(text)) {
    question = local('何をしようとして、どうなりましたか？','What were you trying to do, and what happened?');
  } else if (failed && !code && !/時|から|今朝|昨日|今日|さっき|\b(?:since|today|yesterday|when)\b/.test(text)) {
    question = local('いつから起きていますか？','When did this start?');
  }
  return {title, category, topic, application:topic==='app' ? application : undefined,
    path:risk ? [] : detailPath(config?.tree,text), question};
}

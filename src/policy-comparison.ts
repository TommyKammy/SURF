import { fold, numeral } from './policy-clauses.js';

// A common action such as "申請" or a number is not a shared subject.
// Equivalents here are used for cross-checking after a primary match.
const subjects=[
  ['モバイルルーター','モバイルルータ','ポケットwi-fi','ポケットwifi','mobile router','pocket wi-fi'],
  ['パソコン','ノートpc','laptop','パーソナルコンピューター'],
  ['スマートフォン','スマホ','携帯電話','smartphone'],
  ['外部記憶媒体','usbメモリ','usbドライブ','removable media'],
  ['テレワーク','在宅勤務','社外勤務','remote work'],
  ['会議室','meeting room'],['プリンター','複合機','printer'],['vpn'],['電子メール','メール','email'],
];
export function subjectsFor(...texts:string[]) {
  return subjects.filter(group=>texts.every(text=>group.some(w=>text.includes(w))));
}

export const issues={
  limits:'条文の数値や期限が一致しません。各条文の対象と適用期間を確認してください。',
  permission:'許可と禁止、または必須と任意の記載が混在しています。適用する規程を確認してください。',
  exception:'例外や適用除外の記載があります。条件に該当するか確認してください。',
  intent:'質問の内容を条文だけでは確認できません。依頼者が求める情報と根拠を照合してください。',
  scope:'規程の適用対象が限定されています。規程名や適用範囲を確認し、依頼者が対象か判断してください。',
  ambiguous:'複数の条文の適用関係を特定できません。対象と手順を確認してください。',
  many:'候補が多いため回答案を保留しました。条文検索で対象を絞り込んでください。',
} as const;
export type Issue=keyof typeof issues;

const units:Record<string,string>={
  '日間':'日',day:'日','時間':'時間',hour:'時間',minute:'分',week:'週間','ヶ月':'か月',month:'か月',
};
function limits(text:string) {
  const result=new Map<string,Set<string>>();
  for(const [,raw,u] of fold(text).matchAll(/(\d+(?:\.\d+)?|[一二三四五六七八九十百千]+)\s*(営業日|日間?|時間|分|週間|か月|ヶ月|台|回|件|gb|mb|days?|hours?|minutes?|months?|weeks?)/g)){
    const unit=units[u.replace(/s$/,'')]??u;
    const value=numeral(raw);
    if(!result.has(unit)) result.set(unit,new Set());
    result.get(unit)!.add(value);
  }
  return result;
}
function conflictingLimits(a:string,b:string) {
  const right=limits(b);
  return [...limits(a)].some(([unit,values])=>{
    const other=right.get(unit);
    return other && (values.size!==other.size || [...values].some(value=>!other.has(value)));
  });
}

const exception=/ただし|但し|例外|特例|を除[くきい]|に限[りるっ]|この限りで(?:は)?ない|適用しない|適用されない|対象外|適用除外|適用外|によらず|に依らず|に代え(?:て|る)|に替え(?:て|る)|を除外|場合を除|限って|別途定め|にも?かかわらず|にも?関わらず|場合に限|場合のみ|\b(?:except|exceptions?|unless|only if|notwithstanding|exempt)\b/i;
const denied=/禁止|不可|認め(?:られ)?(?:ない|ません)|許可し(?:ない|ません)|しては(?:ならない|いけない)|でき(?:ない|ません)|\b(?:not allowed|prohibited|forbidden|must not|cannot|not permitted)\b/gi;
const allowed=/許可|認め(?:る|ます)|可能|可とする|して(?:も)?よい|でき(?:る|ます)|\b(?:allowed|permitted|may)\b/i;
const optional=/任意|不要|必要(?:は|が)?(?:ない|ありません)|必須では(?:ない|ありません)|\b(?:optional|not required)\b/gi;
const required=/必須|必要|義務|しなければならない|\b(?:required|mandatory)\b/i;

// A person's employment status cannot be established from the ticket text.
const audience=/(?:正社員|契約社員|派遣社員|派遣職員|業務委託先?|委託先|協力会社|社員|従業員|アルバイト|研修生|新入社員|役員|管理職|出向者|[一-龯]{2,8}部)(?:の|に|を|が|だけ)?(?:専用|限定|向け|のみ|限[るりっ]|対象と|適用)|(?:適用範囲|対象者|適用対象)[):\s]*(?:は|を)?(?:正社員|契約社員|派遣社員|委託先|管理職)|\b(?:employees?|contractors?|managers?|staff)[ -]+only\b/i;
export function scoped(text:string) {
  return audience.test(fold(text));
}

function cites(article:string,content:string) {
  const target=fold(article);
  for(const [label] of content.matchAll(/第\d+条(?:の\d+)*/g)) if(label===target) return true;
  return false;
}

export function linkedException(article:string,next:boolean,content:string) {
  return exception.test(content) && (next || cites(article,content));
}

// Require the article number and its parent policy together. E.g. 第2条 and
// 第2条の2 are different targets, as are CARD and X-CARD.
export function externalCondition(code:string,title:string,article:string,content:string) {
  if(!exception.test(content) && !scoped(content)) return false;
  for(const match of content.matchAll(/第\d+条(?:の\d+)*/g)) {
    if(match[0]!==fold(article)) continue;
    const prefix=content.slice(0,match.index).trimEnd().replace(/の$/,'').replace(/[\s」』】)]+$/u,'');
    for(const name of [fold(code),fold(title)]) {
      if(prefix.endsWith(name) && !/[a-z0-9._-]/.test(prefix.at(-name.length-1)??'')) return true;
    }
  }
  return false;
}

// Compare a published answer against its explicit source even on the first
// edition, when there is no revision diff. An exception must not mask a clash.
export function linkedConflict(clause:string,answer:string) {
  if(conflictingLimits(clause,answer)) return true;
  const a=fold(clause), b=fold(answer);
  const opposite=(negative:RegExp,positive:RegExp)=>{
    const left=a.replace(negative,''), right=b.replace(negative,'');
    return (left!==a && positive.test(right)) || (right!==b && positive.test(left));
  };
  return opposite(denied,allowed) || opposite(optional,required);
}

export function warning(texts:string[]):Issue|undefined {
  const joined=texts.map(fold).join('\n');
  if (exception.test(joined)) return 'exception';
  // Remove the negative phrase before checking its positive substring.
  const positive=joined.replace(denied,'');
  const mandatory=joined.replace(optional,'');
  if ((positive!==joined && allowed.test(positive)) || (mandatory!==joined && required.test(mandatory))) return 'permission';
  if (texts.some((s,i)=>texts.slice(i+1).some(other=>conflictingLimits(s,other)))) return 'limits';
}

// Only distinct requested aspects may be combined. Compare the heading
// first so incidental mentions (e.g. a return in the loan rule) do not win.
const aspects=[
  /期間|最長|何日|日間|いつまで|duration|how long|days?/,
  /返却|返[すしせ]|戻す|返納|return/,
  /申し込|申込|申請|手続|apply|application/,
  /延長|延ば|extend|extension/,
  /台数|何台|台まで|上限台|how many/,
  /受け取|受取|引渡|引き渡|pickup|pick up/,
  /保管|収納|storage/,
  /予約|押さえ|reserv|booking/,
  /持ち出|持出|社外利用|off-site/,
  /利用時間|受付時間|営業時間|opening hours/,
];
export function complementary(query:string,quotes:string[]) {
  const normalized=fold(query);
  if(!subjectsFor(normalized,...quotes.map(fold)).length) return false;
  const requested=aspects.filter(pattern=>pattern.test(normalized));
  const assigned=quotes.map(quote=>{
    const [heading]=quote.split('\n');
    const primary=requested.filter(pattern=>pattern.test(fold(heading)));
    return primary.length ? primary : requested.filter(pattern=>pattern.test(fold(quote)));
  });
  return assigned.every(([aspect,...others])=>aspect && !others.length) &&
    new Set(assigned.map(([aspect])=>aspect)).size===quotes.length;
}

// Only discard supplementary subject matches with a distinct, unrelated
// heading. First check the full set for exceptions, restrictions and conflicts.
export function unrelatedAspect(query:string,quote:string) {
  const text=fold(query);
  const heading=fold(quote.split('\n')[0]);
  const labels=aspects.filter(pattern=>pattern.test(heading));
  if(labels.length!==1 || labels[0].test(text)) return false;
  const content=fold(quote);
  return !aspects.some(pattern=>pattern.test(text) && pattern.test(content)) &&
    content.replace(denied,'')===content && content.replace(optional,'')===content && !required.test(content) && !allowed.test(content);
}

// A matching subject line is weak evidence when the body explicitly asks
// about another task. Keep the source for staff, without offering a reply.
export function unsupportedIntent(title:string,detail:string,quotes:string[]) {
  const question=fold(detail);
  const evidence=quotes.map(fold).join('\n');
  const diagnosis=/原因|故障理由|不具合の調査|復旧方法|(?:ない|不明な)理由|\b(?:root cause|diagnose|troubleshoot|why)\b/;
  if(diagnosis.test(fold(title)+' '+question) && !diagnosis.test(evidence)) return true;
  if(/ではなく|じゃなく|でなくて|じゃなくて|\binstead of\b/.test(question)) return true;
  // For “Xだけ教えて”, verify the requested focus rather than falling
  // back to a different match in the ticket title.
  for(const match of question.matchAll(/([^。！？!?]{1,100})だけ(?:を)?(?:知りたい|教えて|お願い|聞きたい)/gu)) {
    const focus=match[1].replace(/のこと$/,'').split(/[\s、はがをにでのと]/u).at(-1);
    if(!focus || !evidence.includes(focus)) return true;
  }
  return false;
}

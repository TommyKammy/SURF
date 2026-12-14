import { current, policyFrom } from './policy-access.js';
import { fold } from './policy-clauses.js';

// Portable sparse vectors. One coordinate per IT concept, shared across
// languages. An action and its object should both contribute to similarity.
const axes = [
  /モバイルルータ|ポケット\s*wi[-ー]?fi|携帯用ルータ|無線ルータ|携帯型wi|mobile (?:router|hotspot)|pocket wi-?fi/,
  /貸[与出し]|借り|借用|レンタル|貸して|borrow|loan|rent\b/,
  /期間|何日|何週間|最長|いつまで|日間|何泊|how long|duration|how many days/,
  /延長|延ば|延び|長く借|extend|extension/,
  /返却|返す|返せ|返し|戻す|返納|return\b|give back/,
  /退職|辞め|離職|最終出勤|退社|resign|leaving (?:the )?company|last (?:working )?day/,
  /パソコン|ノート\s*pc|ラップトップ|(?:^|[^a-z])pc\b|computer|laptop/,
  /スマートフォン|スマホ|携帯(?:電話|端末|を|が)|iphone|android|mobile phone|smartphone/,
  /紛失|なくし|無くし|見当たら|置き忘れ|落とし|なくな|lost\b|missing\b|misplac/,
  /外部記憶|リムーバブル|usb(?:メモリ|ドライブ|スティック)?|外付け|可搬媒体|flash drive|removable/,
  /複製|コピー|書き出|移し|書き込|保存|copy|duplicate|save to/,
  /私物|自分の(?:端末|pc|スマホ)|個人(?:所有|端末|のパソコン)|byod|personal (?:device|phone|laptop)/,
  /テレワーク|在宅|リモートワーク|社外勤務|自宅|家で|家から|work(?:ing)? (?:from home|remotely)|remote work/,
  /勤務|仕事|働|就業|業務|work\b/,
  /事前|開始前|始める前|あらかじめ|前もって|before|in advance/,
  /申請|申し込|申込|手続|届け出|届出|apply|application form|request form/,
  /メール|e-?mail|受信箱/,
  /添付|ファイルを付|書類を付|attach/,
  /送信|送付|送る|送り|送って|send|sending/,
  /宛先|送信先|送り先|recipient/,
  /会議室|打ち合わせ|ミーティング|打合せ|会議スペース|meeting room|conference room/,
  /予約|確保|押さえ|おさえ|book(?:ing)?\b|reserv/,
  /多要素|二要素|2要素|二段階|2段階|mfa|2fa|ワンタイム/,
  /本人確認|認証|本人である|認証方法|identity|authentication|verify/,
  /ログイン|サインイン|ログオン|sign[- ]?in|log[- ]?in/,
  /パスワード|暗証|password|passcode/,
  /再設定|リセット|忘れた|忘れまし|reset|forgot/,
  /廃棄|捨て|処分|dispose|discard/,
  /印刷|プリンタ|複合機|print/,
  /持ち出|持出|外に持|社外に持|持ち帰|take home|off[- ]site/,
  /故障|破損|壊れ|割れ|動かない|broken|damaged|repair/,
  /交換|取り替え|取替|代替|replacement|replace/,
  /禁止|認めない|してはいけ|許可しない|prohibit|forbidden|not allowed/,
  /出張|出先|外出|旅行|business trip|travel/,
  /廃止|停止|利用をやめ|deactivate|termination/,
];

function concepts(text:string) {
  const vector=new Set<number>();
  axes.forEach((pattern,i)=>{if(pattern.test(text))vector.add(i);});
  return vector;
}

export function titleOverlap(title:string,content:string) {
  const d=concepts(content);
  return [...concepts(title)].some(i=>d.has(i));
}

type Source={id:string;ordinal:number;sha:string;content:string};
export type Neighbor=Source & {score:number;shared:number;coverage:number};
export type Ranking={engine:'device'|'domain'|'keyword'|'limit';hits:Neighbor[]};
const corpus=policyFrom('JOIN policy_clauses c ON c.version_id=v.id AND c.body_sha256=v.body_sha256');
export const vectorAllowed = "v.allow_ai=1 AND v.classification='internal'";
const limit=2500;
const shortlist=96;

async function similarities(service:Fetcher,query:string,documents:string[]) {
  try {
    const response=await service.fetch('https://local.invalid/encode',{
      method:'POST',body:JSON.stringify({query,documents}),signal:AbortSignal.timeout(4500),
    });
    if (!response.ok) return null;
    const scores=await response.json<number[]>();
    if(!Array.isArray(scores) || scores.length!==documents.length ||
       scores.some(x=>!Number.isFinite(x)||Math.abs(x)>1)) return null;
    return scores;
  } catch { return null; }
}

export function vectorText(value:string) {
  return Array.from(fold(value)).slice(0,240).join('');
}

export async function neighbors(db:D1DatabaseSession,actor:string,raw:string,assist:boolean,service?:Fetcher):Promise<Ranking> {
  const normalized=fold(raw);
  const query=Array.from(normalized).slice(0,240).join('');
  // Numeric identifiers and explicit citations must never drift to another section.
  if (query.length<4 || /第\d+[章節条]|\b[a-z]{1,12}[-_]\d{1,12}\b/.test(normalized)) return {engine:'keyword',hits:[]};
  const q=concepts(query);
  if ((assist || !service) && q.size<2) return {engine:'domain',hits:[]};
  // The SQL access predicate runs before either encoder, not just at display time.
  const {results}=await db.prepare(`SELECT v.id,c.ordinal,v.body_sha256 AS sha,substr(c.content,1,240) AS content
    ${corpus} AND ${current} AND ${vectorAllowed} ${assist?"AND v.audience='company'":''}
    ORDER BY v.id,c.ordinal LIMIT ${limit+1}`).bind(actor).all<Source>();
  if (!results.length) return {engine:'keyword',hits:[]};
  if (results.length>limit) return {engine:'limit',hits:[]};

  const ranked=results.map(row=>{
    const d=concepts(row.content);
    let shared=0;
    for (const feature of q) if (d.has(feature)) shared++;
    const score=shared/Math.sqrt((d.size||1)*(q.size||1));
    return {...row,shared,score,coverage:shared/(q.size||1)};
  }).sort((a,b)=>b.score-a.score);
  // Bound the cold start. Never let an arbitrary prefix of an oversized
  // corpus win a tie by receiving an embedding boost.
  let count=Math.min(shortlist,ranked.length);
  if (ranked.length>count) {
    const boundary=ranked[count].score;
    while(count && ranked[count-1].score===boundary) count--;
  }
  const dense=service && count ? await similarities(service,query,ranked.slice(0,count)
    .map(row=>row.content.replace(/^#*\s*第\d+条(?:の\d+)*\s*/,''))) : null;
  // A clear lead over other clauses can support a reader suggestion even
  // when the question is outside our IT vocabulary.
  const runnerUp=dense && dense.length>1 ? [...dense].sort((a,b)=>b-a)[1] : 1;
  const hits:Neighbor[]=[];
  for (const [i,row] of ranked.entries()) {
    const semantic=dense?.[i] ?? 0;
    const strong=row.shared>=2 && row.coverage>=0.6 && row.score>=0.48;
    // Embeddings alone can suggest reading material. A public draft also
    // needs corroboration from the portable vector and a distinct winner.
    const distinct=semantic>=0.5 && semantic-runnerUp>=0.15;
    if (!strong && (assist || (!distinct && semantic<(row.shared ? 0.53 : 0.65)))) continue;
    if (!strong) row.score=semantic*0.7;
    else if (dense) row.score=row.score*0.8+Math.max(0,semantic)*0.2;
    hits.push(row);
  }
  hits.sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id) || a.ordinal-b.ordinal);
  return {engine:dense?'device':'domain',hits:hits.slice(0,8)};
}

// Shared by approval, the local Phase 15 upgrade, and citation verification.
// All offsets are JS string offsets in the exact stored transcript, before NFKC.
export type Clause = {
  ordinal:number; start:number; end:number;
  chapter:string; section:string; article:string; heading:string;
};

const digits = '〇一二三四五六七八九';
const units: Record<string,number> = {十:10,百:100,千:1000};
const number = '[0-9〇零一二三四五六七八九十百千]+';
const marker = new RegExp(`^第\\s*(${number})\\s*([章節条])((?:\\s*の\\s*${number})*)`);
const references = new RegExp(`第\\s*(${number})\\s*([章節条])((?:\\s*の\\s*${number})*)`,'g');

export function numeral(value:string) {
  const s=value.replace(/零/g,'〇').replace(/[〇一二三四五六七八九]/g,d=>String(digits.indexOf(d)));
  if (/^\d+$/.test(s)) return s.replace(/^0+(?=\d)/,'');
  let result=0, last=10000, n='';
  for (const c of s) {
    const unit=units[c];
    if (!unit) { n+=c; continue; }
    if (unit>=last || n.length>1) return value;
    result+=(n ? Number(n) : 1)*unit;
    n=''; last=unit;
  }
  return n.length>1 ? value : String(result+Number(n));
}

export function fold(value:string) {
  return value.normalize('NFKC').toLowerCase()
    .replace(references,(_,n:string,k:string,branches:string)=>
      '第'+numeral(n)+k+branches.replace(/\s/g,'').split('の').slice(1).map(b=>'の'+numeral(b)).join(''))
    .replace(/\s+/g,' ').trim();
}

function lines(body:string) {
  const result: {start:number;text:string}[]=[];
  for (const m of body.matchAll(/[^\r\n]+/g)) {
    const text=m[0].trim();
    if (text) result.push({start:m.index,text});
  }
  return result;
}

export function splitClauses(body:string): Clause[] {
  const source=lines(body);
  const parts:Clause[]=[];
  let chapter='', section='', active:Clause|undefined;
  function begin(start:number,article:string,heading:string) {
    if (active) active.end=start;
    active={ordinal:parts.length+1,start,end:body.length,chapter,section,article,heading};
    parts.push(active);
  }
  for (let i=0;i<source.length;i++) {
    const {start,text}=source[i];
    const raw=text.replace(/^#{1,6}\s*/, '').replace(/^\*\*(.*?)\*\*$/,'$1');
    const cleaned=raw.normalize('NFKC');
    const match=marker.exec(cleaned);
    // Do not turn a sentence starting with "第2条に基づき…" into a new article.
    const rest=match ? cleaned.slice(match[0].length) : '';
    const structural=match && (!rest || /^[\s(【:・.]/.test(rest) || /^#/.test(text));
    if (structural && match[2]!=='条') {
      if (active) active.end=start;
      active=undefined;
      if (match[2]==='章') { chapter=raw.slice(0,120); section=''; }
      else section=raw.slice(0,120);
      continue;
    }
    if (structural) {
      const previous=source[i-1];
      const caption=previous && /^[（(][^()（）]{1,100}[)）]$/.test(previous.text) && previous.start!==active?.start;
      const heading=caption ? previous.text : cleaned.slice(match[0].length).trim().slice(0,120);
      begin(caption ? previous.start : start,match[0].replace(/\s/g,''),heading);
      continue;
    }
    // A standalone caption belongs to the following article, not the previous one.
    if (/^[（(][^()（）]{1,100}[)）]$/.test(text) && source[i+1] &&
        /^第[0-9〇零一二三四五六七八九十百千]+条(?:\s|$)/.test(source[i+1].text.normalize('NFKC'))) continue;
    if (/^#{1,6}\s/.test(text)) {
      begin(start,'',raw.slice(0,120));
    } else if (!active || (!active.article && !active.heading && i>0 &&
        /\n[ \t　]*\n/.test(body.slice(source[i-1].start,start).replace(/\r\n?/g,'\n')))) {
      begin(start,'','');
    }
  }
  if (!parts.length && body.trim()) begin(0,'','');
  for (const part of parts) {
    const raw=body.slice(part.start,part.end);
    part.end=part.start+raw.trimEnd().length;
  }
  return parts;
}

export function clausePath(part:Clause) {
  return [part.chapter,part.section,part.article,part.heading].filter(Boolean).join(' / ');
}

// Keep the parameter count independent of the number of clauses. All batches
// for one version are written in the same transaction as its decision.
export function indexClauses(db: Pick<D1Database,'prepare'>, id:string, sha:string, body:string, title:string, event?:string) {
  const queries:D1PreparedStatement[]=[];
  const policyTitle=fold(title);
  let batch:string[]=[], size=0;
  function flush() {
    const sql=`INSERT INTO policy_clauses(version_id,ordinal,body_sha256,heading,content)
      SELECT v.id,json_extract(j.value,'$[0]'),v.body_sha256,json_extract(j.value,'$[1]'),json_extract(j.value,'$[2]')
      FROM policy_versions v JOIN policy_decisions d ON d.version_id=v.id, json_each(?) j
      WHERE v.id=? AND v.body_sha256=? AND d.outcome='approved'
      ${event ? 'AND EXISTS (SELECT 1 FROM operations WHERE event_id=?)' : ''}
      ON CONFLICT(version_id,ordinal) DO NOTHING`;
    queries.push(db.prepare(sql).bind('['+batch.join(',')+']',id,sha,...event ? [event]:[]));
    batch=[]; size=0;
  }
  for (const part of splitClauses(body)) {
    const entry=JSON.stringify([part.ordinal,policyTitle+'\n'+fold(clausePath(part)),fold(body.slice(part.start,part.end))]);
    if (size && size+entry.length>180000) flush();
    batch.push(entry); size+=entry.length+1;
  }
  if (batch.length) flush();
  return queries;
}

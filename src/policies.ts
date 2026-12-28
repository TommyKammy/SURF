import { clauseSettings, setClauseReply } from './policy-auto-reply.js';
import { current, damaged, eligible, from, hash, latest, readable, review, staff, status, today } from './policy-access.js';
import { approvalStops, commitStops } from './policy-reply.js';
import { policyLinkList } from './article-policy-links.js';
import { policyReviews } from './policy-reviews.js';
import { policyCorrections } from './policy-corrections.js';
import { policyImpact } from './policy-impact.js';
import { searchPolicies } from './policy-search.js';
import { indexClauses, splitClauses } from './policy-clauses.js';
import { choice, field, forbidden, invalid, json, jsonInput, missing, uuid } from './http.js';
import { recordExport } from './export-audit.js';
import { POLICY_JSON_BODY_LIMIT } from './input-limits.js';
import { commit, committed, replayed, rows, statement, type Context, type Value } from './store.js';
import { auditorGrantFor } from './governance.js';

export const clauseNumberPattern = /^[1-9]\d{0,5}$/;

const summary = `v.id,v.code,v.title,v.revision,v.edition,v.owner,v.effective,v.expires,v.classification,
  v.audience,coalesce(dept.title,sg.name) AS scope,${status} AS status`;

async function list(ctx: Context, url: URL) {
  const mode = choice(url.searchParams.get('view') ?? 'current', ['current','manage','review'] as const);
  const page = Number(url.searchParams.get('page') ?? '1');
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return invalid('ページ番号を確認してください。');
  const filter = mode === 'manage' ? "u.role='admin'" : mode === 'review' ? review : current;
  const code = url.searchParams.get('code');
  const items = await rows(statement(ctx, `SELECT ${summary} ${from} AND ${filter}
    ${code ? 'AND v.code=?' : ''} ORDER BY v.code,v.revision DESC LIMIT 51 OFFSET ?`,
    ctx.actor.id, ...code ? [code] : [], (page-1)*50));
  return json({ items:items.slice(0,50), more:items.length>50 });
}

async function options(ctx: Context) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const [reviewers, departments, groups] = await ctx.db.batch([
    statement(ctx, `SELECT u.id,u.name FROM users u WHERE ${eligible('u')} AND ${staff} AND u.id<>? ORDER BY u.name`, ctx.actor.id),
    statement(ctx, 'SELECT id,title AS name FROM departments ORDER BY title'),
    statement(ctx, 'SELECT id,name FROM support_groups WHERE active=1 ORDER BY name'),
  ]);
  return json({ reviewers:reviewers.results, departments:departments.results, groups:groups.results });
}

async function detail(ctx: Context, id: string, ordinal?:number) {
  const item = await statement(ctx, `SELECT ${summary},v.body,v.body_sha256,
    (${review}) AS can_review, (u.role='admin' AND ${latest} AND w.code IS NULL) AS can_manage,
    (SELECT name FROM users WHERE id=v.author_id) AS author,
    (SELECT name FROM users WHERE id=v.reviewer_id) AS reviewer,
    v.created_at,d.decided_at,d.outcome, w.withdrawn_at,
    ${ctx.actor.role==='admin' ? 'd.reason,w.reason AS withdrawal_reason,v.department_id,v.group_id,' : ''}
    CASE WHEN u.role='admin' OR ${review} THEN json_object('filename',v.filename,'size',v.byte_size,
      'sha256',v.sha256,'ai',v.allow_ai,'external',v.allow_external,'reply',v.allow_reply) END AS source
    ${from} AND v.id=? AND ${ordinal ? current : readable}`, ctx.actor.id,id).first<{source:string|null;body:string;body_sha256:string;status:string;title:string}>();
  if (!item) return missing();
  if (await hash(new TextEncoder().encode(item.body)) !== item.body_sha256) return damaged();
  const clause = ordinal ? splitClauses(item.body)[ordinal-1] : undefined;
  if (ordinal && !clause) return missing();
  const source=item.source ? JSON.parse(item.source) : null;
  const grants=ctx.actor.role==='admin' && item.status==='current' && source?.reply
    ? await clauseSettings(ctx,id,item.title,item.body) : undefined;
  return json({ ...item, clause, source, grants });
}

async function original(ctx: Context, bucket: R2Bucket, id: string, approving=false) {
  const read = () => statement(ctx, `SELECT v.object_key,v.byte_size,v.sha256,v.filename,v.title,v.body,v.body_sha256 ${from}
    AND v.id=? AND (${review} ${approving ? '' : "OR u.role='admin'"})`,ctx.actor.id,id)
    .first<{object_key:string;byte_size:number;sha256:string;filename:string;title:string;body:string;body_sha256:string}>();
  const item = await read();
  if (!item) return missing();
  const object = await bucket.get(item.object_key);
  if (!object || object.size!==item.byte_size) return damaged();
  const bytes = await object.arrayBuffer();
  if (await hash(new Uint8Array(bytes))!==item.sha256 ||
      await hash(new TextEncoder().encode(item.body))!==item.body_sha256) return damaged();
  if (!approving && !await read()) return missing();
  return {bytes,item};
}

async function download(ctx: Context, bucket: R2Bucket, id: string) {
  const {bytes,item} = await original(ctx,bucket,id);
  const response = new Response(bytes, { headers:{
    'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(item.filename).replaceAll("'","%27")}`,
    'Content-Type':'application/octet-stream', 'Cache-Control':'private, no-store',
  } });
  await recordExport(ctx,{action:'policy.original.download',target:id,detail:{}});
  return response;
}

function date(value: unknown) {
  if (typeof value==='string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0,10)===value) return value;
  return invalid('日付を確認してください。');
}

function flag(value: unknown) {
  if (value===undefined || value===false) return 0;
  if (value===true) return 1;
  return invalid('利用許可を確認してください。');
}

function textBody(value: unknown) {
  if (typeof value!=='string' || !value.trim() || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(value)
    || new TextEncoder().encode(value).byteLength>400000) return invalid('本文は UTF-8 で400 KB以内にしてください。');
  return value;
}

function unpack(input: Record<string,unknown>) {
  const filename = field(input.filename,'ファイル名',160);
  if (/[\\/\x00-\x1f]/.test(filename) || !/\.(txt|md|pdf|docx)$/i.test(filename)
    || typeof input.bytes!=='string') return invalid('原本の形式を確認してください。');
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = Uint8Array.from(atob(input.bytes), c=>c.charCodeAt(0)); }
  catch { return invalid('原本を読み取れません。'); }
  if (!bytes.length || bytes.length>4*1024*1024) return invalid('原本は4 MiB以内にしてください。');
  let body: string;
  if (/\.(md|txt)$/i.test(filename)) {
    if (input.body!==undefined) return invalid('テキスト原本から直接本文を作成します。');
    try { body = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch { return invalid('UTF-8 の原本が必要です。'); }
  } else {
    // Local extraction only. The reviewer compares the transcript to the
    // original. Format markers are not a malware scan or a proof of fidelity.
    const binary = new TextDecoder('latin1').decode(bytes);
    const valid = /\.pdf$/i.test(filename) ? binary.startsWith('%PDF-') && binary.includes('%%EOF')
      : binary.startsWith('PK\x03\x04') && binary.includes('word/document.xml') && binary.includes('[Content_Types].xml');
    if (!valid) return invalid('原本の形式が一致しません。');
    body = textBody(input.body);
  }
  return { filename, bytes, body:textBody(body) };
}

async function submitVersion(ctx: Context, bucket: R2Bucket) {
  if (ctx.actor.role!=='admin') return forbidden();
  const data = await jsonInput(ctx.request, ['code','previousId','edition','title','owner','effective','expires',
    'classification','audience','scope','reviewer','ai','external','reply','filename','bytes','body'], POLICY_JSON_BODY_LIMIT);
  const code = field(data.code,'規程番号',48).normalize('NFKC').toUpperCase();
  if (!/^[\p{L}\d][\p{L}\d._-]{0,47}$/u.test(code)) return invalid('規程番号を確認してください。');
  const previous = data.previousId===undefined ? null : field(data.previousId,'直前の版',36);
  const title = field(data.title,'規程名',160);
  const edition = field(data.edition,'版名',40);
  const owner = field(data.owner,'主管',100);
  const reviewer = field(data.reviewer,'承認者',100);
  if (reviewer===ctx.actor.id) return forbidden();
  const effective = date(data.effective);
  const expires = data.expires==null || data.expires==='' ? null : date(data.expires);
  if (expires && expires<effective) return invalid('適用期間を確認してください。');
  const classification = choice(data.classification,['internal','confidential'] as const);
  const audience = choice(data.audience,['company','staff','department','group'] as const);
  const department = audience==='department' ? field(data.scope,'部署',100) : null;
  const group = audience==='group' ? field(data.scope,'チーム',100) : null;
  const ai = flag(data.ai), external = flag(data.external), reply = flag(data.reply);
  if ((!ai && (external || reply)) || (reply && audience!=='company') ||
      (classification==='confidential' && (audience==='company' || external || reply))) {
    return invalid('機密区分・公開範囲と利用許可の組み合わせを確認してください。');
  }
  const {filename,bytes,body} = unpack(data);
  const sha = await hash(bytes), bodySha = await hash(new TextEncoder().encode(body));
  const input = {code,previous,edition,title,owner,effective,expires,classification,audience,department,group,
    ai,external,reply,filename,sha,bodySha,reviewer};
  const action = 'policy.submit';
  const prior = await replayed(ctx,action,input);
  if (prior) return json(prior);
  const id = crypto.randomUUID(), key = 'policies/'+id;
  const args: Value[] = [id,code,code,edition,title,owner,effective,expires,classification,audience,department,group,
    ai,external,reply,filename,key,bytes.length,sha,body,bodySha,ctx.actor.id,reviewer];
  const gate = `SELECT 1 FROM users u JOIN users reviewer ON reviewer.id=?
    WHERE u.id=? AND u.role='admin' AND ${eligible('u')} AND ${eligible('reviewer')} AND reviewer.role IN ('admin','agent')
    AND (? IS NULL OR EXISTS (SELECT 1 FROM departments WHERE id=?))
    AND (? IS NULL OR EXISTS (SELECT 1 FROM support_groups WHERE id=? AND active=1))
    AND NOT EXISTS (SELECT 1 FROM policy_withdrawals WHERE code=?)
    AND ${previous ? `EXISTS (SELECT 1 FROM policy_versions v JOIN policy_decisions d ON d.version_id=v.id
      WHERE v.id=? AND v.code=? AND ${latest})` : 'NOT EXISTS (SELECT 1 FROM policy_versions WHERE code=?)'}`;
  const gateArgs = [reviewer,ctx.actor.id,department,department,group,group,code,...(previous ? [previous] : []),code];
  await bucket.put(key,bytes,{sha256:sha});
  try {
    const result = await commit(ctx,{
      action,target:id,input,gate,gateArgs,
      detail:"json_object('sha256',?,'body_sha256',?)",detailArgs:[sha,bodySha],
      write:(event,now)=>[statement(ctx,`INSERT INTO policy_versions
        (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
         allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,reviewer_id,created_at)
        SELECT ?,?,(SELECT coalesce(max(revision),0)+1 FROM policy_versions WHERE code=?),
          ${args.slice(3).map(()=>'?').join(',')},? WHERE ${committed}`,...args,now,event)],
    });
    if (result.replay) await bucket.delete(key);
    return json(result);
  } catch (error) {
    // A failed receipt read may follow a successful commit. Delete only
    // this attempt's unique object, after checking for its committed row.
    if (!await statement(ctx,'SELECT 1 FROM policy_versions WHERE id=?',id).first()) await bucket.delete(key);
    throw error;
  }
}

async function decide(ctx: Context, bucket: R2Bucket, id: string) {
  if (ctx.actor.role==='requester') return forbidden();
  const data = await jsonInput(ctx.request,['outcome','reason','sha256','bodySha256','expected']);
  const outcome = choice(data.outcome,['approved','returned','withdrawn','cancelled'] as const);
  const withdraw = outcome==='withdrawn';
  const manage = withdraw || outcome==='cancelled';
  if (manage && ctx.actor.role!=='admin') return forbidden();
  const reason = outcome==='approved' ? '' : field(data.reason,'理由',500);
  const expected = withdraw ? choice(data.expected,['pending','approved','returned','cancelled'] as const) : null;
  const sha = outcome==='approved' ? field(data.sha256,'原本ハッシュ',64) : null;
  const bodySha = outcome==='approved' ? field(data.bodySha256,'本文ハッシュ',64) : null;
  const input = {id,outcome,reason,expected,sha,bodySha};
  const action = 'policy.'+outcome;
  const prior = await replayed(ctx,action,input);
  if (prior) return json(prior);
  const approved = outcome==='approved' ? (await original(ctx,bucket,id,true)).item : null;
  const stops=approved ? await approvalStops(ctx,id) : [];
  const gate = `SELECT 1 ${from} AND v.id=? AND ${latest} AND w.code IS NULL
    AND ${manage ? "u.role='admin'" : review}
    AND coalesce(d.outcome,'pending')=?
    ${sha ? `AND v.sha256=? AND v.body_sha256=? AND (v.expires IS NULL OR v.expires>=${today})
      AND (v.group_id IS NULL OR sg.active=1)` : ''}`;
  return json(await commit(ctx,{
    action,target:id,input,gate,gateArgs:[ctx.actor.id,id,expected ?? 'pending',...(sha ? [sha,bodySha] : [])],
    write:(event,now)=>[withdraw
      ? statement(ctx,`INSERT INTO policy_withdrawals(code,version_id,actor_id,reason,withdrawn_at)
          SELECT code,id,?,?,? FROM policy_versions WHERE id=? AND ${committed}`,ctx.actor.id,reason,now,id,event)
      : statement(ctx,`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
          SELECT ?,?,?,?,? WHERE ${committed}`,id,outcome,ctx.actor.id,reason,now,event),
      ...approved ? indexClauses(ctx.db,id,approved.body_sha256,approved.body,approved.title,event) : [],
      ...commitStops(ctx,stops,event)],
  }));
}

export async function policies(ctx: Context, bucket: R2Bucket, path: string[], url: URL, embeddings?:Fetcher) {
  if (await auditorGrantFor(ctx.db,ctx.actor.id)) return forbidden();
  const method = ctx.request.method;
  const [,id,action] = path;
  if (path.length===1 && method==='GET') return list(ctx,url);
  if (path.length===1 && method==='POST') return submitVersion(ctx,bucket);
  if (path.length===2 && id==='options' && method==='GET') return options(ctx);
  if (path.length===2 && id==='search' && method==='GET') return searchPolicies(ctx,url,embeddings);
  if (path.length===2 && id==='impact' && (method==='GET'||method==='POST')) return policyImpact(ctx,url);
  if (path.length===2 && id==='corrections' && (method==='GET'||method==='POST')) return policyCorrections(ctx,url);
  if (path.length===2 && id==='reviews' && (method==='GET'||method==='POST')) return policyReviews(ctx,url);
  if (path.length===2 && id==='links' && method==='GET') return policyLinkList(ctx,url);
  if (!uuid.test(id)) return missing();
  if (path.length===3 && action==='auto-reply' && method==='POST') return setClauseReply(ctx,id);
  if (path.length===4 && action==='clauses' && method==='GET' && clauseNumberPattern.test(path[3] ?? '')) {
    return detail(ctx,id,Number(path[3]));
  }
  if (path.length===2 && method==='GET') return detail(ctx,id);
  if (path.length===3 && action==='original' && method==='GET') return download(ctx,bucket,id);
  if (path.length===3 && action==='decision' && method==='POST') return decide(ctx,bucket,id);
  return missing();
}

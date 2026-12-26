import { intakeSource } from './channel-demo.js';
import { choice, field, forbidden, invalid, json } from './http.js';
import { statement, type Context } from './store.js';

// The coarse category still feeds existing lists, SLA and reporting. It is
// independent of the three-level classification recorded at intake.
type Profile = Pick<Context,'company'>;
export function definitions(ctx:Profile) {
  return {version:ctx.company?.classificationVersion ?? '1',tree:ctx.company?.classificationTree ?? defaultTree};
}
const topics = [
  ['pc','PCの不具合','PC issues','device'],
  ['mobile','モバイル機器の不具合','Mobile device issues','device'],
  ['network','ネットワーク・Webサイト接続の不具合','Network or website connectivity','network'],
  ['app','アプリの不具合','Application issues','software'],
  ['mail','Outlook/電子メールの不具合','Outlook or email issues','software'],
  ['teams','Teams（会議含む）不具合','Teams or meeting issues','software'],
  ['security','セキュリティに関する不具合・問合せ','Security concerns','other'],
  ['other','その他操作問合せ等','Other questions','other'],
] as const;

const defaultTree: Record<string, Record<string, string[]>> = {
  ハードウェア: {
    PC:['HP PROBOOK','SurfaceGO','標準外PC'], 'ACアダプタ/ケーブル':[], モニター:[], マウス:[],
    キーボード:[], バッテリー:[], モバイル端末:['iPhone','iPad','携帯電話'], モバイルルーター:[],
    'プリンタ・複合機':[], その他:[],
  },
  ソフトウェア: {
    OS:['Windows10','Windows11','MacOS'], Office:['Excel','Word','PowerPoint','Outlook','その他'],
    ブラウザ:['Edge','Chrome','FireFox'], オンライン会議ツール:['Teams','Zoom'],
    セキュリティ関連:['Trend Micro Apex One','PC Check Cloud'], その他:['その他ソフトウェア'],
  },
  システム: {
    社内ポータル:[], クラウドシステム:[], '人事・給与':[], '財務・会計':[], '生産・購買':[], BI:[],
    営業:[], 研究開発:[], 顧客管理:[], その他:['その他システム'],
  },
  ネットワーク: {
    DHCP:[], DNS:[], VPN:[], 無線LAN:[], 有線LAN:[], リモートアクセス:[], プロキシ:[], ルーター:[], スイッチ:[], その他:[],
  },
  サーバー:{}, データベース:{},
};

const appRules = [
  { names:['SAP','b-ridge'], group:'app-lg' },
  { names:['SSRS','Alchemia'], group:'app-cs' },
  { names:['Open Approval','UnitBase','Shirase'], review:true },
  { names:['NET.プリント','製剤見本','資材受発注','DI-NET','ブドウ糖オーダー','営業ポータル'], department:'営業管理' },
  { names:['Docu Sign','会社代表署名'], department:'法務' },
  { names:['楽楽精算','TT work flow'], department:'ファイナンス' },
  { names:['SmartHR','GLOPLA LMS','e-Pay','SECOM'], department:'人事' },
  { names:['Biznet','Amazon'], department:'購買' },
];
export const applicationNames = appRules.flatMap(rule=>rule.names);
const applications = appRules.flatMap(rule => rule.names.map(name => ({name, department:rule.department, review:rule.review})));
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g,'');

function allowedTargets(ctx: Context, grants = ctx.company?.proxies) {
  return grants && ctx.actor.role !== 'requester' && Object.hasOwn(grants,ctx.actor.id) ? grants[ctx.actor.id] : [];
}

type Target = { id:string; name:string; email:string | null; department:string | null };
export async function proxyTargets(ctx:Context, scope:'catalog'|'incident') {
  const ids = allowedTargets(ctx,scope==='catalog' ? ctx.company?.catalogProxies ?? {} : ctx.company?.proxies);
  return ids.length ? (await statement(ctx, `SELECT id,name,email,department FROM users
    WHERE active=1 AND role='requester' AND id IN (${ids.map(() => '?').join(',')}) ORDER BY name,id`, ...ids)
    .all<Target>()).results : [];
}

export async function incidentOptions(ctx: Context) {
  const targets = await proxyTargets(ctx,'incident');
  const {version,tree} = definitions(ctx);
  const apps = applications.map(app => ({...app,contact:app.department && ctx.company?.contacts?.[app.department]?.email}));
  return json({ version, topics:topics.map(([id,label,en]) => ({id,label,en})), applications:apps, tree, targets,
    ...(ctx.company?.channelDemo ? {channelCompany:ctx.company.id,remote:ctx.actor.role==='requester'} : {}),
    priorities:ctx.company?.priorities });
}

export const intakeFields = ['intakeVersion','topic','application','classification','subcategory','item','onBehalfOf','channel','channelCompany','messageId'];

export function classificationPath(ctx:Profile, body:Record<string,unknown>) {
  const {tree,version} = definitions(ctx);
  if (body.intakeVersion !== version) invalid('受付項目を再読み込みしてください。');
  const path: string[] = [];
  let choices = Object.keys(tree);
  for (const key of ['classification','subcategory','item']) {
    const value = body[key];
    if (value === undefined || value === '') {
      if (path.length && choices.length) invalid('分類を確認してください。');
      choices = [];
      continue;
    }
    path.push(choice(value,choices));
    if (path.length === 1) choices = Object.keys(tree[path[0]]);
    if (path.length === 2) choices = tree[path[0]][path[1]];
  }

  return path;
}

export function intakeRoute(ctx: Profile, body: Record<string, unknown>) {
  const {version} = definitions(ctx);
  const topic = topics.find(([id]) => id === body.topic);
  if (!topic) return invalid('問い合わせ内容を選択してください。');
  const [id,label,en,category] = topic;
  if (id !== 'app' && body.application !== undefined)
    invalid('問い合わせ内容に合わない項目です。');

  const path = classificationPath(ctx,body);
  const application = id === 'app' ? field(body.application,'アプリ名',100) : null;
  const rule = application && appRules.find(r => r.names.some(name => normalize(name) === normalize(application)));
  const group = id === 'security' ? 'security' : (rule && rule.group) || 'helpdesk';
  const department = (rule && rule.department) || null;
  const contact = department ? ctx.company?.contacts?.[department] : undefined;
  const review = !application ? null : !rule ? 'unknown' : rule.review ? 'pending' : department && !contact ? 'missing_contact' : null;

  return {category,group,contact,snapshot:{version,topic:id,label,en,application,path,department,contact:contact?.email,review}};
}

export async function proxyRequester(ctx:Context,value:unknown) {
  const id=field(value,'依頼対象者',80);
  if (!allowedTargets(ctx).includes(id)) forbidden();
  const target=await statement(ctx,`SELECT id,name,department,version,authz_version FROM users
    WHERE id=? AND active=1 AND role='requester'`,id)
    .first<Pick<Target,'id'|'name'|'department'> & {version:number;authz_version:number}>();
  if (!target) forbidden();
  return target;
}

export async function readIntake(ctx: Context, body: Record<string, unknown>) {
  const route = intakeRoute(ctx,body);
  const target = body.onBehalfOf===undefined ? null : await proxyRequester(ctx,body.onBehalfOf);
  const {channel,event}=await intakeSource(ctx,body,!!target);
  const snapshot = { ...(ctx.company?.channelDemo ? {channel} : {}),...route.snapshot, proxy:!!target };
  return { ...route, target, snapshot, event };
}

// The business snapshot remains in ticket_intakes. The audit detail keeps only
// fixed choices/booleans; the old operations.detail intake stays readable for
// tickets created before that table existed.
export function auditIntakeSnapshot(snapshot: Record<string, unknown>) {
  return {
    version: snapshot.version,
    topic: snapshot.topic,
    path: snapshot.path,
    department: snapshot.department,
    review: snapshot.review,
    channel: snapshot.channel,
    proxy: snapshot.proxy,
  };
}

export function ticketIntakeJsonSql(alias: string) {
  return `coalesce((SELECT snapshot_json FROM ticket_intakes ti WHERE ti.ticket_id=${alias}.id),
    (SELECT json_extract(o.detail,'$.intake') FROM operations o
      WHERE o.target_id=${alias}.id AND o.action='ticket.create' LIMIT 1))`;
}

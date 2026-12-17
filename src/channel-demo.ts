import { choice, field, forbidden, invalid, json, missing, uuid } from './http.js';
import { committed, statement, type Context } from './store.js';

// The requester selects a case explicitly. Rank its title locally so an
// unfinished Teams message never needs to be sent to this endpoint.
const ownCase = `t.requester_id=u.id AND t.parent_ticket_id IS NULL
  AND t.kind='incident' AND t.merged_into_id IS NULL`;

export async function teamsCases(ctx:Context) {
  if (!ctx.company?.intake || !ctx.company.channelDemo) return missing();
  if (ctx.actor.role!=='requester') return forbidden();
  const {results}=await statement(ctx,`SELECT t.id,t.number,t.title,t.status,t.version,
      i.state AS incident_state,t.updated_at
    FROM users u JOIN surf_destinations d ON d.user_id=u.id AND d.channel='teams' AND d.active=1
    JOIN tickets t ON ${ownCase} JOIN surf_incidents i ON i.ticket_id=t.id
    WHERE u.id=? AND u.role='requester' AND u.active=1 AND u.authz_version=?
    ORDER BY t.updated_at DESC,t.number DESC LIMIT 20`,ctx.actor.id,ctx.actor.authz_version).all();
  return json({company:ctx.company.id,user:ctx.actor.id,authz:ctx.actor.authz_version,cases:results});
}

// Authenticated local simulation only. The session identifies the sender.
// Thread references are the sender's own message, delivered notice or selected incident.
export async function inbound(ctx:Context,body:Record<string,unknown>,reply=false) {
  if (!ctx.company?.channelDemo || ctx.actor.role!=='requester' || body.channelCompany!==ctx.company.id) forbidden();
  const channel=choice(body.channel,['teams','email'] as const);
  const messageId=field(body.messageId,'メッセージID',160);
  const replyTo=reply ? field(body.inReplyTo,'返信元',170) : null;
  const active=`EXISTS (SELECT 1 FROM surf_destinations d JOIN users recipient ON recipient.id=d.user_id
    WHERE d.user_id=? AND d.channel=? AND d.active=1 AND recipient.active=1 AND recipient.role='requester')`;
  const sender=[ctx.actor.id,channel];
  if (!await statement(ctx,`SELECT 1 WHERE ${active}`,...sender).first()) forbidden();
  let ticketId:string|null=null;
  let caseVersion:number|null=null;
  if (replyTo?.startsWith('case:')) {
    const [,id,version,...rest]=replyTo.split(':');
    if (channel!=='teams' || !ctx.company?.intake || !uuid.test(id??'') ||
        !/^[1-9]\d{0,9}$/.test(version??'') || rest.length) return missing();
    // Check ownership even on a replay. Version and open state guard only
    // a new write because the first reply itself changes the version.
    if (!await statement(ctx,`SELECT 1 FROM tickets t JOIN surf_incidents i ON i.ticket_id=t.id
      JOIN users u ON u.id=? WHERE t.id=? AND ${ownCase}`,ctx.actor.id,id).first()) return missing();
    ticketId=id;
    caseVersion=Number(version);
  } else if (replyTo) {
    const row=await statement(ctx,`SELECT ticket_id FROM surf_channel_messages
        WHERE user_id=? AND channel=? AND message_id=?
      UNION ALL SELECT m.target_id FROM delivery_messages m JOIN delivery_sink s ON s.message_id=m.id
        JOIN surf_destinations d ON d.user_id=m.recipient_user_id AND d.channel=m.channel
        JOIN surf_incidents i ON i.ticket_id=m.target_id
        WHERE m.recipient_user_id=? AND m.channel=? AND m.id=? AND m.status='delivered'
          AND m.target_type='ticket' AND d.active=1 AND d.address=m.address`,
      ...sender,replyTo.startsWith('in:')?replyTo.slice(3):null,
      ...sender,replyTo.startsWith('out:')?replyTo.slice(4):null).first<{ticket_id:string}>();
    if (!row) return missing();
    ticketId=row.ticket_id;
  }
  return {
    channel,messageId,replyTo,ticketId,
    key:[ctx.company.id,channel,messageId],
    gate:` AND ${active} AND NOT EXISTS (SELECT 1 FROM surf_channel_messages WHERE channel=? AND message_id=?)
      ${caseVersion ? ` AND ${ownCase} AND t.status IN ('open','pending') AND t.version=?
        AND EXISTS (SELECT 1 FROM surf_incidents i WHERE i.ticket_id=t.id AND i.state NOT IN ('resolved','closed'))` : ''}`,
    args:[...sender,channel,messageId,...(caseVersion ? [caseVersion] : [])],
    record:(event:string,id:string)=>statement(ctx,`INSERT INTO surf_channel_messages
      (channel,message_id,user_id,ticket_id,reply_to,event_id) SELECT ?,?,?,?,?,? WHERE ${committed}`,
      channel,messageId,ctx.actor.id,id,replyTo,event,event),
  };
}

export async function intakeSource(ctx:Context,body:Record<string,unknown>,proxy:boolean) {
  const channel=choice(body.channel??'portal',['portal','phone','chat','visit','email','teams'] as const);
  if (!ctx.company?.channelDemo && channel!=='portal') forbidden();
  if (channel==='email' || channel==='teams') {
    if (proxy) forbidden();
    return {channel,event:await inbound(ctx,body)};
  }
  if (body.messageId!==undefined || body.channelCompany!==undefined) invalid('受付元を確認してください。');
  if (channel!=='portal' && !proxy) forbidden();
  return {channel,event:null};
}

export async function channelThreads(ctx:Context,id:string) {
  if (!ctx.company?.channelDemo || ctx.actor.role!=='requester') return;
  const {results}=await statement(ctx,`WITH refs AS (
    SELECT i.channel,'in:' || i.message_id AS ref,o.occurred_at AS at,NULL AS notice,NULL AS delivery_order FROM surf_channel_messages i
      JOIN operations o ON o.event_id=i.event_id
      WHERE i.ticket_id=? AND i.user_id=?
    UNION ALL
    SELECT m.channel,'out:' || m.id,s.created_at,CASE WHEN m.channel='teams' THEN s.body END,s.rowid FROM delivery_messages m JOIN delivery_sink s ON s.message_id=m.id
      JOIN surf_destinations d ON d.user_id=m.recipient_user_id AND d.channel=m.channel AND d.active=1 AND d.address=m.address
      WHERE m.target_type='ticket' AND m.target_id=? AND m.recipient_user_id=? AND m.status='delivered'
        AND m.channel IN ('teams','email') AND s.address=m.address AND s.channel=m.channel)
    SELECT channel,ref,notice FROM (
      SELECT refs.channel,refs.ref,first_value(refs.notice) OVER (
        PARTITION BY refs.channel ORDER BY refs.notice IS NULL,refs.at DESC,refs.delivery_order DESC) AS notice,
        row_number() OVER (
        PARTITION BY refs.channel ORDER BY refs.at DESC,refs.ref DESC) AS rank
      FROM refs JOIN surf_destinations dest ON dest.channel=refs.channel
        AND dest.user_id=? AND dest.active=1
    ) WHERE rank=1`,id,ctx.actor.id,id,ctx.actor.id,ctx.actor.id)
    .all<{channel:string;ref:string;notice:string|null}>();
  if (!results.length) return;
  const teamsNotice=results.find(row=>row.channel==='teams')?.notice;
  return {company:ctx.company.id,...(teamsNotice ? {teamsNotice} : {}),refs:Object.fromEntries(results.map(row=>[row.channel,row.ref]))};
}

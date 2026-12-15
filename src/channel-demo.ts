import { choice, field, forbidden, invalid, missing } from './http.js';
import { committed, statement, type Context } from './store.js';

// Authenticated local simulation only. The session identifies the sender.
// Only a user's own inbound message or their delivered notice identifies a thread.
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
  if (replyTo) {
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
    gate:` AND ${active} AND NOT EXISTS (SELECT 1 FROM surf_channel_messages WHERE channel=? AND message_id=?)`,
    args:[...sender,channel,messageId],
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
    SELECT i.channel,'in:' || i.message_id AS ref,o.occurred_at AS at FROM surf_channel_messages i
      JOIN operations o ON o.event_id=i.event_id
      WHERE i.ticket_id=? AND i.user_id=?
    UNION ALL
    SELECT m.channel,'out:' || m.id,s.created_at FROM delivery_messages m JOIN delivery_sink s ON s.message_id=m.id
      JOIN surf_destinations d ON d.user_id=m.recipient_user_id AND d.channel=m.channel AND d.active=1 AND d.address=m.address
      WHERE m.target_type='ticket' AND m.target_id=? AND m.recipient_user_id=? AND m.status='delivered'
        AND m.channel IN ('teams','email'))
    SELECT channel,ref FROM (
      SELECT refs.channel,refs.ref,row_number() OVER (
        PARTITION BY refs.channel ORDER BY refs.at DESC,refs.ref DESC) AS rank
      FROM refs JOIN surf_destinations dest ON dest.channel=refs.channel
        AND dest.user_id=? AND dest.active=1
    ) WHERE rank=1`,id,ctx.actor.id,id,ctx.actor.id,ctx.actor.id)
    .all<{channel:string;ref:string}>();
  if (!results.length) return;
  return {company:ctx.company.id,refs:Object.fromEntries(results.map(row=>[row.channel,row.ref]))};
}

import {contractAuditorClear} from './asset-contracts.js';
import {ticketParticipant} from './company.js';
import {activeActor,committed,rows,statement,type Context} from './store.js';

// Include the 30th day before expiry. The expiry date itself is not a
// pre-expiry reminder. All date comparisons use the same Tokyo calendar day.
const eligible=`FROM asset_contracts c JOIN assets a ON a.id=c.asset_id
  JOIN support_groups g ON g.id=a.group_id AND g.active=1
  JOIN memberships member ON member.group_id=a.group_id
  JOIN users u ON u.id=member.user_id AND u.active=1 AND u.role IN ('agent','admin')
  JOIN surf_destinations d ON d.user_id=u.id AND d.channel='email' AND d.active=1
  WHERE c.kind IN ('support','lease') AND a.status<>'retired'
    AND c.expires_on>date(?,'+9 hours') AND c.expires_on<=date(?,'+9 hours','+30 days')
    AND ${ticketParticipant(true,'u.id')} AND ${contractAuditorClear} AND NOT EXISTS (
      SELECT 1 FROM surf_expiry_mail sent WHERE sent.contract_id=c.id AND sent.version=c.version
        AND sent.recipient=u.id AND sent.group_id=a.group_id)`;

export async function expiryCandidates(ctx:Context,now:string,limit:number) {
  if (!ctx.company) return [];
  return rows<{id:string;version:number;recipient:string;group_id:string;address:string}>(statement(ctx,
    `SELECT c.id,c.version,u.id AS recipient,a.group_id,d.address ${eligible}
      ORDER BY c.expires_on,c.id,u.id LIMIT ?`,now,now,limit));
}

// Revalidate the exact snapshot in the admin commit. A changed date, group,
// membership or destination cannot redirect the old notification.
export function sendExpiry(ctx:Context,candidates:Awaited<ReturnType<typeof expiryCandidates>>,event:string,now:string) {
  return statement(ctx,`INSERT INTO surf_expiry_mail
    (contract_id,version,recipient,group_id,address,expires_on,event_id,sent_at,subject,body)
    SELECT c.id,c.version,u.id,a.group_id,d.address,c.expires_on,?,?,
      CASE c.kind WHEN 'lease' THEN 'リース' ELSE 'サポート' END || '満了のお知らせ ' || c.expires_on,
      a.asset_tag || ' の契約期限は ' || c.expires_on || ' です。更新の要否を確認してください。' || char(10) || '#assets?id=' || a.id
    ${eligible} AND ${committed}
    AND (c.id,c.version,u.id,a.group_id,d.address) IN (
      SELECT json_extract(value,'$.id'),json_extract(value,'$.version'),json_extract(value,'$.recipient'),
        json_extract(value,'$.group_id'),json_extract(value,'$.address') FROM json_each(?))`,
    event,now,now,now,event,JSON.stringify(candidates));
}

export async function expiryInbox(ctx:Context) {
  if (!ctx.company || ctx.actor.role==='requester') return;
  const mail=await rows(statement(ctx,`SELECT m.subject,m.body,m.sent_at,m.expires_on,
      a.asset_tag,a.id AS asset_id,c.kind
    FROM surf_expiry_mail m JOIN users u ON ${activeActor} AND u.id=m.recipient
    JOIN asset_contracts c ON c.id=m.contract_id AND c.version=m.version
    JOIN assets a ON a.id=c.asset_id AND a.group_id=m.group_id
    JOIN support_groups g ON g.id=a.group_id AND g.active=1
    JOIN memberships mm ON mm.user_id=u.id AND mm.group_id=g.id
    WHERE a.status<>'retired' AND u.role IN ('agent','admin')
      AND ${ticketParticipant(true,'u.id')} AND ${contractAuditorClear}
      AND c.expires_on>date('now','+9 hours')
    ORDER BY c.expires_on,c.id LIMIT 51`,ctx.actor.id));
  return {items:mail.slice(0,50),truncated:mail.length>50};
}

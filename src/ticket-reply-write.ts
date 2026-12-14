import { committed, statement, type Context } from './store.js';

// All staff replies use the same version bump and normal SLA and delivery triggers.
export function replyStatements(ctx:Context,event:string,now:string,id:string,message:string,
  visibility:'public'|'private',citationId:string|null=null,citationVersion:number|null=null) {
  return [
    statement(ctx, `INSERT INTO replies
      (id,ticket_id,author_id,visibility,body,created_at,article_id,article_version)
      SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,
    event, id, ctx.actor.id, visibility, message, now, citationId, citationVersion, event),
    statement(ctx, `UPDATE tickets SET updated_at = ?, version = version + 1
      WHERE id = ? AND ${committed} AND ? = 'public'`, now, id, event, visibility),
  ];
}

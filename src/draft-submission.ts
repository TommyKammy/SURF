import type { CatalogFormField } from './catalog-publication.js';
import { commit, committed, statement, type Context } from './store.js';

export type SubmissionContext = Context & {
  draft?: {id:string; reviewId:string; hash:string; revision:number};
};
import { clock, run } from './external-intake.js';
export { clock, run };
export const owner = `u.id=d.recipient_id AND u.active=1 AND u.role='requester'
  AND u.department=d.department AND u.authz_version=d.authz`;
export const pending = `d.state='draft' AND d.expires_at>${clock}`;

export function supportsDraft(fields:CatalogFormField[]) {
  return fields.some(f=>f.key==='subject' && f.required && f.type==='text' && !f.visibleWhen)
    && !fields.some(f=>f.approvalOnly);
}

export function eligible(ctx:Context,id:string,revision:number) {
  return {
    gate: `SELECT 1 FROM surf_request_drafts d JOIN users u ON ${owner}
      JOIN catalog_items i ON i.item_id=d.item_id AND i.current_revision=?
      JOIN catalog_revisions v ON v.item_id=i.item_id AND v.revision=i.current_revision
      JOIN support_groups g ON g.id=v.fulfillment_group_id AND g.active=1 AND g.id=d.group_id
      WHERE d.id=? AND u.id=? AND u.name=? AND ${pending} AND ${run}`,
    gateArgs:[revision,id,ctx.actor.id,ctx.actor.name,ctx.company!.id,ctx.company!.run],
  };
}

// Both manager routing and direct approval consume the draft in the
// catalog.submit transaction. Replays never re-run either write.
export function commitSubmission(ctx:SubmissionContext, command:Parameters<typeof commit>[1]) {
  if (!ctx.draft) return commit(ctx,command);
  const {id,reviewId,hash,revision}=ctx.draft;
  const guard=eligible(ctx,id,revision);
  return commit(ctx,{
    ...command,
    gate:`SELECT 1 WHERE EXISTS (${command.gate}) AND EXISTS (${guard.gate}
      AND EXISTS (SELECT 1 FROM operations o WHERE o.event_id=? AND o.action='draft.review'
        AND o.actor_id=u.id AND o.target_id=d.id AND json_extract(o.detail,'$.hash')=?
        AND json_extract(o.detail,'$.expiresAt')>${clock}))`,
    gateArgs:[...command.gateArgs,...guard.gateArgs,reviewId,hash],
    detail:`json_set(${command.detail ?? "'{}'"},'$.draftId',?,'$.draftReview',?)`,
    detailArgs:[...(command.detailArgs ?? []),id,reviewId],
    write:(event,at)=>[...command.write(event,at),statement(ctx,`
      UPDATE surf_request_drafts SET state='submitted',version=version+1,request_id=?,
        submitted_revision=?,updated_at=?,decision_event=?,review_id=?
      WHERE id=? AND ${committed}`,command.target,revision,at,event,reviewId,id,event)],
  });
}

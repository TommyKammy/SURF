import { restoreAutomationDraft, type AutomationDefinition } from '../vendor/draflow-automation/index.mjs';
import { contractAuditorClear } from './asset-contracts.js';
import { incidentContract, validateDefinition } from './draflow-catalog.js';
import { scanDraflow } from './draflow-runner.js';
import { auditorGrantFor } from './governance.js';
import { conflict, forbidden, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import { activeActor, commit, committed, replayed, rows, statement, type Context } from './store.js';

const admin = `SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin' AND ${contractAuditorClear}`;
type Draft = {id:string; version:number; draft:string; published:number; enabled:number; restored_from:number|null};

async function history(ctx:Context,id:string) {
  const data = await rows<{definition:string;restored_from:number|null}>(statement(ctx,
    'SELECT definition,restored_from FROM surf_df_publications WHERE id=? ORDER BY revision',id));
  return data.map(row => ({definition:JSON.parse(row.definition) as AutomationDefinition,restoredFrom:row.restored_from}));
}

async function read(ctx:Context) {
  const id = new URL(ctx.request.url).searchParams.get('id');
  if (id && id !== 'new' && !uuid.test(id)) return missing();
  const list = await rows<{id:string;event:string;operation:string}>(statement(ctx,
    `SELECT id,json_extract(draft,'$.event') AS event,json_extract(draft,'$.operation') AS operation
     FROM surf_df_drafts ORDER BY rowid`));
  const selected = id ?? list[0]?.id;
  const row = selected && selected !== 'new'
    ? await statement(ctx,'SELECT * FROM surf_df_drafts WHERE id=?',selected).first<Draft>() : null;
  if (selected && selected !== 'new' && !row) return missing();
  const draft = row ? JSON.parse(row.draft) : {
    schema:'draflow.automation',schemaVersion:1,id:crypto.randomUUID(),revision:1,
    event:'waiting_user',wait:{afterMs:86400000,key:'record',cancel:{event:'replied',key:'record'}},
    operation:'notice',arguments:{body:{value:'ご確認のうえ、チケットにご返信ください。'}},
  };
  const published = await history(ctx,draft.id);
  const jobs = await rows(statement(ctx,`SELECT j.revision,t.number,j.status,j.reason,j.due,j.occurred
    FROM surf_df_jobs j JOIN tickets t ON t.id=j.ticket_id WHERE j.automation=?
    ORDER BY j.occurred DESC,j.rowid DESC LIMIT 30`,draft.id));
  if (!await statement(ctx,admin,ctx.actor.id).first()) return forbidden();
  return json({...await incidentContract(),list,draft,version:row?.version ?? 0,
    enabled:!!row?.enabled,restoredFrom:row?.restored_from,published,jobs});
}

async function change(ctx:Context,kind:string) {
  const editing = kind==='save' || kind==='publish';
  const body = await jsonInput(ctx.request,['id','version',...(editing ? ['definition'] : kind==='restore' ? ['from'] : [])]);
  const id = body.id;
  if (typeof id!=='string' || !uuid.test(id)) return invalid('自動化IDを確認してください。');
  const version = integer(body.version,0,Number.MAX_SAFE_INTEGER);
  const action = 'draflow.'+kind;
  const replay = await replayed(ctx,action,body);
  if (replay) return json(replay);
  const row = await statement(ctx,'SELECT * FROM surf_df_drafts WHERE id=?',id).first<Draft>();
  if ((row?.version ?? 0)!==version) return conflict();
  const published = row?.published ?? 0;
  const revision = published+1;
  const from = kind==='restore' ? integer(body.from,1,published) : row?.restored_from ?? null;
  const publish = kind==='publish';
  let draft:AutomationDefinition | undefined;
  if (editing) {
    draft = await validateDefinition(body.definition);
    if (draft.id!==id || draft.revision!==revision) return conflict();
  } else if (kind==='restore' && from) {
    const revisions = (await history(ctx,id)).map(item => item.definition);
    if (revisions.length!==published) return conflict();
    draft = restoreAutomationDraft(revisions,from,{id,revision});
  } else if (!row?.enabled) return conflict();

  return json(await commit(ctx,{
    action,target:id,input:body,
    gate:`${admin} AND coalesce((SELECT version FROM surf_df_drafts WHERE id=?),0)=?`,
    gateArgs:[ctx.actor.id,id,version],
    detail:"json_object('revision',?,'restoredFrom',?,'version',?)",
    detailArgs:[kind==='pause' ? published : revision,from,version+1],
    write:(event) => {
      if (!draft) return [
        statement(ctx,`UPDATE surf_df_drafts SET enabled=0,version=version+1 WHERE id=? AND ${committed}`,id,event),
        statement(ctx,`UPDATE surf_df_jobs SET status='canceled',reason='paused',operation=?
          WHERE automation=? AND status='pending' AND ${committed}`,event,id,event),
      ];
      const next = publish ? {...draft,revision:revision+1} : draft;
      const writes = [statement(ctx,`INSERT INTO surf_df_drafts(id,version,draft,published,enabled,restored_from)
        SELECT ?,?,?,?,?,? WHERE ${committed} ON CONFLICT(id) DO UPDATE SET version=excluded.version,
        draft=excluded.draft,published=excluded.published,enabled=excluded.enabled,restored_from=excluded.restored_from`,
      id,version+1,JSON.stringify(next),publish ? revision : published,publish ? 1 : row?.enabled ?? 0,publish ? null : from,event)];
      if (publish) writes.push(statement(ctx,`INSERT INTO surf_df_publications
        (id,revision,definition,publisher,authz_version,restored_from,operation) SELECT ?,?,?,?,?,?,? WHERE ${committed}`,
      id,revision,JSON.stringify(draft),ctx.actor.id,ctx.actor.authz_version,from,event,event));
      return writes;
    },
  }));
}

export async function draflowRoute(ctx:Context,path:string[]) {
  if (!ctx.company) return missing();
  if (ctx.actor.role!=='admin' || await auditorGrantFor(ctx.db,ctx.actor.id)) return forbidden();
  if (ctx.request.method==='POST' && path.length===3 && path[2]==='scan') {
    await jsonInput(ctx.request,[]);
    return json(ctx.company.intake ? await scanDraflow(ctx,ctx.company.id) : {processed:0});
  }
  if (!ctx.company.intake) return missing();
  if (ctx.request.method==='GET' && path.length===2) return read(ctx);
  if (ctx.request.method==='POST' && path.length===3 && ['save','publish','restore','pause'].includes(path[2])) {
    return change(ctx,path[2]);
  }
  return missing();
}

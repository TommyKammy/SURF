import { restoreAutomationDraft, type AutomationDefinition } from '@draflow/automation';
import { contractAuditorClear } from './asset-contracts.js';
import { incidentContract, validateDefinition } from './draflow-catalog.js';
import { scanDraflow } from './draflow-runner.js';
import { auditorGrantFor } from './governance.js';
import { conflict, forbidden, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import { activeActor, actorSource, commit, committed, replayed, rows, statement, type Context } from './store.js';

const admin = (ctx: Context) => `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role='admin' AND ${contractAuditorClear}`;
type Draft = {id:string; version:number; draft:string; published:number; enabled:number; restored_from:number|null};

function canonicalValue(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalValue).join(',') + ']';
  const record = value as Record<string, unknown>;
  return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonicalValue(record[key])).join(',') + '}';
}

function definitionWithoutRevision(source: string): string | null {
  try {
    const value = JSON.parse(source) as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    delete value.revision;
    return canonicalValue(value);
  } catch { return null; }
}

async function history(ctx:Context,id:string) {
  const data = await rows<{definition:string;restored_from:number|null}>(statement(ctx,
    'SELECT definition,restored_from FROM surf_df_publications WHERE id=? ORDER BY revision',id));
  return data.map(row => ({definition:JSON.parse(row.definition) as AutomationDefinition,restoredFrom:row.restored_from}));
}

async function read(ctx:Context) {
  const id = new URL(ctx.request.url).searchParams.get('id');
  if (id && id !== 'new' && !uuid.test(id)) return missing();
  const rawList = await rows<{id:string;draft:string;event:string|null;operation:string|null;revision:number|null;published:number;enabled:number;
    published_event:string|null;published_operation:string|null;published_revision:number|null;published_definition:string|null}>(statement(ctx,
    `SELECT d.id,d.draft,
       json_extract(d.draft,'$.event') AS event,json_extract(d.draft,'$.operation') AS operation,
       json_extract(d.draft,'$.revision') AS revision,d.published,d.enabled,
       json_extract(p.definition,'$.event') AS published_event,
       json_extract(p.definition,'$.operation') AS published_operation,
       p.revision AS published_revision,p.definition AS published_definition
     FROM surf_df_drafts d
     LEFT JOIN surf_df_publications p ON p.id=d.id
       AND p.revision=(SELECT max(revision) FROM surf_df_publications WHERE id=d.id)
     ORDER BY d.rowid`));
  const list = rawList.map(({draft:rawDraft,published_definition,...row}) => {
    let draftChanged = false;
    if (row.published_revision !== null && published_definition) {
      const current = definitionWithoutRevision(rawDraft);
      const publishedValue = definitionWithoutRevision(published_definition);
      draftChanged = !current || !publishedValue || current !== publishedValue;
    }
    return {
      ...row,
      event: row.event ?? '',
      operation: row.operation ?? '',
      revision: row.revision ?? 1,
      draft_changed: draftChanged,
    };
  });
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
  if (!await statement(ctx,admin(ctx),ctx.actor.id).first()) return forbidden();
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
    // Retention deletion removes old revisions, so the history may have gaps.
    if (revisions.at(-1)?.revision!==published || !revisions.some(item => item.revision===from)) return conflict();
    draft = restoreAutomationDraft(revisions,from,{id,revision});
  } else if (!row?.enabled) return conflict();

  return json(await commit(ctx,{
    action,target:id,input:body,
    gate:`${admin(ctx)} AND coalesce((SELECT version FROM surf_df_drafts WHERE id=?),0)=?`,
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

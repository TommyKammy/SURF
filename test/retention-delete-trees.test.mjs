import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { site } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;
let mod;

async function loadModule() {
  if (mod) return mod;
  const result = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  mod = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
  return mod;
}

function ownDescendants(edges, rootTable) {
  const byParent = new Map();
  for (const edge of edges) {
    if (edge.mode !== 'own') continue;
    if (!byParent.has(edge.parent)) byParent.set(edge.parent, []);
    byParent.get(edge.parent).push(edge.child);
  }
  const descendants = new Set();
  const queue = [rootTable];
  while (queue.length) {
    const current = queue.shift();
    for (const child of byParent.get(current) ?? []) {
      if (descendants.has(child)) continue;
      descendants.add(child);
      queue.push(child);
    }
  }
  return descendants;
}

async function insertOp(db, when) {
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?, 'admin', ?, 'tree.setup', 'tree', 'h', '{}', ?, ?)`)
    .bind(id, 'tree-' + id, 'tree-' + id, when).run();
  return id;
}

async function setupTree(t, label, treeRoot, seed) {
  const mod = await loadModule();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const s = await site(t, `rt-tree-${label}`, { retention: { delete: true } });
  const cookie = await s.login('admin');
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const session = createHash('sha256').update(token).digest('hex');
  await s.db.prepare('UPDATE local_sessions SET expires_at=? WHERE token=?').bind(4_102_444_800, session).run();
  const actor = await s.db.prepare(
    "SELECT id,role,name,department,authz_version FROM users WHERE id='admin'").first();
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES ('rt-tree-${label}-prev','admin','rt-tree-${label}-prev','retention.run','retention:scan','h','{}','c',?)`)
    .bind(new Date(nowMs - 2 * DAY).toISOString()).run();
  const suffixA = `tree-${label}-a`;
  const suffixB = `tree-${label}-b`;
  const shared = await seed.shared(s, { nowMs, nowIso, old, label });
  const rootA = `${suffixA}-root`;
  const rootB = `${suffixB}-root`;
  await seed.roots(s, { rootA, rootB, suffixA, suffixB, shared, nowMs, nowIso, old });
  await seed.children(s, { rootA, rootB, suffixA, suffixB, shared, nowMs, nowIso, old });
  const tree = ownDescendants(mod.RETENTION_EDGES, treeRoot);
  assert.ok(tree.size > 0, `${label} tree is empty`);
  const tables = [treeRoot, ...tree];
  const snapshot = async (needle) => {
    const result = {};
    for (const table of tables) {
      const rows = (await s.db.prepare(`SELECT * FROM "${table}"`).all()).results
        .filter((row) => JSON.stringify(row).includes(needle))
        .map((row) => JSON.stringify(row)).sort();
      if (rows.length) result[table] = rows;
    }
    return result;
  };
  const beforeA = await snapshot(suffixA);
  const beforeB = await snapshot(suffixB);
  for (const table of tree) {
    assert.ok((beforeA[table]?.length ?? 0) > 0, `${label} fixture missing ${table} for expired root`);
    assert.ok((beforeB[table]?.length ?? 0) > 0, `${label} fixture missing ${table} for live root`);
  }
  const request = new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: '{}',
  });
  const response = await mod.retentionScan({
    db: s.db, actor, request, correlation: crypto.randomUUID(), session,
    company: { id: `rt-tree-${label}`, mode: 'demo', retention: { delete: true } },
  }, { now: nowMs });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.deletion.state, 'ran');
  assert.equal(body.deletion.failed, 0, JSON.stringify(body.deletion));
  const checkRows = async (table, id) => {
    const info = (await s.db.prepare(`PRAGMA table_info("${table}")`).all()).results;
    const column = info.some((row) => row.name === 'id')
      ? 'id'
      : String(info.find((row) => Number(row.pk) > 0)?.name ?? 'id');
    return Boolean(await s.db.prepare(`SELECT 1 FROM "${table}" WHERE "${column}"=?`).bind(id).first());
  };
  assert.equal(await checkRows(seed.rootTable ?? treeRoot, rootA), false, `${label} expired root remains`);
  assert.equal(await checkRows(seed.rootTable ?? treeRoot, rootB), true, `${label} live root deleted`);
  const afterA = await snapshot(suffixA);
  for (const table of tree) {
    assert.equal(afterA[table]?.length ?? 0, 0, `${label} leftover in ${table}`);
  }
  assert.deepEqual(await snapshot(suffixB), beforeB, `${label} live root rows changed`);
  assert.equal((await s.db.prepare('PRAGMA foreign_key_check').all()).results.length, 0);
  assert.equal((await s.db.prepare('PRAGMA quick_check').first()).quick_check, 'ok');
  assert.equal(Number((await s.db.prepare('SELECT count(*) AS n FROM retention_expired').first()).n), 0);
  assert.equal(Number((await s.db.prepare('SELECT count(*) AS n FROM retention_checks').first()).n), 0);
}

before(async () => { await loadModule(); });

test('request ownership tree deletes every own descendant row', async (t) => {
  await setupTree(t, 'request', 'catalog_requests', {
    async shared(s, { old }) {
      const cat = await s.db.prepare(
        'SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
      return { cat, source: 'email' };
    },
    async roots(s, { rootA, rootB, shared, nowIso, old }) {
      const insert = (id, state, when) => s.db.prepare(`INSERT INTO catalog_requests
        (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?)`).bind(
        id, shared.cat.item_id, shared.cat.revision, 'requester', 'manager', 'service-owner',
        1, 1, state, old, when,
      ).run();
      await insert(rootA, 'rejected', old);
      await insert(rootB, 'rejected', nowIso);
    },
    async children(s, { rootA, rootB, suffixA, suffixB, shared, nowIso, old }) {
      const seed = async (rootId, suffix, when) => {
        const id = (name) => `${name}-${suffix}`;
        const ops = [];
        const op = async () => { const event = await insertOp(s.db, when); ops.push(event); return event; };
        const deliveryEvent = id('delivery-event');
        const message = id('message');
        await s.db.batch([
          s.db.prepare(`INSERT INTO catalog_submissions(request_id,content_version,answers_json,submitted_at)
            VALUES (?,1,'{}',?)`).bind(rootId, old),
          s.db.prepare(`INSERT INTO catalog_approvals
            (request_id,content_version,step,actor_id,decision,reason,event_id,decided_at)
            VALUES (?,1,'manager','manager','approve','',?,?)`).bind(rootId, await op(), old),
          s.db.prepare(`INSERT INTO catalog_request_steps
            (request_id,content_version,step_index,step_key,step_title,step_kind,approver_id,actor_id,delegated_from,
             authority,decision,reason,route_digest,workflow_digest,event_id,decided_at)
            VALUES (?,1,0,'s','t','fixed','manager','manager',NULL,'direct','approve','','r','w',?,?)`)
            .bind(rootId, await op(), old),
          s.db.prepare(`INSERT INTO catalog_approver_handovers
            (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
            VALUES (?,1,0,'manager','agent',?)`).bind(rootId, old),
          s.db.prepare(`INSERT INTO surf_fulfillment_pins(request_id,revision) VALUES (?,1)`).bind(rootId),
          s.db.prepare(`INSERT INTO surf_manager_queue
            (id,item_id,catalog_revision,requester_id,answers_json,state,created_at,updated_at,
             submit_event,finish_event,approver_id,version,content_version)
            VALUES (?,?,?,'requester','{}','routing',?,?,?,NULL,NULL,1,1)`)
            .bind(rootId, shared.cat.item_id, shared.cat.revision, old, old, await op()),
          s.db.prepare(`INSERT INTO surf_owner_resets(request_id,version,occurred_at) VALUES (?,1,?)`)
            .bind(rootId, old),
          s.db.prepare(`INSERT INTO surf_request_read_holds(request_id,requester_id,version)
            VALUES (?,'requester',1)`).bind(rootId),
          s.db.prepare(`INSERT INTO surf_request_read_releases
            (request_id,client,source,viewer,coverage,authz,event_id)
            VALUES (?,'c','monitor','requester','group',1,?)`).bind(rootId, await op()),
          s.db.prepare(`INSERT INTO surf_routing_resets(request_id,version,reason,occurred_at,sync_event)
            VALUES (?,1,'manager',?,?)`).bind(rootId, old, await op()),
          s.db.prepare(`INSERT INTO surf_case_links(source,external_ref,kind,target_id)
            VALUES (?,?,'request',?)`).bind('tree-' + suffix, id('case-ref'), rootId),
          s.db.prepare(`INSERT INTO attachments
            (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
            VALUES (?,'request',?,'admin','a.txt','text/plain',1,?,'public','pending',?,?)`)
            .bind(id('att'), rootId, 'a'.repeat(64), id('staging'), old),
          s.db.prepare(`INSERT INTO chat_threads
            (source,user_id,thread_key,target_type,target_id,origin,created_at)
            VALUES (?,?,?,'catalog_request',?,'intake',?)`)
            .bind('slack', 'requester', id('thread'), rootId, old),
          s.db.prepare(`INSERT INTO delivery_events
            (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
            VALUES (?,'ticket.created','catalog_request',?,'admin','{}',?,?)`)
            .bind(deliveryEvent, rootId, id('dedupe'), old),
          s.db.prepare(`INSERT INTO delivery_event_dispatches
            (event_id,dispatched_at,message_count,consumer_id) VALUES (?,?,1,'test')`)
            .bind(deliveryEvent, old),
          s.db.prepare(`INSERT INTO delivery_messages
            (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
             target_label,dedupe_key,status,attempts,next_attempt_at,delivered_at,created_at,updated_at)
            VALUES (?,?,'email','requester','Req','r@example.test','s','b','catalog_request',?,'t',?,'delivered',1,?,?,?,?)`)
            .bind(message, deliveryEvent, rootId, id('msg-dedupe'), old, old, old, old),
          s.db.prepare(`INSERT INTO delivery_attempts
            (message_id,attempt,consumer_id,outcome,detail,occurred_at) VALUES (?,1,'test','delivered','{}',?)`)
            .bind(message, old),
          s.db.prepare(`INSERT INTO delivery_sink
            (id,message_id,channel,address,subject,body,detail,created_at)
            VALUES (?,?,'email','r@example.test','s','b','{}',?)`)
            .bind(id('sink'), message, old),
          s.db.prepare(`INSERT INTO surf_mail_decisions(message_id,event_id) VALUES (?,?)`)
            .bind(message, await op()),
          s.db.prepare(`INSERT INTO inbox_reads
            (user_id,target_type,target_id,target_version,event_key,read_at)
            VALUES ('requester','catalog_request',?,1,'',?)`).bind(rootId, old),
          s.db.prepare(`INSERT INTO integration_inbound_messages
            (id,source,external_message_id,thread_key,sender,sender_user_id,subject,body,request_hash,
             ticket_id,reply_id,status,created_at,catalog_request_id,delivery_message_id)
            VALUES (?,?,?,?,?,'admin','s','b','h',NULL,NULL,'decision_recorded',?,?,?)`)
            .bind(id('inbound'), shared.source, id('external'), id('inbound-thread'), 'sender',
              old, rootId, message),
        ]);
      };
      await seed(rootA, suffixA, old);
      await seed(rootB, suffixB, nowIso);
    },
  });
});

test('change ownership tree deletes every own descendant row', async (t) => {
  await setupTree(t, 'change', 'changes', {
    async shared(s, { nowIso }) {
      const ticket = 'tree-change-support-ticket';
      await s.db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,resolved_at,kind)
        VALUES (?,'requester','support','detail','other',1,1,'open','helpdesk','agent','',?,?,NULL,'incident')`)
        .bind(ticket, nowIso, nowIso).run();
      const asset = 'tree-change-support-asset';
      await s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
        VALUES (?,?,?,'device','in_use','helpdesk',?,?)`)
        .bind(asset, 'TREE-CHANGE-ASSET', 'asset', nowIso, nowIso).run();
      return { ticket, asset };
    },
    async roots(s, { rootA, rootB, shared, nowIso, old }) {
      const insert = (id, state, created, updated, finished) => insertOp(s.db, nowIso).then((event) =>
        s.db.prepare(`INSERT INTO changes
          (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,title,purpose,impact,risk,
           implementation_plan,test_plan,backout_plan,planned_start,planned_end,snapshot_hash,created_at,updated_at,finished_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
          id, shared.ticket, 'agent', 'admin', 'platform-agent', 'service-owner', event, state,
          't', 'p', 'i', 'low', 'plan', 'test', 'backout', old,
          new Date(Date.parse(old) + DAY).toISOString(), 'a'.repeat(64), created, updated, finished,
        ).run());
      await insert(rootA, 'completed', old, old, old);
      await insert(rootB, 'draft', nowIso, nowIso, null);
    },
    async children(s, { rootA, rootB, suffixA, suffixB, shared, nowIso, old }) {
      const seed = async (rootId, suffix, when) => {
        const id = (name) => `${name}-${suffix}`;
        const approval = id('approval');
        const result = id('result');
        const op = () => insertOp(s.db, when);
        await s.db.batch([
          s.db.prepare(`INSERT INTO change_approvals
            (id,change_id,revision,snapshot_hash,approver_id,requested_by,requested_event_id,expires_at,created_at)
            VALUES (?,?,1,?,'admin','agent',?,?,?)`)
            .bind(approval, rootId, 'b'.repeat(64), await op(), new Date(Date.parse(when) + 30 * DAY).toISOString(), when),
          s.db.prepare(`INSERT INTO change_decisions
            (id,approval_id,change_id,revision,decision,reason,actor_id,event_id,decided_at)
            VALUES (?,?,?,1,'approve','','admin',?,?)`)
            .bind(id('decision'), approval, rootId, await op(), when),
          s.db.prepare(`INSERT INTO change_results
            (id,change_id,revision,approval_id,snapshot_hash,outcome,summary,test_results,backout_performed,
             backout_summary,external_changes,started_at,finished_at,actor_id,event_id)
            VALUES (?,?,1,?,?,'completed','s','t',0,'',0,?,?,'admin',?)`)
            .bind(result, rootId, approval, 'c'.repeat(64), when, when, await op()),
          s.db.prepare(`INSERT INTO change_reviews
            (id,change_id,result_id,decision,root_cause,lessons,prevention,reviewer_id,event_id,reviewed_at)
            VALUES (?,?,?,'accepted','r','l','p','admin',?,?)`)
            .bind(id('review'), rootId, result, await op(), when),
          s.db.prepare(`INSERT INTO change_backouts
            (id,change_id,result_id,status,summary,actor_id,event_id,occurred_at)
            VALUES (?,?,?,'completed','s','admin',?,?)`)
            .bind(id('backout'), rootId, result, await op(), when),
          s.db.prepare(`INSERT INTO change_revisions
            (change_id,revision,snapshot,snapshot_hash,reason,actor_id,event_id,created_at)
            VALUES (?,1,'{}',?,'r','admin',?,?)`)
            .bind(rootId, 'd'.repeat(64), await op(), when),
          s.db.prepare(`INSERT INTO change_assets(change_id,asset_id,asset_version,linked_by,linked_at)
            VALUES (?,?,1,'admin',?)`).bind(rootId, shared.asset, when),
          s.db.prepare(`INSERT INTO inbox_reads
            (user_id,target_type,target_id,target_version,event_key,read_at)
            VALUES ('requester','change',?,1,'',?)`).bind(rootId, when),
        ]);
      };
      await seed(rootA, suffixA, old);
      await seed(rootB, suffixB, nowIso);
    },
  });
});

test('asset ownership tree deletes every own descendant row', async (t) => {
  await setupTree(t, 'asset', 'assets', {
    async shared(s, { nowIso }) {
      const ticket = 'tree-asset-support-ticket';
      await s.db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,resolved_at,kind)
        VALUES (?,'requester','support','detail','other',1,1,'open','helpdesk','agent','',?,?,NULL,'incident')`)
        .bind(ticket, nowIso, nowIso).run();
      const spare = 'tree-asset-support-spare';
      await s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
        VALUES (?,?,?,'device','in_use','helpdesk',?,?)`)
        .bind(spare, 'TREE-ASSET-SPARE', 'spare', nowIso, nowIso).run();
      return { ticket, spare };
    },
    async roots(s, { rootA, rootB, nowIso, old }) {
      const insert = (id, status, when) => s.db.prepare(`INSERT INTO assets
        (id,asset_tag,name,category,status,group_id,created_at,updated_at)
        VALUES (?,?,?,'device',?,'helpdesk',?,?)`)
        .bind(id, id.toUpperCase(), id, status, old, when).run();
      await insert(rootA, 'retired', old);
      await insert(rootB, 'in_use', nowIso);
      await s.db.prepare(
        "INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('assets',?,?)")
        .bind(rootA, old).run();
    },
    async children(s, { rootA, rootB, suffixA, suffixB, shared, nowIso, old }) {
      const seed = async (rootId, suffix, when) => {
        const id = (name) => `${name}-${suffix}`;
        const op = () => insertOp(s.db, when);
        const attachment = id('cert-attachment');
        await s.db.batch([
          s.db.prepare(`INSERT INTO attachments
            (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
            VALUES (?,'ticket',?,'admin','cert.txt','text/plain',1,?,'public','pending',?,?)`)
            .bind(attachment, shared.ticket, 'e'.repeat(64), id('cert-staging'), when),
          s.db.prepare(`INSERT INTO asset_relations(source_id,target_id,type,created_by,created_at)
            VALUES (?,?,'depends_on','admin',?)`).bind(rootId, shared.spare, when),
          s.db.prepare(`INSERT INTO asset_tickets(asset_id,ticket_id,linked_by,linked_at)
            VALUES (?,?,'admin',?)`).bind(rootId, shared.ticket, when),
          s.db.prepare(`INSERT INTO surf_certificates(asset_id,kind,attachment_id,sha256,event_id)
            VALUES (?,'erase',?,?,?)`).bind(rootId, attachment,
            (suffix.endsWith('a') ? 'f' : '1').repeat(64), await op()),
          s.db.prepare(`INSERT INTO surf_equipment(asset_id,kind,product,department)
            VALUES (?,'pc','product','IT')`).bind(rootId),
          s.db.prepare(`INSERT INTO surf_moves
            (asset,before_values,proposed,created,source,state,decision,resolved)
            VALUES (?,'{}','{}',?,'tree','rejected',?,?)`).bind(rootId, when, await op(), when),
          s.db.prepare(`INSERT INTO surf_substitutes(issued,original,spare,holder,returned)
            VALUES (?,?,?,'requester',?)`).bind(await op(), rootId, shared.spare, await op()),
        ]);
      };
      await seed(rootA, suffixA, old);
      await seed(rootB, suffixB, nowIso);
    },
  });
});

test('inventory count ownership tree deletes every own descendant row', async (t) => {
  await setupTree(t, 'count', 'surf_counts', {
    async shared(s, { nowIso }) {
      const asset = 'tree-count-support-asset';
      await s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
        VALUES (?,?,?,'device','in_use','helpdesk',?,?)`)
        .bind(asset, 'TREE-COUNT-ASSET', 'asset', nowIso, nowIso).run();
      return { asset };
    },
    async roots(s, { rootA, rootB, nowIso, old }) {
      const created = await insertOp(s.db, nowIso);
      const closedA = await insertOp(s.db, nowIso);
      const closedB = await insertOp(s.db, nowIso);
      await s.db.batch([
        s.db.prepare(`INSERT INTO surf_counts(id,title,opened,created_by,closed,closed_by)
          VALUES (?, 'count', ?, ?, ?, ?)`).bind(rootA, old, created, old, closedA),
        s.db.prepare(`INSERT INTO surf_counts(id,title,opened,created_by,closed,closed_by)
          VALUES (?, 'count', ?, ?, ?, ?)`).bind(rootB, nowIso, created, nowIso, closedB),
      ]);
    },
    async children(s, { rootA, rootB, suffixA, suffixB, shared, nowIso, old }) {
      const seed = async (rootId, suffix, when) => {
        const id = (name) => `${name}-${suffix}`;
        const op = () => insertOp(s.db, when);
        await s.db.batch([
          s.db.prepare(`INSERT INTO surf_count_items
            (campaign,asset,baseline,expected,status,note,revision,last_event,needs_refresh)
            VALUES (?,?,'{}','{}','waiting','',1,?,0)`).bind(rootId, shared.asset, await op()),
          s.db.prepare(`INSERT INTO surf_inspections
            (event_id,campaign,asset,revision,outcome,memo)
            VALUES (?,?,?,1,'verified','')`).bind(await op(), rootId, shared.asset),
          s.db.prepare(`INSERT INTO surf_count_mail
            (campaign,asset,revision,recipient,address,kind,subject,body,sent,event_id)
            VALUES (?,?,1,'admin','admin@example.test','request','s','b',?,?)`)
            .bind(rootId, shared.asset, when, await op()),
        ]);
      };
      await seed(rootA, suffixA, old);
      await seed(rootB, suffixB, nowIso);
    },
  });
});

test('policy ownership tree deletes every own descendant row', async (t) => {
  await setupTree(t, 'policy', 'policy_versions', {
    async shared() { return { grants: { a: 9201, b: 9202 } }; },
    async roots(s, { rootA, rootB, suffixA, suffixB, nowIso, old }) {
      const insert = (id, code, effective, created) => s.db.prepare(`INSERT INTO policy_versions
        (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
         allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
         reviewer_id,created_at)
        VALUES (?,?,1,'e','title','owner',?,NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
        .bind(id, code, effective, 'policies/' + id, 'a'.repeat(64), 'body', 'b'.repeat(64),
          'admin', 'manager', created).run();
      await insert(rootA, `TREE-CODE-${suffixA}`, '2019-01-01', old);
      await insert(rootB, `TREE-CODE-${suffixB}`, '2099-01-01', nowIso);
    },
    async children(s, { rootA, rootB, suffixA, suffixB, shared, nowIso, old }) {
      const seed = async (rootId, suffix, when, withdrawalWhen) => {
        const id = (name) => `${name}-${suffix}`;
        const code = `TREE-CODE-${suffix}`;
        await s.db.batch([
          s.db.prepare(`INSERT INTO policy_clauses(version_id,ordinal,body_sha256,heading,content)
            VALUES (?,1,?,'h','c')`).bind(rootId, 'c'.repeat(64)),
          s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
            VALUES (?,'approved','manager','',?)`).bind(rootId, when),
          s.db.prepare(`INSERT INTO policy_reply_grants(seq,event_id,version_id,ordinal,sha,enabled)
            VALUES (?,?,?,1,?,1)`).bind(
            suffix === suffixA ? shared.grants.a : shared.grants.b,
            await insertOp(s.db, when), rootId, 'd'.repeat(64)),
          s.db.prepare(`INSERT INTO policy_review_events(version_id,seq,event_id,assignee,action,note)
            VALUES (?,1,?,'admin','request','note')`).bind(rootId, await insertOp(s.db, when)),
          s.db.prepare(`INSERT INTO policy_withdrawals(code,version_id,actor_id,reason,withdrawn_at)
            VALUES (?,?,'admin','',?)`).bind(code, rootId, withdrawalWhen),
          s.db.prepare(`INSERT INTO policy_review_reads(user_id,version_id,seq,event_key,read_at)
            VALUES ('requester',?,1,'',?)`).bind(rootId, when),
        ]);
      };
      await seed(rootA, suffixA, old, old);
      await seed(rootB, suffixB, nowIso, nowIso);
    },
  });
});

test('integration job ownership tree deletes every own descendant row', async (t) => {
  await setupTree(t, 'integration', 'integration_jobs', {
    async shared(s) {
      const source = (await s.db.prepare('SELECT source FROM integration_connections LIMIT 1').first())?.source;
      assert.ok(source, 'integration connection fixture missing');
      return { source };
    },
    async roots(s, { rootA, rootB, suffixA, suffixB, shared, nowIso, old }) {
      const insert = (id, suffix, updated) => s.db.prepare(`INSERT INTO integration_jobs
        (id,source,kind,operation_key,request_hash,payload,external_id,state,attempts,max_attempts,
         next_attempt_at,last_error,result,created_by,created_at,updated_at)
        VALUES (?,?,'user.provision',?,'h','{}',NULL,'succeeded',1,3,?,NULL,'{}','admin',?,?)`)
        .bind(id, shared.source, 'op-' + suffix, updated, old, updated).run();
      await insert(rootA, suffixA, old);
      await insert(rootB, suffixB, nowIso);
    },
    async children(s, { rootA, rootB, suffixA, suffixB, nowIso, old }) {
      const seed = async (rootId, suffix, when) => {
        await s.db.prepare(`INSERT INTO integration_job_events(job_id,kind,actor_id,detail,occurred_at)
          VALUES (?,'created','admin','{}',?)`).bind(rootId, when).run();
      };
      await seed(rootA, suffixA, old);
      await seed(rootB, suffixB, nowIso);
    },
  });
});

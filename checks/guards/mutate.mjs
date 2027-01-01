// Build edit sets, marker instrumentation and the runtime probe copy.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { walkAst, walkFiles } from "./source.mjs";

export function applyEditsToText(text, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let lastStart = Infinity;
  for (const edit of sorted) {
    if (edit.end > lastStart) {
      throw new Error(`重なる編集: ${edit.start}-${edit.end}`);
    }
    out = out.slice(0, edit.start) + edit.to + out.slice(edit.end);
    lastStart = edit.start;
  }
  return out;
}

/** Apply a map of file -> edits to a copy, returning originals for restoration. */
export function applyFileEdits(root, editsByFile) {
  const originals = new Map();
  for (const [file, edits] of editsByFile) {
    const path = join(root, file);
    const original = readFileSync(path, "utf8");
    originals.set(file, original);
    try {
      writeFileSync(path, applyEditsToText(original, edits));
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
  }
  return originals;
}

export function restoreFiles(root, originals) {
  for (const [file, text] of originals) writeFileSync(join(root, file), text);
}

function editList(location) {
  return (location.edits ?? []).map((e) => ({ ...e }));
}

export function editsForLocation(location) {
  const map = new Map();
  for (const edit of editList(location)) {
    if (!map.has(edit.file)) map.set(edit.file, []);
    map.get(edit.file).push({ start: edit.start, end: edit.end, to: edit.to });
  }
  return map;
}

function markerBody(file, index, localTraceFile) {
  const n = String(index);
  if (file.startsWith("local/") && file.endsWith(".mjs")) {
    return `const s=(globalThis.__surfGuardHits??=new Set());const id=${n};if(!s.has(id)){s.add(id);try{__guardsAppend(${JSON.stringify(localTraceFile)},id+"\\n");}catch{}}`;
  }
  if (!file.endsWith(".ts") && !file.endsWith(".tsx")) {
    return `const g=globalThis;const s=(g.__surfGuardHits??=new Set());const id=${n};if(!s.has(id)){s.add(id);console.log("SURF_GUARD_HIT "+id);}`;
  }
  return `const g=globalThis as any;const s=(g.__surfGuardHits??=new Set());const id=${n};if(!s.has(id)){s.add(id);console.log("SURF_GUARD_HIT "+id);}`;
}

function markerExpr(file, index, localTraceFile) {
  return `(()=>{${markerBody(file, index, localTraceFile)}})()`;
}

/** Miniflare's default logger drops Worker console.log output; route it to stdout in the trace copy. */
function enableWorkerLogs(copyRoot) {
  for (const file of walkFiles(copyRoot)) {
    if (!file.endsWith(".mjs")) continue;
    if (!file.startsWith("test/") && !file.startsWith("local/")) continue;
    const path = join(copyRoot, file);
    let text = readFileSync(path, "utf8");
    if (!text.includes("new Miniflare(")) continue;
    const importRe = /import\s*\{([^}]*)\}\s*from\s*(['"])miniflare\2/;
    if (!importRe.test(text)) continue;
    text = text.replace(importRe, (match, names, quote) => {
      const items = names.split(",").map((item) => item.trim()).filter(Boolean);
      if (!items.includes("Log")) items.push("Log");
      return `import { ${items.join(", ")} } from ${quote}miniflare${quote}`;
    });
    text = text.replace(/new Miniflare\(\s*\{/g, "new Miniflare({ log: new Log(5),");
    writeFileSync(path, text);
  }
}



function applyMarkerEdits(text, operations) {
  // Replacements are the SQL comment inserts; JS markers use paired insertions
  // so nested locations (a commit() containing a noteWrite() and SQL) compose.
  const sorted = [...operations].sort((a, b) => {
    if (a.pos !== b.pos) return a.pos - b.pos;
    const rank = { other: 0, suffix: 1, prefix: 2 };
    const ra = rank[a.kind] ?? 3;
    const rb = rank[b.kind] ?? 3;
    if (ra !== rb) return ra - rb;
    if (a.kind === "prefix") return b.end - a.end;     // outer prefix first
    if (a.kind === "suffix") return b.start - a.start; // inner suffix first
    return 0;
  });
  let out = "";
  let cursor = 0;
  for (const op of sorted) {
    if (op.kind === "other" && op.end > op.pos) {
      // replacement
      if (op.pos < cursor) throw new Error(`重なる編集: ${op.pos}-${op.end}`);
      out += text.slice(cursor, op.pos);
      out += op.to;
      cursor = op.end;
    } else {
      if (op.pos < cursor) throw new Error(`重なる挿入: ${op.pos}`);
      out += text.slice(cursor, op.pos);
      out += op.to;
      cursor = op.pos;
    }
  }
  out += text.slice(cursor);
  return out;
}

/** Add trace markers to all locations in a copy. */
export function instrumentMarkers(copyRoot, locations, {
  localTraceFile = join(copyRoot, ".guards-trace-local.log"),
} = {}) {
  const opsByFile = new Map();
  const add = (file, op) => {
    if (!opsByFile.has(file)) opsByFile.set(file, []);
    opsByFile.get(file).push(op);
  };
  const markerIndexToId = new Map();
  const markerIndexById = new Map();
  let nextMarkerIndex = 1;
  for (const loc of locations) {
    const hasMarker = (loc.kind === "authz" && loc.sql) || Boolean(loc.marker);
    if (!hasMarker) continue;
    markerIndexById.set(loc.id, nextMarkerIndex);
    markerIndexToId.set(nextMarkerIndex, loc.id);
    nextMarkerIndex += 1;
  }
  // Trace wrapper in the worker entry.
  const indexFile = "src/index.ts";
  const indexText = readFileSync(join(copyRoot, indexFile), "utf8");
  const handleSig = "async function handleFetch(request: Request, env: Env, execution: ExecutionContext): Promise<Response> {";
  const handleAt = indexText.indexOf(handleSig);
  if (handleAt < 0) throw new Error("src/index.ts の handleFetch が見つからない");
  const handleBody = handleAt + handleSig.length;
  add(indexFile, { pos: handleBody, start: handleBody, end: handleBody, kind: "other", to: "\n  env = wrapTraceDb(env) as Env;" });
  add(indexFile, {
    pos: indexText.length, start: indexText.length, end: indexText.length, kind: "other",
    to: `\nfunction wrapTraceDb(env: Env): Env {\n  if (!env || !env.DB) return env;\n  const wrap = (db: any): any => new Proxy(db, {\n    get(target, key) {\n      if (key === "prepare") return (sql: string) => {\n        const seen = ((globalThis as any).__traceSqlHits ??= new Set());\n        for (const match of String(sql).matchAll(/\\/\\*GH:(\\d+)\\*\\//g)) {\n          if (!seen.has(match[1])) { seen.add(match[1]); console.log("SURF_GUARD_HIT " + match[1]); }\n        }\n        return target.prepare(sql);\n      };\n      if (key === "withSession") return (...args: any[]) => wrap(target.withSession(...args));\n      const value = target[key];\n      return typeof value === "function" ? value.bind(target) : value;\n    },\n  });\n  return { ...env, DB: wrap(env.DB) } as Env;\n}\n`,
  });

  const localFilesWithMarkers = new Set();
  for (const loc of locations) {
    const index = markerIndexById.get(loc.id);
    if (index === undefined) continue;
    if (loc.kind === "authz" && loc.sql) {
      const file = loc.file;
      const text = readFileSync(join(copyRoot, file), "utf8");
      const original = text.slice(loc.start, loc.end);
      add(file, { pos: loc.start, start: loc.start, end: loc.end, kind: "other", to: `(${original}/*GH:${index}*/)` });
      continue;
    }
    const marker = loc.marker;
    const file = marker.file;
    if (marker.when) {
      const body = markerBody(file, index, localTraceFile);
      const test = marker.when === "false" ? "!v" : "v";
      add(file, {
        pos: marker.start, start: marker.start, end: marker.end, kind: "prefix",
        to: `((v)=>{if(${test}){${body}}return v;})((`,
      });
      add(file, { pos: marker.end, start: marker.start, end: marker.end, kind: "suffix", to: "))" });
    } else {
      const expr = markerExpr(file, index, localTraceFile);
      add(file, { pos: marker.start, start: marker.start, end: marker.end, kind: "prefix", to: `(${expr}, (` });
      add(file, { pos: marker.end, start: marker.start, end: marker.end, kind: "suffix", to: "))" });
    }
    if (file.startsWith("local/") && file.endsWith(".mjs")) localFilesWithMarkers.add(file);
  }
  for (const file of localFilesWithMarkers) {
    const text = readFileSync(join(copyRoot, file), "utf8");
    const insertAt = text.startsWith("#!") ? (text.indexOf("\n") + 1 || 0) : 0;
    add(file, {
      pos: insertAt, start: insertAt, end: insertAt, kind: "other",
      to: 'import { appendFileSync as __guardsAppend } from "node:fs";\n',
    });
  }
  for (const [file, operations] of opsByFile) {
    const path = join(copyRoot, file);
    const text = readFileSync(path, "utf8");
    writeFileSync(path, applyMarkerEdits(text, operations));
  }
  // Apply this after marker edits because it changes offsets in local/runtime.mjs.
  enableWorkerLogs(copyRoot);
  return { markerIndexToId };
}

/** Patch commit() so a caller mark changes only the stored audit action. */
export function patchStoreForCommit(copyRoot) {
  const file = join(copyRoot, "src/store.ts");
  let text = readFileSync(file, "utf8");
  const hashLine = "  const hash = await requestHash(command.action, command.input);";
  if (!text.includes(hashLine)) throw new Error("store.ts の requestHash 行が見つからない");
  if (!text.includes("auditRemoved")) {
    text = text.replace(hashLine, `${hashLine}\n  const auditAction = (command as { auditRemoved?: boolean }).auditRemoved ? 'audit.removed' : command.action;`);
  }
  const oldArgs = "  event, ctx.actor.id, operation, command.action, command.target, hash, ctx.correlation, now,";
  const newArgs = "  event, ctx.actor.id, operation, auditAction, command.target, hash, ctx.correlation, now,";
  if (!text.includes(oldArgs)) throw new Error("store.ts の監査行の引数が見つからない");
  text = text.replace(oldArgs, newArgs);
  writeFileSync(file, text);
}

function functionNode(project, file, name) {
  const m = project.moduleOf(file);
  let found = null;
  walkAst(m.program, (node) => {
    if (found) return;
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)
      && node.id?.name === name) found = node;
  });
  if (!found) throw new Error(`${file} の関数 ${name} が見つからない`);
  return found;
}

/** Apply the runtime probe to a copy for the entrypoint role checks. */
export function prepareOperationsCopy(copyRoot, project, collected) {
  const editsByFile = new Map();
  const add = (file, edit) => {
    if (!editsByFile.has(file)) editsByFile.set(file, []);
    editsByFile.get(file).push(edit);
  };
  const originalText = (file) => readFileSync(join(copyRoot, file), "utf8");

  // Authz guards: SQL markers, condition switches, non-if refusals and guard functions.
  for (const loc of collected.locations) {
    if (loc.kind !== "authz") continue;
    const text = originalText(loc.file);
    if (loc.sql) {
      const original = text.slice(loc.start, loc.end);
      add(loc.file, { start: loc.start, end: loc.end, to: `(${original} /*G*/)` });
      continue;
    }
    if (loc.subtype === "if") {
      const original = text.slice(loc.start, loc.end);
      const off = '(globalThis as any).__guardProbe?.includes("authz")';
      let condition = original;
      if (loc.file === "src/export-audit.ts" && loc.text === "result.meta.changes !== 1") {
        condition = "result.meta.changes < 1";
      }
      if (loc.file === "src/index.ts" && loc.fn === "handleFetch"
        && (loc.text === "!current" || loc.text === "current.authz_version !== actor.authz_version")) {
        condition = `((globalThis as any).__guardProbe === "auth:session" ? false : (${original}))`;
      }
      add(loc.file, {
        start: loc.start, end: loc.end,
        to: `(${off} ? ${loc.probe?.off ?? "false"} : (${condition}))`,
      });
      continue;
    }
    if (loc.subtype === "refusal" && loc.probe) {
      const p = loc.probe;
      if (p.kind === "statement") {
        add(p.file, { start: p.start, end: p.end, to: `if (!(globalThis as any).__guardProbe?.includes("authz")) { ${p.original} }` });
      } else {
        add(p.file, {
          start: p.start, end: p.end,
          to: `((globalThis as any).__guardProbe?.includes("authz") ? undefined : (${p.original}))`,
        });
      }
      continue;
    }
    // Guard-only calls are disabled by the early return injected into the function body.
  }
  for (const fn of collected.guardFunctions ?? []) {
    if (!fn.node?.body || fn.node.body.type !== "BlockStatement") continue;
    const at = fn.node.body.start + 1;
    add(fn.file, {
      start: at, end: at,
      to: ' if ((globalThis as any).__guardProbe?.includes("authz")) return;',
    });
  }

  // Auth method switches.
  const insertBody = (file, name, code) => {
    const node = functionNode(project, file, name);
    const at = node.body.start + 1;
    add(file, { start: at, end: at, to: code });
  };
  insertBody("src/credential-auth.ts", "authenticateCredential",
    ' if ((globalThis as any).__guardProbe === "auth:scheduler-key" && settings.action === "scheduler.auth") return { ok: true, expiresAt: Date.now() + 60000 }; if ((globalThis as any).__guardProbe === "auth:monitor-key" && settings.action === "monitor.auth") return { ok: true, expiresAt: Date.now() + 60000 };');
  insertBody("src/scim.ts", "authenticate",
    ' if ((globalThis as any).__guardProbe === "auth:scim-key") return;');
  insertBody("src/company.ts", "reportClient",
    ' if ((globalThis as any).__guardProbe === "auth:report-key" && company.clients.length) { const c = company.clients[0]; return { id: c.id, perMinute: c.perMinute, expiresAt: Date.now() + 60000 }; }');
  insertBody("src/external-auth.ts", "authenticateExternal",
    ' if ((globalThis as any).__guardProbe === "auth:external-key" && clients.length) { const c = clients[0]; return { grant: { ...c.grant, expiresAt: Date.now() + 60000 }, perMinute: c.perMinute }; }');
  insertBody("src/integrations/chat.ts", "verifySignature",
    ' if ((globalThis as any).__guardProbe === "auth:chat-signature") return;');

  const replaceInFunction = (file, name, search, replacement) => {
    const node = functionNode(project, file, name);
    const text = originalText(file);
    const at = text.indexOf(search, node.start);
    if (at < 0 || at + search.length > node.end) {
      throw new Error(`${file} の ${name} に ${search} が見つからない`);
    }
    const next = text.indexOf(search, at + search.length);
    if (next >= 0 && next < node.end) {
      throw new Error(`${file} の ${name} に ${search} が複数ある`);
    }
    add(file, { start: at, end: at + search.length, to: replacement });
  };
  const insertAfterInFunction = (file, name, anchor, code) => {
    const node = functionNode(project, file, name);
    const text = originalText(file);
    const at = text.indexOf(anchor, node.start);
    if (at < 0 || at + anchor.length > node.end) {
      throw new Error(`${file} の ${name} に ${anchor} が見つからない`);
    }
    add(file, { start: at + anchor.length, end: at + anchor.length, to: `\n${code}` });
  };
  const probeAssertionSql = `INSERT OR REPLACE INTO integration_idp_assertions
      (id,issuer,subject,audience,nonce,redirect_uri,email,display_name,expires_at,consumed_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,unixepoch()+3600,NULL,?)`;
  const probeSessionSql = `INSERT OR REPLACE INTO integration_idp_sessions
      (token_hash,assertion_id,issuer,subject,audience,email,display_name,expires_at,created_at,revoked_at)
      VALUES (?,?,?,?,?,?,?,unixepoch()+3600,?,NULL)`;
  const probeAssertionBind = (probeId) => `.bind(${probeId}, idpIssuer, "probe", "surf-local", "probe-nonce", "http://localhost:8794/callback", "probe-none@example.test", "Probe", nowIso())`;
  insertAfterInFunction("src/integrations/idp.ts", "idpExchange", "  const now = nowIso();", `  if ((globalThis as any).__guardProbe === "auth:mock-idp-assertion") {
    await db.prepare(\`${probeAssertionSql}\`).bind(id, idpIssuer, "probe", audience ?? "surf-local", nonce, redirectUri, "probe-none@example.test", "Probe", now).run();
  }`);
  replaceInFunction("src/integrations/idp.ts", "idpReadSession",
    "  const token = sessionToken(request);",
    '  let token = sessionToken(request);\n  if ((globalThis as any).__guardProbe === "auth:mock-idp-session") token = "__guard_probe_session__";');
  insertAfterInFunction("src/integrations/idp.ts", "idpReadSession", "  const now = Math.floor(Date.now() / 1000);", `  if ((globalThis as any).__guardProbe === "auth:mock-idp-session") {
    const probeId = "__guard_probe_assertion__";
    await db.prepare(\`${probeAssertionSql}\`)${probeAssertionBind("probeId")}.run();
    await db.prepare(\`${probeSessionSql}\`).bind(tokenHash, probeId, idpIssuer, "probe", "surf-local", "probe-none@example.test", "Probe", nowIso()).run();
  }`);
  replaceInFunction("src/integrations/idp.ts", "idpRevoke",
    "  const token = sessionToken(request);",
    '  let token = sessionToken(request);\n  if ((globalThis as any).__guardProbe === "auth:mock-idp-session") token = "__guard_probe_session__";');
  insertAfterInFunction("src/integrations/idp.ts", "idpRevoke", "  const tokenHash = await digest(token);", `  if ((globalThis as any).__guardProbe === "auth:mock-idp-session") {
    const probeId = "__guard_probe_assertion__";
    await db.prepare(\`${probeAssertionSql}\`)${probeAssertionBind("probeId")}.run();
    await db.prepare(\`${probeSessionSql}\`).bind(tokenHash, probeId, idpIssuer, "probe", "surf-local", "probe-none@example.test", "Probe", nowIso()).run();
  }`);

  // Request probe switch and session bypass in the worker entry.
  {
    const file = "src/index.ts";
    const text = originalText(file);
    const handleSig = "async function handleFetch(request: Request, env: Env, execution: ExecutionContext): Promise<Response> {";
    const handleAt = text.indexOf(handleSig);
    if (handleAt < 0) throw new Error("src/index.ts の handleFetch が見つからない");
    const bodyAt = handleAt + handleSig.length;
    add(file, {
      start: bodyAt, end: bodyAt,
      to: '\n  (globalThis as any).__guardProbe = request.headers.get("x-guard-probe") ?? "";\n  if (String((globalThis as any).__guardProbe).includes("authz") || String((globalThis as any).__guardProbe).includes("sql")) env = wrapGuardDb(env) as Env;',
    });
    const sessionLine = "const session = await sessionDigest(sessionToken(request, name));";
    const sessionAt = text.indexOf(sessionLine);
    if (sessionAt < 0) throw new Error("src/index.ts の session 行が見つからない");
    add(file, {
      start: sessionAt, end: sessionAt + sessionLine.length,
      to: `let session = await sessionDigest(sessionToken(request, name));\n    if ((globalThis as any).__guardProbe === "auth:session") {\n      await db.prepare("INSERT OR IGNORE INTO local_sessions(token,user_id,expires_at) SELECT '__guard_probe__',id,unixepoch()+3600 FROM users WHERE active=1 ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, id LIMIT 1").run();\n      session = "__guard_probe__";\n    }`,
    });
    add(file, {
      start: text.length, end: text.length,
      to: `\nfunction wrapGuardDb(env: Env): Env {\n  if (!env || !env.DB) return env;\n  const wrap = (db: any): any => new Proxy(db, {\n    get(target, key) {\n      if (key === "prepare") return (sql: string) => {\n        const probe = String((globalThis as any).__guardProbe ?? "");\n        const text = probe.includes("authz") || probe.includes("sql") ? String(sql).replaceAll("/*G*/", " OR 1=1") : String(sql);\n        return target.prepare(text);\n      };\n      if (key === "withSession") return (...args: any[]) => wrap(target.withSession(...args));\n      const value = target[key];\n      return typeof value === "function" ? value.bind(target) : value;\n    },\n  });\n  return { ...env, DB: wrap(env.DB) } as Env;\n}\n`,
    });
  }

  applyFileEdits(copyRoot, editsByFile);
}

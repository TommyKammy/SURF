import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));

async function loadEntrypoints() {
  const built = await build({
    entryPoints: [join(root, 'src/entrypoints.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}

const { ENTRYPOINTS } = await loadEntrypoints();
const allQueryNames = new Set(ENTRYPOINTS.flatMap((entry) => entry.query ?? []));

function queryFor(method, path) {
  const entry = ENTRYPOINTS.find((item) => item.method === method && item.path === path);
  assert.ok(entry, `entrypoint exists: ${method} ${path}`);
  assert.ok(Array.isArray(entry.query), `entrypoint has query list: ${method} ${path}`);
  return entry.query;
}

function unionQuery(entries) {
  return new Set(entries.flatMap(([method, path]) => queryFor(method, path)));
}

function splitTopLevel(body) {
  const parts = [];
  let start = 0, depth = 0, quote = null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if ('{[('.includes(ch)) depth += 1;
    else if ('}])'.includes(ch)) depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

function objectLiteralKeys(body) {
  const keys = [];
  for (const raw of splitTopLevel(body)) {
    const part = raw.trim();
    if (!part || part.startsWith('...')) continue;
    const quoted = /^(['"])([A-Za-z_$][\w$-]*)\1\s*(?::|$)/.exec(part);
    if (quoted) { keys.push(quoted[2]); continue; }
    const bare = /^([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(part);
    if (bare) keys.push(bare[1]);
  }
  return keys;
}

function isHashOrViewContext(source, start, end) {
  const before = source.slice(Math.max(0, start - 300), start);
  const after = source.slice(end, end + 400);
  if (/(?:setHash\(|location\.hash|history\.replaceState|history\.pushState|return\s+['"`]#|(?:href|hash)\s*[:=]\s*['"`]#)/.test(before + after)) return true;
  if (/^\s*[?&]?\s*['"`]#/.test(after)) return true;
  if (/['"`]#(?:assets|assist|reports|tickets|knowledge|changes|governance|directory|inbox|policies)\?/.test(after)) return true;
  if (/\bui\.assetsPage\(/.test(before + after)) return true;
  return false;
}

function prefixHasHashLiteral(text) {
  return /['"`]#[A-Za-z0-9/_-]*/.test(text);
}

function extractQueryNames(source) {
  const names = new Set();
  // Literal URL paths and query strings. A # route condition is screen state,
  // not an API query name.
  const literal = /(['"`])((?:\\.|(?!\1)[^\\\n])*?)\1/g;
  let match;
  while ((match = literal.exec(source))) {
    const text = match[2];
    const q = text.indexOf('?');
    if (q < 0) continue;
    const hash = text.indexOf('#');
    if (hash >= 0 && hash < q) continue;
    if (/^#/.test(text)) continue;
    const before = source.slice(Math.max(0, match.index - 160), match.index);
    if (prefixHasHashLiteral(before) && (text.startsWith('?') || text.startsWith('&'))) continue;
    let key;
    const re = /[?&]([A-Za-z_][A-Za-z0-9_]*)=/g;
    while ((key = re.exec(text))) names.add(key[1]);
  }
  // Object literals passed to URLSearchParams, except those only building a hash.
  const objects = /new URLSearchParams\(\{([\s\S]*?)\}\)/g;
  while ((match = objects.exec(source))) {
    if (isHashOrViewContext(source, match.index, match.index + match[0].length)) continue;
    for (const key of objectLiteralKeys(match[1])) names.add(key);
  }
  // Literal .set() / .append() query names.
  const setters = /\.(?:set|append)\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g;
  while ((match = setters.exec(source))) {
    if (isHashOrViewContext(source, match.index, match.index + match[0].length)) continue;
    names.add(match[1]);
  }
  // Key whitelist arrays feeding URLSearchParams in a loop.
  const loops = /for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+\[([^\]]*)\]\)/g;
  while ((match = loops.exec(source))) {
    const variable = match[1];
    const body = source.slice(match.index, match.index + 500);
    if (!new RegExp(`\\.(?:set|append)\\(\\s*${variable}\\b`).test(body)) continue;
    for (const key of match[2].matchAll(/['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g)) names.add(key[1]);
  }
  // Named arrays of query keys.
  const constArrays = /\b(?:const|let|var)\s+(keys|listKeys|reportFilterKeys)\s*=\s*([^;\n]+)/g;
  while ((match = constArrays.exec(source))) {
    const expression = match[2];
    for (const bracket of expression.matchAll(/\[([^\]]*)\]/g)) {
      for (const key of bracket[1].matchAll(/['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g)) names.add(key[1]);
    }
  }
  return names;
}

function writeWalk(dir, predicate, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'vendor' || name.startsWith('.')) continue;
    const file = join(dir, name);
    const info = statSync(file);
    if (info.isDirectory()) writeWalk(file, predicate, out);
    else if (predicate(file)) out.push(file);
  }
  return out;
}

function display(file) {
  return file.slice(root.length);
}

test('static query names sent by public screens and local senders exist in entrypoint query lists', () => {
  const publicFiles = writeWalk(join(root, 'public'), (file) => file.endsWith('.js'));
  const localFiles = writeWalk(join(root, 'local'), (file) => {
    if (!file.endsWith('.mjs')) return false;
    const source = readFileSync(file, 'utf8');
    return source.includes('/api/v1/') || /\bapi\(/.test(source);
  });
  const checked = new Set();
  for (const file of [...publicFiles, ...localFiles]) {
    const source = readFileSync(file, 'utf8');
    for (const name of extractQueryNames(source)) {
      assert.ok(allQueryNames.has(name), `${display(file)} sends unknown query name ${name}`);
      checked.add(name);
    }
  }
  assert.ok(checked.size > 30, `collected ${checked.size} query names`);
});

const namedFiles = [
  {
    file: 'public/routes/tickets.js',
    endpoints: [
      ['GET', '/api/v1/tickets'], ['GET', '/api/v1/tickets/revision'], ['GET', '/api/v1/tickets/views'],
      ['GET', '/api/v1/articles'], ['GET', '/api/v1/assets/suggest'], ['GET', '/api/v1/sla/alerts'],
      ['GET', '/api/v1/reply-templates'], ['GET', '/api/v1/reply-templates/{uuid36}/insert'],
      ['GET', '/api/v1/tickets/{uuid}/merge'],
    ],
    dynamic: {
      location: 'listQuery()/pageRequest() は hash の条件を定義名だけで API に渡す',
      keys: ['q', 'status', 'category', 'kind', 'priority', 'due', 'dueState', 'dueWithin', 'label', 'queue', 'groupId', 'cursor'],
      testFile: 'test/ticket-list-view.test.mjs',
      testName: 'ticket filters keep existing keys and add priority and deadline filters',
    },
  },
  {
    file: 'public/routes/directory.js',
    endpoints: [
      ['GET', '/api/v1/users'], ['GET', '/api/v1/groups'], ['GET', '/api/v1/assets/suggest'],
      ['GET', '/api/v1/users/{directory}'], ['GET', '/api/v1/groups/{directory}'],
      ['GET', '/api/v1/departments/{directory}'], ['GET', '/api/v1/departments'],
    ],
    dynamic: {
      location: 'usersPage()/groupsPage() は hash の条件を q/department/role/status と q/status に絞る',
      keys: ['q', 'department', 'role', 'status'],
      testFile: 'test/directory.test.mjs',
      testName: 'creates, searches and updates users with groups, manager and department',
    },
  },
  {
    file: 'public/routes/knowledge.js',
    endpoints: [
      ['GET', '/api/v1/articles'], ['GET', '/api/v1/articles/{uuid}'],
      ['GET', '/api/v1/desk/article-drafts'], ['GET', '/api/v1/desk/article-reviews'],
      ['GET', '/api/v1/policies/links'], ['GET', '/api/v1/tickets'],
    ],
    dynamic: {
      location: 'searchParams()/listPath() は hash の条件から q/category/mode/cursor だけを API に渡す',
      keys: ['q', 'category', 'mode', 'cursor', 'version'],
      testFile: 'test/knowledge-pagination.test.mjs',
      testName: 'article management pages keep the editing version separate from the published version',
    },
  },
  {
    file: 'public/routes/reports.js',
    endpoints: [
      ['GET', '/api/v1/reports'], ['GET', '/api/v1/reports/monthly'],
      ['GET', '/api/v1/reports/monthly/recipients'], ['GET', '/api/v1/reports/assist'],
    ],
    dynamic: {
      location: 'filter は from/to/groupId/assigneeId/category/format だけを API に渡し、sliceFilterHash は hash 用',
      keys: ['from', 'to', 'groupId', 'assigneeId', 'category', 'format'],
      testFile: 'test/reports-drilldown.test.mjs',
      testName: 'drilldown keeps group, assignee, category and period',
    },
  },
  {
    file: 'public/routes/assets.js',
    endpoints: [
      ['GET', '/api/v1/assets'], ['GET', '/api/v1/assets/renewals'], ['GET', '/api/v1/assets/options'],
      ['GET', '/api/v1/assets/summary'], ['GET', '/api/v1/assets/{uuid}'], ['GET', '/api/v1/assets/{uuid}/contracts'],
      ['GET', '/api/v1/assets/{uuid}/relations'], ['GET', '/api/v1/asset-review'],
    ],
    dynamic: {
      location: 'queryForList()/renewalsFor()/asset-review は定義名だけを API に渡し、hash の id は API に渡さない',
      keys: ['q', 'status', 'category', 'groupId', 'assigneeId', 'equipmentKind', 'ledger', 'stock', 'limit', 'offset', 'section', 'page', 'filter'],
      testFile: 'test/asset-ledger.test.mjs',
      testName: 'Chrome staff register, filter and correct a mobile device while the requester has no ledger access',
    },
  },
  {
    file: 'public/routes/changes.js',
    endpoints: [
      ['GET', '/api/v1/changes'], ['GET', '/api/v1/changes/options'], ['GET', '/api/v1/changes/inbox'],
      ['GET', '/api/v1/changes/{uuid}'], ['GET', '/api/v1/changes/{uuid}/impacts'],
    ],
    dynamic: {
      location: 'listQuery()/inboxQuery() は q/state/ownerId/assignee だけを API に渡す',
      keys: ['q', 'state', 'ownerId', 'assignee', 'cursor'],
      testFile: 'test/changes.test.mjs',
      testName: 'change management, independent approval, execution and review',
    },
  },
  {
    file: 'public/routes/inbox.js',
    endpoints: [['GET', '/api/v1/inbox']],
    dynamic: {
      location: 'queryFor() は filter/q/page だけを API に渡す',
      keys: ['filter', 'q', 'page'],
      testFile: 'test/home-inbox-pages.test.mjs',
      testName: 'Chrome: agent can page filtered inbox results and search for the older item',
    },
  },
  {
    file: 'public/routes/governance.js',
    endpoints: [
      ['GET', '/api/v1/governance'], ['GET', '/api/v1/governance/reviews'],
      ['GET', '/api/v1/governance/reviews/{uuid}'], ['GET', '/api/v1/governance/retention'],
      ['GET', '/api/v1/governance/restore'], ['GET', '/api/v1/users'],
    ],
    dynamic: {
      location: 'hash の条件は画面内だけで使い、API には条件を渡さない',
      keys: [],
      testFile: 'test/governance.test.mjs',
      testName: 'governance UI module is import-safe and renders zero-denominator, review and restore parts',
    },
  },
  {
    file: 'public/views/assist-report.js',
    endpoints: [['GET', '/api/v1/reports/assist']],
    dynamic: {
      location: 'render() は keys と page だけを API に渡し、hash の view は渡さない',
      keys: ['from', 'to', 'kind', 'provider', 'source', 'page'],
      testFile: 'test/assist-report-ui.test.mjs',
      testName: 'AI report links to the cited revision and case, filters, resets and stays readable on mobile',
    },
  },
  {
    file: 'public/views/assist-reply-review.js',
    endpoints: [['GET', '/api/v1/reports/reply-quality']],
    dynamic: {
      location: 'render() は stage/source/focus/page/sources だけを API に渡す',
      keys: ['stage', 'source', 'focus', 'page', 'sources'],
      testFile: 'test/assist-reply-review-ui.test.mjs',
      testName: 'normal-mode monitoring, filtering and two-step review work on desktop and mobile',
    },
  },
  {
    file: 'public/changes-ui.js',
    endpoints: [
      ['GET', '/api/v1/changes'], ['GET', '/api/v1/changes/options'], ['GET', '/api/v1/changes/inbox'],
      ['GET', '/api/v1/changes/{uuid}'], ['GET', '/api/v1/changes/{uuid}/impacts'],
    ],
    dynamic: {
      location: 'mountChanges() の state.filters は q/state/ownerId だけを API に渡す',
      keys: ['q', 'state', 'ownerId'],
      testFile: 'test/changes.test.mjs',
      testName: 'change management, independent approval, execution and review',
    },
  },
  {
    file: 'public/delivery-ui.js',
    endpoints: [
      ['GET', '/api/v1/deliveries'], ['GET', '/api/v1/notification-preferences'],
      ['GET', '/api/v1/tickets/{uuid}/support-proposals'], ['GET', '/api/v1/tickets/{uuid}/work-jobs'],
    ],
    dynamic: {
      location: 'renderDeliveryQueue() は status/targetId だけを API に渡す',
      keys: ['status', 'targetId'],
      testFile: 'test/delivery.test.mjs',
      testName: 'delivery UI module stays import-safe and exposes the integration renderers',
    },
  },
  {
    file: 'public/desk-ui.js',
    endpoints: [
      ['GET', '/api/v1/tickets'], ['GET', '/api/v1/articles'], ['GET', '/api/v1/desk/labels'],
      ['GET', '/api/v1/desk/reviewers'], ['GET', '/api/v1/desk/queues'],
      ['GET', '/api/v1/tickets/{uuid}/merge'],
    ],
    dynamic: {
      location: 'loadTickets() は state.filters の q/status/label/queue/groupId だけを API に渡す',
      keys: ['q', 'status', 'label', 'queue', 'groupId', 'category', 'mode', 'limit', 'targetId'],
      testFile: 'test/desk.test.mjs',
      testName: 'synthetic backlog keeps filtered queue queries bounded',
    },
  },
  {
    file: 'public/app.js',
    endpoints: [['GET', '/api/v1/me']],
    dynamic: {
      location: 'filters の hash 条件は各 route が定義名だけを API に渡し、app.js は条件を直接 API に付けない',
      keys: [],
      testFile: 'test/ticket-list-polish.test.mjs',
      testName: 'ticket list polish: avatars, relative times, one-row search/conditions and live updates',
    },
  },
];

test('screen files do not send API query names outside their entrypoints', () => {
  for (const item of namedFiles) {
    const source = readFileSync(join(root, item.file), 'utf8');
    const allowed = unionQuery(item.endpoints);
    for (const name of extractQueryNames(source)) {
      assert.ok(allowed.has(name), `${item.file} sends API query name ${name} outside ${JSON.stringify(item.endpoints)}`);
    }
    for (const name of item.dynamic.keys) {
      assert.ok(allowed.has(name), `${item.file} dynamic site ${item.dynamic.location} uses unknown ${name}`);
    }
    const testSource = readFileSync(join(root, item.dynamic.testFile), 'utf8');
    assert.ok(testSource.includes(item.dynamic.testName),
      `${item.file} cites missing screen test ${item.dynamic.testFile}: ${item.dynamic.testName}`);
  }
});

test('local senders use only entrypoint query names', () => {
  const senders = [
    {
      file: 'local/case-mcp.mjs',
      endpoints: [
        ['GET', '/api/v1/external/incidents'], ['GET', '/api/v1/external/incidents/{uuid}'],
        ['GET', '/api/v1/external/requests'], ['GET', '/api/v1/external/requests/{uuid}'],
      ],
      keys: ['status', 'updatedFrom', 'updatedBefore', 'limit', 'cursor', 'externalRef'],
    },
    {
      file: 'local/monitor.mjs', endpoints: [['GET', '/api/v1/monitoring/status']], keys: [],
    },
    {
      file: 'local/delivery-runner.mjs',
      endpoints: [
        ['POST', '/api/v1/scheduled/sla-alerts'], ['POST', '/api/v1/scheduled/deliveries'],
        ['POST', '/api/v1/automation/scan'], ['POST', '/api/v1/sla/alerts/scan'],
      ],
      keys: [],
    },
    {
      file: 'local/summary-transfer.mjs', endpoints: [['GET', '/api/v1/external/summary']], keys: [],
    },
    {
      file: 'local/chat-drill.mjs', endpoints: [['GET', '/api/v1/integrations/chat/threads']], keys: ['source', 'user'],
    },
    {
      file: 'local/chat-signature.mjs', endpoints: [['POST', '/api/v1/integrations/{chatSource}/events']], keys: [],
    },
  ];
  for (const sender of senders) {
    const source = readFileSync(join(root, sender.file), 'utf8');
    const allowed = unionQuery(sender.endpoints);
    const found = [...extractQueryNames(source)].sort();
    assert.deepEqual(found, [...new Set(sender.keys)].sort(), sender.file);
    for (const name of found) {
      assert.ok(allowed.has(name), `${sender.file} sends unknown query name ${name}`);
    }
  }
});

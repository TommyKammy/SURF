import assert from 'node:assert/strict';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectAll, diffLocationLists } from '../checks/guards/collect.mjs';
import { applyEditsToText, prepareOperationsCopy } from '../checks/guards/mutate.mjs';
import { createProject } from '../checks/guards/source.mjs';
import {
  MAX_TEST_TIMEOUT_MS, MIN_TEST_TIMEOUT_MS, appendProgress, confirmFailure,
  createWorkerPool, loadProgress, pendingLocations, runMarkerTrace, startProgress,
  testTimeoutMs, withWorkerEdits,
} from '../checks/guards/runner.mjs';
import { basisOf, isCurrent, startingResults } from '../checks/guards/basis.mjs';
import { summarizeAuthMethod, unknownAuthMethods } from '../checks/guards/operations.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temps = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function writeFile(root, file, content) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function sample({ missingImport = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'guards-test-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries',
    '',
    '| ファイル | 用途 | 誰が使うか |',
    '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |',
    '',
  ].join('\n'));
  writeFile(dir, 'src/sample.ts', [
    'function requireAdmin(ctx: { role: string }) {',
    '  if (ctx.role !== "admin") forbidden();',
    '}',
    '',
    'export function read(ctx: { role: string }, ok: boolean, other: boolean) {',
    '  requireAdmin(ctx);',
    '  if (!ok || !other) forbidden();',
    '  return missing();',
    '}',
    '',
  ].join('\n'));
  writeFile(dir, 'src/audit.ts', [
    'async function recordExport(ctx: any) {',
    '  await statement(ctx, `INSERT INTO operations (event_id) VALUES (?)`, "e");',
    '}',
    '',
    'export async function save(ctx: any) {',
    '  await recordExport(ctx);',
    '  commit(ctx, { action: "x", target: "t", input: {}, gate: "SELECT 1", gateArgs: [], write: () => [] });',
    '}',
    '',
  ].join('\n'));
  writeFile(dir, 'local/operator.mjs', [
    ...(missingImport ? ['import { helper } from "./missing.mjs";'] : []),
    'export function run(ok, other) {',
    '  if (!ok || !other) throw new Error("stop");',
    ...(missingImport ? ['  return helper();'] : []),
    '}',
    '',
  ].join('\n'));
  writeFile(dir, 'local/direct.mjs', [
    'export function saveAudit(db) {',
    '  db.prepare("UPDATE tickets SET title = title");',
    '  return db.prepare(`INSERT INTO access_events (correlation_id) VALUES (?)`).bind("c");',
    '}',
    '',
  ].join('\n'));
  return dir;
}

const emptyConfig = () => ({
  except: [],
  together: [],
  authz: { notGuards: [] },
  stop: { excluded: [] },
});

test('collects the three kinds, splits ||, finds guard-only calls and direct inserts', () => {
  const dir = sample();
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const kinds = new Set(collected.locations.map((l) => l.kind));
  for (const kind of ['authz', 'audit', 'stop']) assert.ok(kinds.has(kind), kind);

  const ifParts = collected.locations.filter((l) => l.kind === 'authz' && l.subtype === 'if');
  // Each condition of a guard-only function is a place of its own, besides every call to it.
  assert.deepEqual(ifParts.map((l) => l.text).sort(), ['!ok', '!other', 'ctx.role !== "admin"']);

  const call = collected.locations.filter((l) => l.kind === 'authz' && l.subtype === 'call');
  assert.equal(call.length, 1);
  assert.match(call[0].text, /requireAdmin\(ctx\)/);

  const refusals = collected.locations.filter((l) => l.kind === 'authz' && l.subtype === 'refusal');
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].text, 'missing()');

  const commits = collected.locations.filter((l) => l.kind === 'audit' && l.subtype === 'commit');
  assert.equal(commits.length, 1);
  const writerCalls = collected.locations.filter((l) => l.kind === 'audit' && l.subtype === 'call');
  assert.equal(writerCalls.length, 1);
  assert.match(writerCalls[0].text, /recordExport\(ctx\)/);
  const inserts = collected.locations.filter((l) => l.kind === 'audit' && l.subtype === 'insert');
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].file, 'local/direct.mjs');

  const stops = collected.locations.filter((l) => l.kind === 'stop');
  assert.deepEqual(stops.map((l) => l.text).sort(), ['!ok', '!other']);

  const original = readFileSync(join(dir, 'local/direct.mjs'), 'utf8');
  const edited = applyEditsToText(original, inserts[0].edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.equal(/INSERT INTO access_events/.test(edited), false);
});

test('untraceable imports fail collection', () => {
  const dir = sample({ missingImport: true });
  const collected = collectAll(dir, emptyConfig());
  assert.ok(collected.problems.some((p) => p.includes('たどれない import')), collected.problems.join('\n'));
});

test('IDs do not depend on line numbers', () => {
  const dir = sample();
  const first = collectAll(dir, emptyConfig()).locations.map((l) => `${l.kind}\0${l.id}`).sort();
  for (const file of ['src/sample.ts', 'src/audit.ts', 'local/operator.mjs', 'local/direct.mjs']) {
    const path = join(dir, file);
    writeFileSync(path, `\n\n// shifted lines\n${readFileSync(path, 'utf8')}`);
  }
  const second = collectAll(dir, emptyConfig()).locations.map((l) => `${l.kind}\0${l.id}`).sort();
  assert.deepEqual(second, first);
});

test('stop follows the built bundle to its source, except for conditions of the web entry', () => {
  const dir = sample();
  writeFile(dir, 'local/operator.mjs', [
    'import { cleanup } from "../dist/index.js";',
    'export function run(ok) {',
    '  if (!ok) throw new Error("stop");',
    '  return cleanup(ok);',
    '}',
    '',
  ].join('\n'));
  writeFile(dir, 'dist/index.js', 'export function cleanup(a) { if (!a) throw new Error("built"); }\n');
  writeFile(dir, 'src/index.ts', [
    'import { cleanup, served } from "./work.js";',
    'export { cleanup };',
    'export default { fetch: (value: boolean) => served(value) };',
    '',
  ].join('\n'));
  writeFile(dir, 'src/work.ts', [
    'export function cleanup(left: boolean) { if (left) throw new Error("left"); }',
    'export function served(web: boolean) { if (web) throw new Error("web"); }',
    '',
  ].join('\n'));
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  assert.deepEqual(collected.locations.filter((l) => l.kind === 'stop').map((l) => `${l.file} ${l.text}`).sort(),
    ['local/operator.mjs !ok', 'src/work.ts left']);
});

test('an unused exception fails collection', () => {
  const dir = sample();
  const config = { ...emptyConfig(), except: [{ id: 'authz:not-present', reason: 'test' }] };
  const collected = collectAll(dir, config);
  assert.ok(collected.problems.some((p) => p.includes('使われていない例外')), collected.problems.join('\n'));
});

test('a double guard names an exact place and its other guard', () => {
  const dir = sample();
  const ids = collectAll(dir, emptyConfig()).locations.filter((l) => l.kind === 'stop').map((l) => l.id);
  const text = readFileSync(join(dir, 'local/operator.mjs'), 'utf8');
  const problemsOf = (together, except = []) => {
    const config = { ...emptyConfig(), except, together };
    return { config, problems: collectAll(dir, config).problems };
  };
  const good = problemsOf([{ ids: [ids[0]], with: [ids[1]], reason: 'same refusal' }]);
  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.config.together[0]._matched, [ids[0]]);
  assert.deepEqual(good.config.together[0]._extra.map((l) => l.id), [ids[1]]);

  const byText = problemsOf([{ ids: [ids[0]], with: [{ file: 'local/operator.mjs', from: text, to: '' }], reason: 'same refusal' }]);
  assert.deepEqual(byText.problems, []);
  assert.equal(byText.config.together[0]._extra[0].edits[0].end, text.length);

  const wrong = [
    [{ ids: [ids[0].slice(0, -2)], with: [ids[1]], reason: 'partial ID' }],
    [{ ids: [ids[0]], with: [], reason: 'no other guard' }],
    [{ ids: [ids[0]], with: ['stop:absent'], reason: 'unknown other guard' }],
    [{ ids: [ids[0]], with: [{ file: 'local/operator.mjs', from: 'not in the file', to: '' }], reason: 'unknown text' }],
    [{ ids: [ids[0]], with: [ids[1]], tests: ['test/absent.test.mjs'], reason: 'unknown test' }],
  ];
  for (const together of wrong) assert.notDeepEqual(problemsOf(together).problems, [], together[0].reason);
  assert.notDeepEqual(problemsOf([{ ids: [ids[0]], with: [ids[1]], reason: 'both' }],
    [{ id: ids[0], reason: 'both' }]).problems, []);
  assert.notDeepEqual(problemsOf([], [{ id: ids[0].slice(0, -2), reason: 'partial ID' }]).problems, []);
});

test('--check diff reports added and removed locations', () => {
  const existing = [
    { kind: 'authz', id: 'authz:src/a.ts:f:if:x#1' },
    { kind: 'stop', id: 'stop:local/a.mjs:run:condition:y#1' },
  ];
  const current = [
    'authz\0authz:src/a.ts:f:if:x#1',
    'authz\0authz:src/a.ts:f:if:added#1',
  ];
  const diff = diffLocationLists(current, existing);
  assert.deepEqual(diff.added, ['authz authz:src/a.ts:f:if:added#1']);
  assert.deepEqual(diff.removed, ['stop stop:local/a.mjs:run:condition:y#1']);
});

test('a failure is counted only when the same test fails twice', async () => {
  const named = name => ({ status: 1, timedOut: false, output: `not ok 1 - ${name}\n` });
  const runs = {
    fail: named('case A'), other: named('case B'), pass: { status: 0, timedOut: false, output: '' },
    timeout: { status: null, timedOut: true, output: '' },
    'load-error': { status: 1, timedOut: false, output: 'SyntaxError: broken\nnot ok 1 - test/a.test.mjs\n' },
    crash: { status: null, timedOut: false, output: '' },
  };
  const runSequence = (outcomes) => {
    let i = 0;
    return async () => {
      const value = outcomes[Math.min(i, outcomes.length - 1)];
      i += 1;
      return runs[value];
    };
  };
  assert.equal((await confirmFailure(runSequence(['fail', 'fail']))).found, true);
  assert.equal((await confirmFailure(runSequence(['fail', 'pass']))).found, false);
  assert.equal((await confirmFailure(runSequence(['fail', 'timeout']))).found, false);
  assert.equal((await confirmFailure(runSequence(['fail', 'load-error']))).found, false);
  assert.equal((await confirmFailure(runSequence(['fail', 'pass', 'fail']))).found, true);
  assert.equal((await confirmFailure(runSequence(['fail', 'pass', 'other']))).found, false);
  assert.equal((await confirmFailure(runSequence(['fail', 'other', 'other']))).found, false);
  for (const kind of ['load-error', 'crash', 'timeout']) {
    const outcome = await confirmFailure(runSequence([kind, kind]));
    assert.deepEqual([outcome.found, outcome.outcome], [false, kind]);
  }
  // A module that cannot be loaded inside a named test is not a failure of that test.
  const lazy = `not ok 1 - case A\n  ---\n  code: 'ERR_MODULE_NOT_FOUND'\n  ...\n`;
  const lazyRun = output => async () => ({ status: 1, timedOut: false, output });
  const lazyOnly = await confirmFailure(lazyRun(lazy));
  assert.deepEqual([lazyOnly.found, lazyOnly.outcome], [false, 'load-error']);
  const beside = await confirmFailure(lazyRun(`${lazy}not ok 2 - case B\n  ---\n  code: 'ERR_ASSERTION'\n  ...\n`));
  assert.equal(beside.found, true);
  const commonjs = lazy.replace('ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND');
  assert.equal((await confirmFailure(lazyRun(commonjs))).outcome, 'load-error');
  // A parent only repeats what its subtests reported.
  const parent = "not ok 1 - parent\n  ---\n  failureType: 'subtestsFailed'\n  ...\n";
  const indent = text => text.replace(/^(?=.)/gm, '    ');
  assert.equal((await confirmFailure(lazyRun(indent(lazy) + parent))).outcome, 'load-error');
  const patterns = [];
  const nested = await confirmFailure(async ({ extraArgs = [] } = {}) => {
    patterns.push(extraArgs);
    return { status: 1, timedOut: false, output: `    not ok 1 - child\n${parent}` };
  });
  assert.deepEqual([nested.found, patterns[1]], [true, ['--test-name-pattern=child|parent']]);
  // The same name under another parent is another test.
  const under = name => `# Subtest: ${name}\n    # Subtest: child\n    not ok 1 - child\n${parent.replace('parent', name)}`;
  const inTurn = names => { let i = 0; return async () => ({ status: 1, timedOut: false, output: under(names[i++]) }); };
  assert.equal((await confirmFailure(inTurn(['A', 'B', 'B']))).found, false);
  assert.equal((await confirmFailure(inTurn(['A', 'A']))).found, true);
  let calls = 0;
  const once = await confirmFailure(async () => { calls += 1; return runs.pass; });
  assert.equal(once.found, false);
  assert.equal(calls, 1);
  const seenArgs = [];
  let run = 0;
  const withNames = await confirmFailure(async ({ extraArgs = [] } = {}) => {
    seenArgs.push(extraArgs);
    run += 1;
    if (run === 1) {
      return { status: 1, timedOut: false, output: 'not ok 1 - named test\n' };
    }
    if (extraArgs.length) return { status: 0, timedOut: false, output: '' };
    return { status: 1, timedOut: false, output: 'not ok 1 - named test\n' };
  });
  assert.equal(withNames.found, true);
  assert.equal(seenArgs[1][0], '--test-name-pattern=named test');
  assert.equal(seenArgs.length, 3);
});

test('time limit is four times the unmarked passing time, between 90 seconds and 10 minutes', () => {
  assert.equal(testTimeoutMs(1000), MIN_TEST_TIMEOUT_MS);
  assert.equal(testTimeoutMs(30000), 120000);
  assert.equal(testTimeoutMs(100000), 400000);
  assert.equal(testTimeoutMs(200000), MAX_TEST_TIMEOUT_MS);
  assert.equal(testTimeoutMs(0), MIN_TEST_TIMEOUT_MS);
});

test('worker copies are reused and restored after each edit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guards-worker-root-'));
  const base = mkdtempSync(join(tmpdir(), 'guards-worker-base-'));
  temps.push(root, base);
  writeFile(root, 'src/store.ts', [
    'export async function commit(ctx: any, command: any, event: any, operation: any, requestHash: any, now: any) {',
    '  const hash = await requestHash(command.action, command.input);',
    '  write(',
    '  event, ctx.actor.id, operation, command.action, command.target, hash, ctx.correlation, now,',
    '  );',
    '}',
    '',
  ].join('\n'));
  writeFile(root, 'src/sample.ts', 'export const value = 1;\n');
  writeFile(root, 'dist/index.js', 'export const built = true;\n');
  writeFile(root, 'src/index.ts', "export { value } from './sample';\n");
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
  const pool = await createWorkerPool(root, base, 2);
  assert.equal(pool.length, 2);
  const worker = pool[0];
  const original = readFileSync(join(worker.dir, 'src/sample.ts'), 'utf8');
  const baseDist = readFileSync(join(worker.dir, 'dist/index.js'));
  // The copy is built from its own sources, not taken from an old bundle.
  assert.doesNotMatch(baseDist.toString('utf8'), /built/);
  const at = original.indexOf('1');
  const edit = new Map([['src/sample.ts', [{ start: at, end: at + 1, to: '2' }]]]);
  let firstValue = null;
  await withWorkerEdits(worker, edit, async () => {
    firstValue = readFileSync(join(worker.dir, 'src/sample.ts'), 'utf8');
    assert.match(firstValue, /value = 2/);
  });
  assert.equal(readFileSync(join(worker.dir, 'src/sample.ts'), 'utf8'), original);
  assert.deepEqual(readFileSync(join(worker.dir, 'dist/index.js')), baseDist);
  await assert.rejects(withWorkerEdits(worker, edit, async () => {
    writeFile(worker.dir, 'dist/index.js', 'changed');
    throw new Error('action failed');
  }), /action failed/);
  assert.equal(readFileSync(join(worker.dir, 'src/sample.ts'), 'utf8'), original);
  assert.deepEqual(readFileSync(join(worker.dir, 'dist/index.js')), baseDist);
  const second = await withWorkerEdits(worker, new Map([['src/sample.ts', [{ start: at, end: at + 1, to: '3' }]]]), async () => (
    readFileSync(join(worker.dir, 'src/sample.ts'), 'utf8')
  ));
  assert.match(second, /value = 3/);
  assert.equal(readFileSync(join(worker.dir, 'src/sample.ts'), 'utf8'), original);
});

test('a test that fails only while marked is traced once more', async () => {
  const root = sample();
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
  writeFile(root, 'src/index.ts', [
    'type Env = any; type ExecutionContext = any;',
    'export async function handleFetch(request: Request, env: Env, execution: ExecutionContext): Promise<Response> {',
    '  return new Response(null);', '}', '',
  ].join('\n'));
  copyFileSync(join(repo, 'local/runtime.mjs'), join(root, 'local/runtime.mjs'));
  const runs = join(root, 'runs.log');
  const body = fails => [
    "import assert from 'node:assert/strict';", "import { appendFileSync, readFileSync } from 'node:fs';",
    "import { test } from 'node:test';", "import { run } from '../local/operator.mjs';",
    `const log = ${JSON.stringify(runs)} + ${JSON.stringify(fails)};`,
    "appendFileSync(log, 'x');",
    "test('operator', () => {",
    `  if (readFileSync(log, 'utf8').length <= ${fails}) assert.fail('crowded out');`,
    '  assert.throws(() => run(false, true));', '});', '',
  ].join('\n');
  const files = ['test/once.test.mjs', 'test/always.test.mjs'];
  writeFile(root, files[0], body(1));
  writeFile(root, files[1], body(9));
  const { locations } = collectAll(root, emptyConfig());
  const baselineByFile = new Map(files.map(file => [file, { ok: true, durationMs: 100 }]));
  const records = await runMarkerTrace({ root, locations, files: [...files], workers: 2, baselineByFile });
  assert.deepEqual(records.map(({ file, ok, hits }) => [file, ok, hits.length]),
    [['test/always.test.mjs', false, 0], ['test/once.test.mjs', true, 1]]);
  assert.equal(readFileSync(`${runs}1`, 'utf8'), 'xx');
  assert.equal(readFileSync(`${runs}9`, 'utf8'), 'xx');
});

test('progress is appended as JSON Lines and resume skips completed locations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-progress-'));
  temps.push(dir);
  const path = join(dir, '.progress.jsonl');
  const first = { kind: 'authz', id: 'authz:src/a.ts:f:if:x#1', status: 'found', foundBy: ['test/a.test.mjs'] };
  const second = { kind: 'authz', id: 'authz:src/a.ts:f:if:y#1', status: 'found', foundBy: ['test/b.test.mjs'] };
  startProgress(path, 'same');
  appendProgress(path, first);
  const loaded = loadProgress(path, 'same');
  assert.equal(loaded.size, 1);
  assert.equal(loaded.get('authz\0authz:src/a.ts:f:if:x#1').id, first.id);
  const remaining = pendingLocations([
    { kind: 'authz', id: first.id },
    { kind: 'authz', id: second.id },
  ], loaded);
  assert.deepEqual(remaining.map((l) => l.id), [second.id]);
  appendProgress(path, second);
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  for (const line of lines.slice(1)) assert.equal(JSON.parse(line).result.kind, 'authz');
  assert.equal(loadProgress(path, 'same').size, 2);
  appendProgress(path, { ...second, id: 'timed-out', status: 'timeout' });
  assert.equal(loadProgress(path, 'same').size, 2);
  assert.equal(loadProgress(path, 'changed').size, 0);
});

test('authentication method confirmation counts every operation individually', () => {
  const entries = [
    { auth: 'scim-key', method: 'GET', path: '/api/v1/scim/v2/Users' },
    { auth: 'scim-key', method: 'POST', path: '/api/v1/scim/v2/Users' },
    { auth: 'scim-key', method: 'DELETE', path: '/api/v1/scim/v2/Users/{scim}' },
  ];
  const expected = {
    'GET /api/v1/scim/v2/Users': { none: 401 },
    'POST /api/v1/scim/v2/Users': { none: 401 },
    'DELETE /api/v1/scim/v2/Users/{scim}': { none: 401 },
  };
  const partial = new Map([
    ['GET /api/v1/scim/v2/Users|none', 403],
    ['POST /api/v1/scim/v2/Users|none', 403],
  ]);
  const summary = summarizeAuthMethod(entries, expected, partial);
  assert.equal(summary.operations, 3);
  assert.equal(summary.broken, 2);
  assert.equal(summary.unchanged.length, 1);
  assert.equal(summary.status, 'remaining');
  const all = new Map([
    ['GET /api/v1/scim/v2/Users|none', 403],
    ['POST /api/v1/scim/v2/Users|none', 403],
    ['DELETE /api/v1/scim/v2/Users/{scim}|none', 403],
  ]);
  const found = summarizeAuthMethod(entries, expected, all);
  assert.equal(found.operations, 3);
  assert.equal(found.broken, 3);
  assert.equal(found.status, 'found');
});

test('a way of authenticating outside the list is reported', () => {
  const entries = ['session', 'none', 'oidc', 'new-key', 'new-key'].map(auth => ({ auth }));
  assert.deepEqual(unknownAuthMethods(entries), ['new-key']);
});

test('a recorded result is not reused after the settings behind it change', () => {
  const place = { kind: 'authz', id: 'a' };
  const excluded = { ...place, status: 'exception', reason: 'same result' };
  const group = { _matched: ['a'], _extra: [{ id: 'b', edits: [{ to: 'false' }] }] };
  const now = (item, together) => ({ ...item, basis: basisOf(item, together) });
  const record = (item, status, together) => ({ ...item, status, basis: basisOf(item, together) });
  assert.equal(isCurrent(record(place, 'found'), now(place)), true);
  assert.equal(isCurrent(undefined, now(place)), false);
  assert.equal(isCurrent(record(place, 'remaining'), now(place)), false);
  assert.equal(isCurrent(record(place, 'timeout'), now(place)), false);
  assert.equal(isCurrent(record(excluded, 'exception'), now(place)), false);
  assert.equal(isCurrent(record(excluded, 'exception'), now({ ...excluded, reason: 'other' })), false);
  assert.equal(isCurrent(record(place, 'found', group), now(place)), false);
  assert.equal(isCurrent(record(place, 'found', group), now(place, group)), true);
  assert.equal(isCurrent(record({ ...place, category: 'target' }, 'remaining'), now(place)), false);
  assert.equal(basisOf({ ...place, category: 'target' }), basisOf(place));
  const tested = tests => ({ ...group, tests });
  assert.equal(isCurrent(record(place, 'found', group), now(place, tested(['test/a.test.mjs']))), false);
  assert.equal(isCurrent(record(place, 'found', tested(['test/a.test.mjs'])), now(place, tested(['test/b.test.mjs']))), false);
  assert.equal(isCurrent(record(place, 'found', tested(['b', 'a'])), now(place, tested(['a', 'b']))), true);
});

test('a resumed run over part of the places keeps the other results', () => {
  const place = (id, status) => ({ kind: 'stop', id, status });
  const existing = { locations: [place('a', 'found'), place('b', 'remaining')] };
  const progress = new Map([['stop\0b', place('b', 'found')]]);
  const states = opts => [...startingResults(existing, progress, opts).values()].map(l => `${l.id}:${l.status}`);
  for (const opts of [{ kind: 'stop' }, { only: 'b' }, { newOnly: true }, { sql: true }]) {
    assert.deepEqual(states({ ...opts, resume: true }), ['a:found', 'b:found']);
  }
  assert.deepEqual(states({ resume: true }), ['b:found']);
  assert.deepEqual([...startingResults(null, new Map(), { kind: 'stop' })], []);
});

test('an interrupted run starts nothing new and removes its copies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-'));
  temps.push(dir);
  const runner = pathToFileURL(join(repo, 'checks/guards/runner.mjs')).href;
  writeFile(dir, 'run.mjs', [
    "import { existsSync } from 'node:fs';",
    `import { makeTempDir, runProcess } from ${JSON.stringify(runner)};`,
    "console.log(makeTempDir('guards-stopped-'));",
    "const quiet = 'setInterval(() => {}, 1000)';",
    'const first = runProcess(process.execPath, ["-e", quiet]);',
    // This one needs a moment to stop, so the first ends while the interrupt is still being handled.
    'const slow = "process.on(\'SIGTERM\', () => setTimeout(() => process.exit(), 1000)); require(\'fs\').writeFileSync(\'ready\', \'\'); setInterval(() => {}, 1000)";',
    'runProcess(process.execPath, ["-e", slow], { cwd: import.meta.dirname });',
    "while (!existsSync(import.meta.dirname + '/ready')) await new Promise(done => setTimeout(done, 20));",
    "console.log('started');",
    'await first;',
    'await runProcess(process.execPath, ["-e", "require(\'fs\').writeFileSync(\'second\', \'\')"], { cwd: import.meta.dirname });',
    "console.log('continued');", '',
  ].join('\n'));
  const child = spawn(process.execPath, [join(dir, 'run.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  const ended = new Promise(done => child.on('exit', done));
  await new Promise((done) => {
    child.stdout.on('data', (chunk) => { output += chunk; if (output.includes('started')) done(); });
  });
  child.kill('SIGTERM');
  assert.equal(await ended, 143);
  assert.doesNotMatch(output, /continued/);
  assert.equal(existsSync(join(dir, 'second')), false);
  assert.equal(existsSync(output.split('\n')[0]), false);
});

test('authz collects direct responses, custom error classes and always-refusing helpers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-authz-'));
  temps.push(dir);
  writeFile(dir, 'src/authz-shapes.ts', [
    'class HttpError extends Error {',
    '  constructor(public status: number, public code: string, message: string) { super(message); }',
    '}',
    'class BlockedError extends Error {',
    '  status = 403;',
    '  constructor() { super("blocked"); }',
    '}',
    'class MissingError extends Error {',
    '  constructor() { super(404, "missing"); }',
    '}',
    'function json(value: unknown, status = 200) { return Response.json(value, { status }); }',
    'function harden(response: Response) { return new Response(response.body, response); }',
    'function scimJson(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status }); }',
    'function unauthenticated() { return new HttpError(401, "AUTH_REQUIRED", "sign in"); }',
    'export function direct(a: boolean, ctx: any) {',
    '  if (!a) return json({}, 403);',
    '  if (ctx.b) return harden(json({}, 403));',
    '  if (ctx.c) return new Response(null, { status: 404 });',
    '  if (ctx.d) return scimJson({}, 401);',
    '  return "ok";',
    '}',
    'export function custom(flag: boolean) {',
    '  if (flag) throw new BlockedError();',
    '  if (!flag) throw new MissingError();',
    '  return;',
    '}',
    'export function helper(token: boolean) {',
    '  if (!token) throw unauthenticated();',
    '  return;',
    '}',
    'export function unresolved(a: boolean, statusVariable: number) {',
    '  if (!a) return json({}, statusVariable);',
    '  return "ok";',
    '}',
    '',
  ].join('\n'));
  const config = emptyConfig();
  const collected = collectAll(dir, config);
  const authz = collected.locations.filter((l) => l.kind === 'authz' && l.file === 'src/authz-shapes.ts');
  const texts = new Set(authz.filter((l) => l.subtype === 'if').map((l) => l.text));
  for (const expected of ['!a', 'ctx.b', 'ctx.c', 'ctx.d', 'flag', '!flag', '!token']) {
    assert.ok(texts.has(expected), `missing authz condition ${expected}: ${[...texts].join(', ')}`);
  }
  assert.ok(collected.problems.some((p) => p.includes('認可の状態が決まらない応答') && p.includes('statusVariable')),
    collected.problems.join('\n'));
  const allowed = collectAll(dir, {
    ...config,
    authz: {
      notGuards: [],
      unresolved: [{ file: 'src/authz-shapes.ts', text: 'json({}, statusVariable)', reason: 'sample status' }],
    },
  });
  assert.equal(allowed.problems.some((p) => p.includes('statusVariable')), false);
});

test('audit collects every audit table through constants, templates, helpers and mixed writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-audit-kinds-'));
  temps.push(dir);
  writeFile(dir, 'src/audit-sample.ts', [
    'const proposalReceipt = "INSERT INTO surf_proposal_access(correlation_id,operation)";',
    'const casePrefix = `INSERT INTO surf_case_reads(correlation_id,result)`;',
    'export async function mixed(db: any, note: string) {',
    '  await db.prepare("UPDATE tickets SET title = title").run();',
    '  await db.prepare(`${proposalReceipt} SELECT ?,?`).bind("c", "create").run();',
    '  await db.prepare(casePrefix + " SELECT ?,?").bind("c", "OK").run();',
    '  await db.prepare(`INSERT INTO surf_draft_access(correlation_id,operation) SELECT ?,?`).bind("c", "read").run();',
    '  await db.prepare(`INSERT INTO surf_report_reads(id,purpose) SELECT ?,\'reporting\'`).bind("r").run();',
    '  await db.prepare(`INSERT INTO operations(event_id,action) VALUES (?,\'audit.sample\')`).bind("e").run();',
    '  await db.prepare(`INSERT INTO access_events(correlation_id,action) VALUES (?,\'audit.sample\')`).bind("c").run();',
    '  await db.prepare(`INSERT INTO operation_notes(event_id,note) VALUES (?,?)`).bind("e", note).run();',
    '  await db.prepare(`INSERT INTO governance_access_events(id,action) VALUES (?,\'audit.sample\')`).bind("g").run();',
    '}',
    '',
  ].join('\n'));
  writeFile(dir, 'src/prefix-helper.ts', [
    'export function writeAudit(db: any, prefix: string) {',
    '  return db.prepare(`${prefix} SELECT ?, ?`).bind("id", "ok");',
    '}',
    'export function caller(db: any) {',
    '  return writeAudit(db, "INSERT INTO surf_case_reads(correlation_id,result)");',
    '}',
    '',
  ].join('\n'));
  writeFile(dir, 'src/audit-helper.ts', [
    'export function emit(db: any, sql: string) {',
    '  return db.prepare(sql).bind("c");',
    '}',
    '',
  ].join('\n'));
  writeFile(dir, 'src/audit-caller.ts', [
    'import { emit } from "./audit-helper.js";',
    'export async function go(db: any) {',
    '  await db.prepare("UPDATE tickets SET title = title").run();',
    '  return emit(db, "INSERT INTO surf_draft_access(correlation_id) VALUES (?)");',
    '}',
    '',
  ].join('\n'));
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const inserts = collected.locations.filter((l) => l.kind === 'audit' && l.subtype === 'insert');
  const tables = new Set(inserts.flatMap((l) => l.tables ?? []));
  for (const table of [
    'operations', 'access_events', 'operation_notes', 'governance_access_events',
    'surf_case_reads', 'surf_proposal_access', 'surf_draft_access', 'surf_report_reads',
  ]) assert.ok(tables.has(table), `missing audit table ${table}: ${[...tables].join(', ')}`);
  assert.ok(inserts.some((l) => l.file === 'src/prefix-helper.ts' && l.tables?.includes('surf_case_reads')));
  assert.ok(inserts.some((l) => l.file === 'src/audit-caller.ts' && l.tables?.includes('surf_draft_access')));
  const mixed = inserts.filter((l) => l.file === 'src/audit-sample.ts');
  assert.equal(mixed.length, 8);
});

test('audit reports an audit table INSERT that has no collected place', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-audit-missing-'));
  temps.push(dir);
  writeFile(dir, 'src/unused-audit.ts', [
    'export const sample = "INSERT INTO governance_access_events (id) VALUES (1)";',
    '',
  ].join('\n'));
  const collected = collectAll(dir, emptyConfig());
  assert.ok(collected.problems.some((p) => p.includes('監査の表への書き込みを集められていない: governance_access_events')),
    collected.problems.join('\n'));
});

test('stop finds terminating functions, process exit codes, nested functions and logical forms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-shapes-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries',
    '',
    '| ファイル | 用途 | 誰が使うか |',
    '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |',
    '',
  ].join('\n'));
  writeFile(dir, 'local/helper.mjs', [
    'export function fail(message) { throw new Error(message); }',
    'export function invalid(message) { throw new TypeError(message); }',
    'export function usage() { console.log("usage"); process.exit(2); }',
    '',
  ].join('\n'));
  writeFile(dir, 'local/nested-helper.mjs', [
    'import { fail } from "./helper.mjs";',
    'export async function scanTree(items) {',
    '  async function walk(item) {',
    '    if (item.link) fail("link");',
    '    if (!item.file) fail("file");',
    '    if (item.child) await walk(item.child);',
    '  }',
    '  await walk(items);',
    '}',
    '',
  ].join('\n'));
  writeFile(dir, 'local/operator.mjs', [
    'import { fail, invalid, usage } from "./helper.mjs";',
    'import { scanTree } from "./nested-helper.mjs";',
    'const localFail = (message) => { throw new Error(message); };',
    'export function run(a, b, c) {',
    '  if (a) fail("a");',
    '  if (b) invalid("b");',
    '  if (c) localFail("c");',
    '  if (!a) usage();',
    '  a || fail("or");',
    '  b && localFail("and");',
    '  if (!a) process.exitCode = c ? 0 : 1;',
    '  if (!b) process.exitCode = 0;',
    '  return scanTree(c);',
    '}',
    '',
  ].join('\n'));
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const stop = collected.locations.filter((l) => l.kind === 'stop');
  const run = stop.filter((l) => l.fn === 'run');
  const runTexts = run.map((l) => l.text);
  for (const expected of ['a', 'b', 'c', '!a']) {
    assert.ok(runTexts.includes(expected), `missing stop condition ${expected}: ${runTexts.join(', ')}`);
  }
  assert.equal(runTexts.includes('!b'), false, 'a zero exit code assignment is not a stop');
  const operatorText = readFileSync(join(dir, 'local/operator.mjs'), 'utf8');
  const orPart = run.find((l) => l.text === 'a' && l.edits[0].to === 'true');
  const andStart = operatorText.lastIndexOf('b && localFail');
  const andPart = run.find((l) => l.text === 'b' && l.start === andStart && l.edits[0].to === 'false');
  assert.ok(orPart, 'missing || stop condition');
  assert.ok(andPart, 'missing && stop condition');
  const ifPart = run.find((l) => l.text === 'a' && l.edits[0].to === 'false');
  assert.ok(ifPart, 'missing if stop condition');
  const walk = stop.filter((l) => l.fn === 'walk');
  assert.ok(walk.some((l) => l.text === 'item.link'));
  assert.ok(walk.some((l) => l.text === '!item.file'));
  const editedOr = applyEditsToText(operatorText, [{ start: orPart.start, end: orPart.end, to: orPart.edits[0].to }]);
  assert.match(editedOr, /true \|\| fail\("or"\)/);
  const editedAnd = applyEditsToText(operatorText, [{ start: andPart.start, end: andPart.end, to: andPart.edits[0].to }]);
  assert.match(editedAnd, /false && localFail\("and"\)/);
});

test('audit mutations change audit content without changing business positions or results', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-audit-mutate-'));
  temps.push(dir);
  const file = 'local/audit-cases.mjs';
  const source = [
    'export async function pair(ctx) {',
    '  const result = await ctx.db.batch([',
    '    ctx.db.prepare("UPDATE tickets SET title = title"),',
    '    ctx.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at) SELECT ?,?,?,?,?`).bind("c","a","pair."+ctx.client,"ISSUED","now"),',
    '    ctx.db.prepare("SELECT 1"),',
    '  ]);',
    '  return { updated: result[0].meta.changes, kept: result[2].results[0].seven };',
    '}',
    'const json = (value) => value;',
    'export async function draft(ctx) {',
    '  if (ctx.skip) return json({});',
    '  const [saved] = await ctx.db.batch([',
    '    ctx.db.prepare(`INSERT INTO surf_draft_access(correlation_id,client_id,operation,draft_id,result,purpose) SELECT ?,?,\'create\',?,\'NEW\',? WHERE 1`).bind("c","cl","d","p"),',
    '    ctx.db.prepare("SELECT 42 AS answer"),',
    '  ]);',
    '  if (saved.meta.changes !== 1) return "conflict";',
    '  return saved.results[0].ok;',
    '}',
    '',
  ].join('\n');
  writeFile(dir, file, source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const inserts = collected.locations.filter((l) => l.kind === 'audit' && l.subtype === 'insert');
  const pairLoc = inserts.find((l) => l.fn === 'pair');
  const draftLoc = inserts.find((l) => l.fn === 'draft');
  assert.ok(pairLoc && draftLoc);
  const pairText = applyEditsToText(source, pairLoc.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(pairText, /INSERT INTO access_events/);
  assert.match(pairText, /'audit\.removed'/);
  assert.match(pairText, /UPDATE tickets SET title = title/);
  assert.match(pairText, /SELECT 1/);
  assert.equal((pairText.split('const json')[0].match(/ctx\.db\.prepare\(/g) ?? []).length, 3);
  assert.doesNotMatch(pairText, /\.\.\.\[\]/);
  const draftText = applyEditsToText(source, draftLoc.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.doesNotMatch(draftText, /INSERT INTO surf_draft_access/);
  assert.match(draftText, /saved\.results\.length !== 1/);
  assert.match(draftText, /ctx\.db\.prepare\("SELECT 42 AS answer"\)/);
  assert.equal((draftText.split('export async function draft')[1].match(/ctx\.db\.prepare\(/g) ?? []).length, 2);
  assert.match(draftText, /\.bind\("c","cl","d","p"\)/);

  const originalPath = join(dir, 'original-run.mjs');
  writeFileSync(originalPath, source);
  const original = await import(`${pathToFileURL(originalPath).href}?t=1`);
  const run = (module, db) => Promise.all([module.pair({ db, client: 'c1' }), module.draft({ db })]);
  const makeDb = () => {
    const calls = [];
    const makeStatement = (sql, args = []) => ({
      sql, args,
      bind(...values) { calls.push({ sql, args: values }); return makeStatement(sql, values); },
      run() { calls.push({ sql, args }); return Promise.resolve({ meta: { changes: 1 } }); },
    });
    return {
      calls,
      prepare(sql) { calls.push({ sql, args: [] }); return makeStatement(sql); },
      async batch(items) {
        calls.push({ batch: items.length });
        return [
          { meta: { changes: 1 }, results: [{ seven: 7, ok: true }] },
          { meta: { changes: 1 }, results: [{ answer: 42 }] },
          { results: [{ seven: 7 }] },
        ];
      },
    };
  };
  const dbOriginal = makeDb();
  const resultOriginal = await run(original, dbOriginal);
  const pairPath = join(dir, 'pair-edited.mjs');
  const draftPath = join(dir, 'draft-edited.mjs');
  writeFileSync(pairPath, pairText);
  writeFileSync(draftPath, draftText);
  const pairEdited = await import(`${pathToFileURL(pairPath).href}?t=1`);
  const dbPair = makeDb();
  const pairResult = await pairEdited.pair({ db: dbPair, client: 'c1' });
  assert.equal(pairResult.updated, resultOriginal[0].updated);
  assert.equal(pairResult.kept, resultOriginal[0].kept);
  const pairBatch = dbPair.calls.find((call) => call.batch !== undefined);
  const originalPairBatch = dbOriginal.calls.find((call) => call.batch !== undefined);
  assert.equal(pairBatch.batch, originalPairBatch.batch);
  const pairInsert = dbPair.calls.filter((call) => call.sql?.includes('INSERT INTO access_events')).at(-1);
  assert.deepEqual(pairInsert.args.slice(0, 2), ['c', 'a']);
  assert.equal(pairInsert.args[2], 'audit.removed');
  assert.equal(dbPair.calls.filter((call) => call.sql === 'UPDATE tickets SET title = title').length, 1);
  assert.equal(dbPair.calls.filter((call) => call.sql === 'SELECT 1').length, 1);
  const draftEdited = await import(`${pathToFileURL(draftPath).href}?t=2`);
  const dbDraft = makeDb();
  const draftResult = await draftEdited.draft({ db: dbDraft });
  assert.equal(draftResult, resultOriginal[1]);
  const draftBatch = dbDraft.calls.find((call) => call.batch !== undefined);
  assert.equal(draftBatch.batch, 2);
  const draftInsert = dbDraft.calls.filter((call) => call.sql?.includes("'create'")).at(-1);
  assert.match(draftInsert.sql, /^SELECT /);
  assert.doesNotMatch(draftInsert.sql, /INSERT/);
  assert.deepEqual(draftInsert.args, ['c', 'cl', 'd', 'p']);
  assert.equal(dbDraft.calls.filter((call) => call.sql === 'SELECT 42 AS answer').length, 1);
});

test('audit mutations keep a coupled audit row while changing only its content', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-audit-coupled-'));
  temps.push(dir);
  const file = 'local/coupled-audit.mjs';
  const source = [
    'export async function coupled(ctx) {',
    '  const [saved] = await ctx.db.batch([',
    '    ctx.db.prepare(`INSERT INTO surf_case_reads(correlation_id,result,purpose) SELECT ?,\'OK\',? WHERE 1`).bind("c","case"),',
    '    ctx.db.prepare(`INSERT INTO surf_targets(correlation_id) SELECT ? WHERE EXISTS (SELECT 1 FROM surf_case_reads WHERE correlation_id=? AND result=\'OK\')`).bind("c","c"),',
    '  ]);',
    '  return saved.meta.changes === 1;',
    '}',
    '',
  ].join('\n');
  writeFile(dir, file, source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const loc = collected.locations.find((l) => l.kind === 'audit' && l.file === file);
  assert.ok(loc);
  const edited = applyEditsToText(source, loc.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(edited, /INSERT INTO surf_case_reads/);
  assert.match(edited, /\? \|\| '\.removed'/);
  assert.match(edited, /EXISTS \(SELECT 1 FROM surf_case_reads/);
  assert.match(edited, /\.bind\("c","case"\)/);
  assert.equal((edited.match(/ctx\.db\.prepare\(/g) ?? []).length, 2);
  const originalPath = join(dir, 'coupled-original.mjs');
  const editedPath = join(dir, 'coupled-edited.mjs');
  writeFileSync(originalPath, source);
  writeFileSync(editedPath, edited);
  const load = (path) => import(`${pathToFileURL(path).href}?t=1`);
  const [originalModule, editedModule] = await Promise.all([load(originalPath), load(editedPath)]);
  const makeDb = () => {
    const calls = [];
    return {
      calls,
      prepare(sql) {
        const record = { sql, args: [] };
        calls.push(record);
        return {
          bind(...args) { record.args = args; return record; },
        };
      },
      async batch(items) {
        calls.push({ batch: items.length });
        return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
      },
    };
  };
  const originalDb = makeDb();
  const editedDb = makeDb();
  assert.equal(await originalModule.coupled({ db: originalDb }), await editedModule.coupled({ db: editedDb }));
  assert.equal(editedDb.calls.find((call) => call.batch !== undefined).batch, 2);
  assert.equal(originalDb.calls.find((call) => call.batch !== undefined).batch, 2);
  const editedAudit = editedDb.calls.find((call) => call.sql?.includes('INSERT INTO surf_case_reads'));
  const originalAudit = originalDb.calls.find((call) => call.sql?.includes('INSERT INTO surf_case_reads'));
  assert.match(editedAudit.sql, /\? \|\| '\.removed'/);
  assert.deepEqual(editedAudit.args, originalAudit.args);
  assert.equal(
    editedDb.calls.find((call) => call.sql?.includes('INSERT INTO surf_targets')).sql,
    originalDb.calls.find((call) => call.sql?.includes('INSERT INTO surf_targets')).sql,
  );
});

test('mock idp authentication probes continue into the handler without a fixed 400', () => {
  const copyRoot = mkdtempSync(join(tmpdir(), 'guards-idp-copy-'));
  temps.push(copyRoot);
  const files = [
    'src/credential-auth.ts', 'src/scim.ts', 'src/company.ts', 'src/external-auth.ts',
    'src/integrations/chat.ts', 'src/integrations/idp.ts', 'src/export-audit.ts', 'src/index.ts',
  ];
  for (const file of files) {
    const target = join(copyRoot, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(repo, file), target);
  }
  const project = createProject(repo);
  prepareOperationsCopy(copyRoot, project, { locations: [], guardFunctions: [] });
  const idp = readFileSync(join(copyRoot, 'src/integrations/idp.ts'), 'utf8');
  assert.doesNotMatch(idp, /authenticated: false, scope: "integration" \}, 400/);
  assert.doesNotMatch(idp, /revoked: false, coreSession: false \}, 400/);
  assert.match(idp, /__guardProbe === "auth:mock-idp-assertion"/);
  assert.match(idp, /__guardProbe === "auth:mock-idp-session"/);
  assert.match(idp, /INSERT OR REPLACE INTO integration_idp_assertions/);
  assert.match(idp, /INSERT OR REPLACE INTO integration_idp_sessions/);
  assert.match(idp, /token = "__guard_probe_session__"/);
});

test('authz collects conditions of multi-statement refusals with conditional status', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-auth-multi-'));
  temps.push(dir);
  writeFile(dir, 'src/auth-multi.ts', [
    'class ScimError extends Error {',
    '  constructor(public status: number, message: string) { super(message); }',
    '}',
    'function weak(value: string) { return value.length < 32; }',
    'async function auditFailure(db: any, limited: boolean) {',
    '  const result = await db.record();',
    '  const retry = Boolean(result?.limited);',
    '  throw new ScimError(limited || retry ? 429 : 401, "denied");',
    '}',
    'export async function authenticate(db: any, scim: any, request: Request, production: boolean) {',
    '  if (!scim) throw new ScimError(404, "not configured");',
    '  if (request.headers.has("cookie")) {',
    '    await auditFailure(db, false);',
    '    return;',
    '  }',
    '  const authorization = request.headers.get("authorization") ?? "";',
    '  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";',
    '  if (!supplied || (production && weak(supplied))) {',
    '    await auditFailure(db, false);',
    '    return;',
    '  }',
    '  const matched = Boolean(scim.keys?.length);',
    '  if (!matched) await auditFailure(db, false);',
    '}',
    '',
  ].join('\n'));
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const conditions = collected.locations
    .filter((l) => l.kind === 'authz' && l.file === 'src/auth-multi.ts' && l.fn === 'authenticate')
    .map((l) => l.text);
  for (const expected of ['!scim', 'request.headers.has("cookie")', '!supplied', 'production && weak(supplied)', '!matched']) {
    assert.ok(conditions.includes(expected), `missing ${expected}: ${conditions.join(', ')}`);
  }
  const entry = collected.locations.find((l) => l.text === 'request.headers.has("cookie")');
  const source = readFileSync(join(dir, 'src/auth-multi.ts'), 'utf8');
  const edited = applyEditsToText(source, entry.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(edited, /if \(false\) \{/);
  assert.match(edited, /await auditFailure\(db, false\);\n    return;/);
  assert.match(edited, /if \(!matched\) await auditFailure\(db, false\);/);
});

test('authz follows refusal result objects through their conditions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-auth-object-'));
  temps.push(dir);
  writeFile(dir, 'src/auth-object.ts', [
    'function json(value: unknown, status = 200) { return Response.json(value, { status }); }',
    'async function failure(limited: boolean) {',
    '  return json({ code: limited ? "LIMIT" : "INVALID" }, limited ? 429 : 401);',
    '}',
    'export async function authenticateCredential(limit: string | null, companyId: string, company: any) {',
    '  const reject = async () => ({',
    '    ok: false as const,',
    '    response: await failure(limit !== null),',
    '  });',
    '  if (limit === null) return reject();',
    '  if (companyId !== company.id - 0 || companyId !== company.id) return reject();',
    '  return { ok: true as const };',
    '}',
    '',
  ].join('\n'));
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const conditions = collected.locations
    .filter((l) => l.kind === 'authz' && l.file === 'src/auth-object.ts' && l.fn === 'authenticateCredential')
    .map((l) => l.text);
  assert.ok(conditions.includes('limit === null'), conditions.join(', '));
  assert.ok(conditions.includes('companyId !== company.id - 0'), conditions.join(', '));
  assert.ok(conditions.includes('companyId !== company.id'), conditions.join(', '));
  const entry = collected.locations.find((l) => l.text === 'limit === null');
  const source = readFileSync(join(dir, 'src/auth-object.ts'), 'utf8');
  const edited = applyEditsToText(source, entry.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(edited, /if \(false\) return reject\(\);/);
  assert.match(edited, /const reject = async \(\) => \(\{/);
  assert.match(edited, /return \{ ok: true as const \};/);
});

test('stop collects each failure accumulator addition independently', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-accum-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries', '', '| ファイル | 用途 | 誰が使うか |', '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |', '',
  ].join('\n'));
  const source = [
    'export function verify(restored, ledger, extra) {',
    '  const problems = [];',
    '  const fail = (code, details) => problems.push({ code, ...details });',
    '  if (restored.company !== ledger.company) fail("company", { expected: ledger.company });',
    '  if (restored.active !== ledger.active) fail("active", { id: restored.id });',
    '  if (extra) problems.push({ code: "extra" });',
    '  if (problems.length) throw new Error("mismatch");',
    '  return "ok";',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/operator.mjs', source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const sites = collected.locations.filter((l) => l.kind === 'stop' && l.fn === 'verify'
    && /^(fail\(|problems\.push\()/.test(l.text));
  assert.equal(sites.length, 3, sites.map((l) => l.text).join('\n'));
  const active = sites.find((l) => l.text.startsWith('fail("active"'));
  const edited = applyEditsToText(source, active.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(edited, /if \(restored\.company !== ledger\.company\) fail\("company", \{ expected: ledger\.company \}\);/);
  assert.doesNotMatch(edited, /fail\("active"/);
  assert.match(edited, /if \(restored\.active !== ledger\.active\) ;/);
  assert.match(edited, /if \(extra\) problems\.push\(\{ code: "extra" \}\);/);
  assert.match(edited, /if \(problems\.length\) throw new Error\("mismatch"\);/);
  assert.match(edited, /return "ok";/);
  const editedPath = join(dir, 'local/operator-edited.mjs');
  writeFileSync(editedPath, edited);
  const originalModule = await import(`${pathToFileURL(join(dir, 'local/operator.mjs')).href}?t=1`);
  const editedModule = await import(`${pathToFileURL(editedPath).href}?t=1`);
  const input = { restored: { company: 'a', active: 2, id: 'u' }, ledger: { company: 'a', active: 1 }, extra: false };
  assert.throws(() => originalModule.verify(input.restored, input.ledger, input.extra), /mismatch/);
  assert.equal(editedModule.verify(input.restored, input.ledger, input.extra), 'ok');
  assert.throws(() => editedModule.verify(
    { ...input.restored, company: 'b' }, input.ledger, input.extra,
  ), /mismatch/);
});

test('audit mutation changes only the action property of a destructured audit argument', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-audit-object-'));
  temps.push(dir);
  const source = [
    'function operationStatement(db, { eventId, actor, action, target, detail, now, operationId, correlationId }) {',
    '  return db.prepare(`INSERT INTO operations',
    '    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)',
    '    VALUES (?,?,?,?,?,?,?,?,?)`).bind(',
    '    eventId, actor, operationId, action, target, String(detail), JSON.stringify(detail ?? {}), correlationId, now,',
    '  );',
    '}',
    'export function build(db, actor) {',
    '  const eventId = "e1";',
    '  operationStatement(db, { eventId, actor, action: "restore.access.apply", target: "t1", detail: {}, now: "now", operationId: "o1", correlationId: "c1" });',
    '  const inner = (action) => operationStatement(db, { eventId, actor, action, target: "t2", detail: {}, now: "now", operationId: "o2", correlationId: "c2" });',
    '  return inner;',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/audit-object.mjs', source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const calls = collected.locations.filter((l) => l.kind === 'audit' && l.subtype === 'call');
  assert.equal(calls.length, 2, calls.map((l) => l.text).join('\n'));
  for (const loc of calls) {
    const edited = applyEditsToText(source, loc.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
    assert.match(edited, /action: 'audit\.removed'/);
    assert.doesNotMatch(edited, /operationStatement\(db, 'audit\.removed'\)/);
    assert.match(edited, /eventId, actor, .*target: "t[12]", detail: \{\}, now: "now"/);
    assert.match(edited, /correlationId: "c[12]"/);
  }
  const literalCall = calls.find((l) => l.text.includes('restore.access.apply'));
  const editedLiteral = applyEditsToText(source, literalCall.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(editedLiteral, /action: 'audit\.removed', target: "t1"/);
  assert.match(editedLiteral, /VALUES \(\?,\?,\?,\?,\?,\?,\?,\?,\?\)/);
});

test('stop collects conditional validation calls and turns ternary checks to the weaker side', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-conditional-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries', '', '| ファイル | 用途 | 誰が使うか |', '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |', '',
  ].join('\n'));
  const source = [
    'function validateCompany(company) { if (!company) throw new Error("company"); }',
    'function assertOutside(path) { if (!path) throw new Error("outside"); }',
    'function checkCompany(company) { if (company === null) throw new Error("null"); }',
    'function checkStrong(value) { if (!value) throw new Error("strong"); }',
    'function checkWeak() { return "weak"; }',
    'export function run(company, target, real, normalizedCompany) {',
    '  if (company !== undefined) validateCompany(company);',
    '  if (target !== real) assertOutside(target);',
    '  if (normalizedCompany) checkCompany(normalizedCompany);',
    '  else checkCompany(undefined);',
    '  const checked = target ? checkStrong(target) : checkWeak();',
    '  return checked;',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/operator.mjs', source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const runStops = collected.locations.filter((l) => l.kind === 'stop' && l.fn === 'run');
  const byText = (text) => runStops.find((l) => l.text === text);
  for (const [text, editTo] of [
    ['company !== undefined', 'false'],
    ['target !== real', 'false'],
    ['target', 'false'],
  ]) {
    const loc = byText(text);
    assert.ok(loc, `missing stop condition ${text}: ${runStops.map((l) => l.text).join(', ')}`);
    assert.equal(loc.edits[0].to, editTo, `${text} edit`);
  }
  const ternary = byText('target');
  const edited = applyEditsToText(source, ternary.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(edited, /const checked = false \? checkStrong\(target\) : checkWeak\(\);/);
  assert.match(edited, /if \(company !== undefined\) validateCompany\(company\);/);
  // Both branches call the same validation, so the branch condition is not a place;
  // each validation call is removed on its own.
  assert.equal(byText('normalizedCompany'), undefined);
  const selected = byText('checkCompany(normalizedCompany)');
  assert.ok(selected, runStops.map((l) => l.text).join(', '));
  assert.equal(selected.edits[0].to, ';');
  const fallback = byText('checkCompany(undefined)');
  assert.ok(fallback, runStops.map((l) => l.text).join(', '));
  assert.equal(fallback.edits[0].to, ';');
  const editedCompany = applyEditsToText(source, selected.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(editedCompany, /if \(normalizedCompany\) ;\n  else checkCompany\(undefined\);/);
  assert.match(editedCompany, /return checked;/);
});

test('authz collects result receivers and leaves response construction out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-authz-result-'));
  temps.push(dir);
  writeFile(dir, 'src/result.ts', [
    'function json(value: unknown, status = 200) { return Response.json(value, { status }); }',
    'async function failure(limited: boolean) {',
    '  const response = json({ code: limited ? "LIMIT" : "INVALID" }, limited ? 429 : 401);',
    '  if (limited) response.headers.set("retry-after", "60");',
    '  return response;',
    '}',
    'async function authenticate(limited: boolean) {',
    '  const reject = async () => ({ ok: false as const, response: await failure(limited) });',
    '  if (limited) return reject();',
    '  return { ok: true as const };',
    '}',
    'export async function route(limited: boolean) {',
    '  const result = await authenticate(limited);',
    '  if (!result.ok) return result.response;',
    '  return json({ ok: true });',
    '}',
    '',
  ].join('\n'));
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const locations = collected.locations.filter((l) => l.kind === 'authz' && l.file === 'src/result.ts');
  const receiver = locations.find((l) => l.subtype === 'if' && l.text === '!result.ok');
  assert.ok(receiver, locations.map((l) => `${l.subtype}:${l.text}`).join('\n'));
  assert.equal(receiver.edits[0].to, 'false');
  assert.equal(locations.filter((l) => l.subtype === 'refusal').length, 0,
    locations.filter((l) => l.subtype === 'refusal').map((l) => l.text).join('\n'));
  const source = readFileSync(join(dir, 'src/result.ts'), 'utf8');
  const edited = applyEditsToText(source, receiver.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(edited, /if \(false\) return result\.response;/);
  assert.match(edited, /const response = json\(/);
  assert.match(edited, /response: await failure\(limited\)/);
});

test('stop collects difference additions that decide returned comparison results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-compare-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries', '', '| ファイル | 用途 | 誰が使うか |', '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |', '',
  ].join('\n'));
  const source = [
    'export function verify(items, expected) {',
    '  const errors = [];',
    '  for (const item of items) {',
    '    if (!item.found) { errors.push({ code: "MISSING" }); continue; }',
    '    if (item.size !== expected.size || item.hash !== expected.hash) errors.push({ code: "MODIFIED" });',
    '    if (item.extra) errors.push({ code: "EXTRA" });',
    '  }',
    '  return { ok: errors.length === 0, errors };',
    '}',
    'function check(id, label, ok, details, severity = "fail") {',
    '  return { id, label, status: ok ? "pass" : severity, ...(details === undefined ? {} : { details }) };',
    '}',
    'export function compare(expected, actual) {',
    '  const checks = [];',
    '  const tableDiffs = [];',
    '  const warnings = [];',
    '  for (const name of new Set([...Object.keys(expected), ...Object.keys(actual)])) {',
    '    if (expected[name] !== actual[name]) tableDiffs.push({ name });',
    '  }',
    '  checks.push(check("tables", "tables", tableDiffs.length === 0, tableDiffs));',
    '  checks.push(check("extra", "extra", false, undefined, "warning"));',
    '  if (actual.warn) warnings.push("warn");',
    '  const failed = checks.filter((item) => item.status === "fail");',
    '  return { status: failed.length ? "failed" : "verified", checks, warnings };',
    '}',
    'export function useCompare(expected, actual) {',
    '  const result = compare(expected, actual);',
    '  if (result.status !== "verified") throw new Error("comparison failed");',
    '  return result;',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/operator.mjs', source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const stop = collected.locations.filter((l) => l.kind === 'stop');
  const texts = stop.map((l) => l.text);
  for (const expected of [
    'errors.push({ code: "MISSING" })',
    'item.size !== expected.size',
    'item.hash !== expected.hash',
    'errors.push({ code: "EXTRA" })',
    'tableDiffs.push({ name })',
    'checks.push(check("tables", "tables", tableDiffs.length === 0, tableDiffs))',
  ]) {
    assert.ok(texts.includes(expected), `missing stop place ${expected}: ${texts.join('\n')}`);
  }
  assert.equal(texts.includes('!item.found'), false, texts.join('\n'));
  assert.equal(texts.some((text) => text.includes('warnings.push')), false, texts.join('\n'));
  assert.equal(texts.some((text) => text.includes('check("extra"')), false, texts.join('\n'));
  const modified = stop.find((l) => l.text === 'errors.push({ code: "MODIFIED" })');
  assert.equal(modified, undefined, 'composite condition is split into its terms');
  const listed = stop.find((l) => l.text === 'errors.push({ code: "MISSING" })');
  const edited = applyEditsToText(source, listed.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(edited, /if \(!item\.found\) \{ ; continue; \}/);
  assert.match(edited, /return \{ ok: errors\.length === 0, errors \};/);
});

test('stop splits composite accumulator conditions safely and skips dispatch conditions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-composite-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries', '', '| ファイル | 用途 | 誰が使うか |', '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |', '',
  ].join('\n'));
  const source = [
    'function checkCompany(company) { if (company === null) throw new Error("company"); }',
    'export function verify(rows, ledger, actor, current, hold) {',
    '  const problems = [];',
    '  const fail = (code, details) => problems.push({ code, ...details });',
    '  for (const row of rows) {',
    '    const target = ledger.get(row.id);',
    '    if (!target) {',
    '      if (Number(row.active) !== 0) fail("inactive", { id: row.id });',
    '      continue;',
    '    }',
    '    if (Number(row.active) !== Number(target.active)) fail("active", { id: row.id });',
    '  }',
    '  if (!ledger.has(actor) || !rows.has(actor)) fail("actor", { actor });',
    '  if (hold && (!current || current.id !== hold.id || Number(current.version) < Number(hold.version))) {',
    '    fail("hold", { id: hold.id });',
    '  }',
    '  if (problems.length) throw new Error("mismatch");',
    '  return true;',
    '}',
    'export function exportLedger(hasTable, normalizedCompany) {',
    '  if (hasTable) {',
    '    if (!normalizedCompany) throw new Error("required");',
    '    checkCompany({ id: normalizedCompany });',
    '  } else {',
    '    if (normalizedCompany) checkCompany({ id: normalizedCompany });',
    '    else checkCompany(undefined);',
    '  }',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/operator.mjs', source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const stop = collected.locations.filter((l) => l.kind === 'stop');
  const texts = stop.map((l) => l.text);
  assert.equal(texts.includes('!target'), false, texts.join('\n'));
  assert.ok(texts.includes('fail("inactive", { id: row.id })'), texts.join('\n'));
  assert.ok(texts.includes('fail("active", { id: row.id })'), texts.join('\n'));
  assert.ok(texts.includes('!ledger.has(actor)'), texts.join('\n'));
  assert.ok(texts.includes('!rows.has(actor)'), texts.join('\n'));
  assert.equal(texts.includes('fail("actor", { actor })'), false, texts.join('\n'));
  const guard = stop.find((l) => l.text === '!current');
  assert.ok(guard, texts.join('\n'));
  const guarded = applyEditsToText(source, guard.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(guarded, /\(\(current\) && \(\(current\.id !== hold\.id\) \|\| \(Number\(current\.version\) < Number\(hold\.version\)\)\)\)/);
  const editedPath = join(dir, 'local', 'operator-guarded.mjs');
  writeFileSync(editedPath, guarded);
  const editedModule = await import(`${pathToFileURL(editedPath).href}?t=1`);
  const rows = [{ id: 'row-1', active: 0 }];
  rows.has = () => true;
  const ledger = new Map([['actor', {}]]);
  assert.equal(editedModule.verify(
    rows, ledger, 'actor', undefined, { id: 'h', version: 1 },
  ), true);
  assert.throws(() => editedModule.verify(
    rows, ledger, 'actor', { id: 'other', version: 1 }, { id: 'h', version: 1 },
  ), /mismatch/);
  // The missing-target dispatch condition is skipped; the failure inside it stays.
  assert.equal(texts.includes('hasTable'), false, texts.join('\n'));
  assert.ok(texts.includes('!normalizedCompany'), texts.join('\n'));
  assert.equal(stop.filter((l) => l.text === 'normalizedCompany').length, 0, texts.join('\n'));
  assert.equal(stop.filter((l) => l.text === 'checkCompany({ id: normalizedCompany })').length, 2, texts.join('\n'));
  assert.ok(texts.includes('checkCompany(undefined)'), texts.join('\n'));
});

test('stop treats waiting on a promise that never settles as stopping', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-pending-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries', '', '| ファイル | 用途 | 誰が使うか |', '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |', '',
  ].join('\n'));
  const source = [
    'export async function boot(stopping, other) {',
    '  if (stopping) await new Promise(() => {});',
    '  if (other) throw new Error("other");',
    '  return "started";',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/operator.mjs', source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const stops = collected.locations.filter((l) => l.kind === 'stop' && l.fn === 'boot');
  const stopping = stops.find((l) => l.text === 'stopping');
  assert.ok(stopping, stops.map((l) => l.text).join(', '));
  assert.equal(stopping.edits[0].to, 'false');
  const edited = applyEditsToText(source, stopping.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(edited, /if \(false\) await new Promise\(\(\) => \{\}\);/);
  assert.match(edited, /if \(other\) throw new Error\("other"\);/);
  assert.match(edited, /return "started";/);
});

test('stop splits difference-helper conditions by the polarity in the helper body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-helper-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries', '', '| ファイル | 用途 | 誰が使うか |', '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |', '',
  ].join('\n'));
  const source = [
    'function verdict(label, weight, good, details = undefined, severity = "fail") {',
    '  return { label, weight, status: good ? "pass" : severity, ...(details === undefined ? {} : { details }) };',
    '}',
    'function defect(label, weight, bad, details = undefined, severity = "fail") {',
    '  return { label, weight, status: bad ? severity : "pass", ...(details === undefined ? {} : { details }) };',
    '}',
    'export function compare(left, right) {',
    '  const checks = [];',
    '  checks.push(verdict("both", 1, left.ok === true && right.ok === true));',
    '  checks.push(defect("bad", 1, left.bad === true && right.bad === true));',
    '  const failed = checks.filter((item) => item.status === "fail");',
    '  return { status: failed.length ? "failed" : "verified", checks };',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/operator.mjs', source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const stops = collected.locations.filter((l) => l.kind === 'stop' && l.fn === 'compare');
  const texts = stops.map((l) => l.text);
  for (const text of [
    'left.ok === true', 'right.ok === true', 'left.bad === true', 'right.bad === true',
  ]) {
    assert.ok(texts.includes(text), `missing ${text}: ${texts.join('\n')}`);
  }
  for (const text of [
    'checks.push(verdict("both", 1, left.ok === true && right.ok === true))',
    'checks.push(defect("bad", 1, left.bad === true && right.bad === true))',
  ]) {
    assert.equal(texts.includes(text), false, texts.join('\n'));
  }
  const success = stops.find((l) => l.text === 'left.ok === true');
  const successEdited = applyEditsToText(source, success.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(successEdited, /\(true && \(right\.ok === true\)\)/);
  assert.doesNotMatch(successEdited, /left\.ok === true/);
  const failure = stops.find((l) => l.text === 'left.bad === true');
  const failureEdited = applyEditsToText(source, failure.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
  assert.match(failureEdited, /\(false && \(right\.bad === true\)\)/);
  const successPath = join(dir, 'local', 'operator-success.mjs');
  const failurePath = join(dir, 'local', 'operator-failure.mjs');
  writeFileSync(successPath, successEdited);
  writeFileSync(failurePath, failureEdited);
  const successModule = await import(`${pathToFileURL(successPath).href}?t=1`);
  const failureModule = await import(`${pathToFileURL(failurePath).href}?t=1`);
  assert.equal(successModule.compare({ ok: false, bad: false }, { ok: true, bad: false }).status, 'verified');
  assert.equal(successModule.compare({ ok: true, bad: false }, { ok: false, bad: false }).status, 'failed');
  assert.equal(failureModule.compare({ ok: true, bad: true }, { ok: true, bad: true }).status, 'verified');
});

test('stop suppresses missing-branch additions while keeping else-if flow and safety', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-missing-branch-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries', '', '| ファイル | 用途 | 誰が使うか |', '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |', '',
  ].join('\n'));
  const source = [
    'export function inspect(rows, objects) {',
    '  const missing = [];',
    '  const mismatched = [];',
    '  for (const row of rows) {',
    '    const object = objects[row.key];',
    '    if (!object || object.missing) {',
    '      missing.push({ key: row.key });',
    '    } else if (!row.matches || !row.checked) {',
    '      mismatched.push({ key: row.key });',
    '    }',
    '  }',
    '  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };',
    '}',
    'export function inspectPolicy(object) {',
    '  const missing = [];',
    '  const mismatched = [];',
    '  if (!object || object.missing) missing.push({ key: "policy" });',
    '  else if (!object.matches || !object.checked) mismatched.push({ key: "policy" });',
    '  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/operator.mjs', source);
  const collected = collectAll(dir, emptyConfig());
  assert.deepEqual(collected.problems, []);
  const stops = collected.locations.filter((l) => l.kind === 'stop');
  const find = (fn, text) => stops.find((l) => l.fn === fn && l.text === text);
  for (const fn of ['inspect', 'inspectPolicy']) {
    for (const text of ['!object', 'object.missing']) {
      assert.ok(find(fn, text), `missing ${fn} ${text}: ${stops.map((l) => `${l.fn}:${l.text}`).join('\n')}`);
    }
  }
  let counter = 0;
  const loadEdited = async (loc) => {
    counter += 1;
    const edited = applyEditsToText(source, loc.edits.map((e) => ({ start: e.start, end: e.end, to: e.to })));
    const file = join(dir, 'local', `operator-${counter}.mjs`);
    writeFileSync(file, edited);
    return import(`${pathToFileURL(file).href}?t=${counter}`);
  };
  for (const fn of ['inspect', 'inspectPolicy']) {
    const call = (module, variant) => {
      if (fn === 'inspect') {
        const objects = variant === 'absent'
          ? {}
          : variant === 'missing' ? { a: { missing: true } } : { a: { missing: false } };
        return module.inspect([{ key: 'a', matches: true, checked: true }], objects);
      }
      const object = variant === 'absent'
        ? undefined
        : variant === 'missing' ? { missing: true } : { missing: false };
      return module.inspectPolicy(object);
    };
    const noObject = await loadEdited(find(fn, '!object'));
    const absentResult = call(noObject, 'absent');
    assert.deepEqual(absentResult.missing, []);
    assert.deepEqual(absentResult.mismatched, []);
    assert.equal(absentResult.ok, true);
    const noObjectWithMissing = call(noObject, 'missing');
    assert.equal(noObjectWithMissing.missing.length, 1);
    assert.deepEqual(noObjectWithMissing.mismatched, []);
    const noMissingField = await loadEdited(find(fn, 'object.missing'));
    const listedMissing = call(noMissingField, 'missing');
    assert.deepEqual(listedMissing.missing, []);
    assert.deepEqual(listedMissing.mismatched, []);
    assert.equal(listedMissing.ok, true);
    const trulyAbsent = call(noMissingField, 'absent');
    assert.equal(trulyAbsent.missing.length, 1);
    assert.deepEqual(trulyAbsent.mismatched, []);
  }
});

test('stop allows a missing-object listing branch to be excluded by an exact exception', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-stop-listing-'));
  temps.push(dir);
  writeFile(dir, 'docs/entrypoints.md', [
    '# entries', '', '| ファイル | 用途 | 誰が使うか |', '|---|---|---|',
    '| `local/operator.mjs` | 試験用 | 運用者 |', '',
  ].join('\n'));
  const source = [
    'export async function listObjects(r2) {',
    '  const objects = [];',
    '  for (const entry of await r2.list()) {',
    '    const object = await r2.get(entry.key);',
    '    if (!object) {',
    '      objects.push({ key: entry.key, missing: true });',
    '      continue;',
    '    }',
    '    const bytes = new Uint8Array(await object.arrayBuffer());',
    '    objects.push({ key: entry.key, size: bytes.byteLength });',
    '  }',
    '  return objects;',
    '}',
    '',
  ].join('\n');
  writeFile(dir, 'local/operator.mjs', source);
  const initial = collectAll(dir, emptyConfig());
  const location = initial.locations.find((l) => (
    l.kind === 'stop' && l.fn === 'listObjects' && l.text === '!object'
  ));
  assert.ok(location);
  const config = {
    ...emptyConfig(),
    except: [{ id: location.id, reason: 'records missing objects and continues' }],
  };
  const collected = collectAll(dir, config);
  assert.deepEqual(collected.problems, []);
  const excluded = collected.locations.find((l) => l.id === location.id);
  assert.equal(excluded.status, 'exception');
  assert.equal(excluded.reason, 'records missing objects and continues');
});

test('the project excludes the missing-object listing branch with a reason', async () => {
  const { default: config } = await import('../checks/guards/config.mjs');
  const collected = collectAll(repo, config);
  assert.deepEqual(collected.problems, []);
  const location = collected.locations.find((l) => (
    l.id === 'stop:local/backup-snapshot.mjs:listObjects:condition:!object#1'
  ));
  assert.ok(location);
  assert.equal(location.status, 'exception');
  assert.match(location.reason, /inspectAttachments/);
});

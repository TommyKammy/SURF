import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CITED_EVENT, createReplyPager, entryFromReply, exceedsPlainTextLimit, replyPagePath,
} from '../public/tickets-timeline.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const scope = { tenantId: 'surf', subject: { type: 'ticket', id: 'ticket-1' } };

function reply(id, overrides = {}) {
  return {
    id,
    body: `Body ${id}`,
    visibility: 'public',
    created_at: '2026-12-10T00:00:00.000Z',
    author: 'Agent',
    citation: null,
    ...overrides,
  };
}

function request(cursor, filter = {}, signal = new AbortController().signal) {
  return { scope, filter, cursor, limit: 20, signal };
}

test('the TimeMachineKit bundle is the published MIT artifact with rebuild instructions', async () => {
  const manifest = JSON.parse(await readFile(`${root}vendor/manifest.json`, 'utf8'));
  const license = await readFile(`${root}public/vendor/licenses/timemachinekit.txt`, 'utf8');
  const artifact = await readFile(`${root}public/vendor/timemachinekit/timemachinekit.js`);
  const source = await readFile(`${root}public/tickets-timeline.js`, 'utf8');
  const route = await readFile(`${root}public/routes/tickets.js`, 'utf8');
  const sha256 = createHash('sha256').update(artifact).digest('hex');
  const output = manifest.outputs.find((item) => item.path === 'public/vendor/timemachinekit/timemachinekit.js');

  assert.ok(output);
  assert.equal(manifest.esbuild, '0.28.2');
  assert.equal(output.sha256, sha256);
  assert.equal(output.bytes, artifact.length);
  assert.deepEqual(output.exports, ['createTimeline', 'ja']);
  assert.deepEqual(output.components.map((item) => `${item.name}@${item.version}`), [
    '@timemachinekit/core@0.8.1',
    '@timemachinekit/element@0.8.1',
  ]);
  assert.ok(output.components.every((item) => item.integrity.startsWith('sha512-')));
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) 2026 Tomoaki Kawada/);
  assert.match(artifact.toString('utf8'), /data-timemachinekit-mount/);
  assert.match(source, /import\('\.\/vendor\/timemachinekit\/timemachinekit\.js'\)/);
  assert.doesNotMatch(source, /from '\.\/vendor\/timemachinekit\/timemachinekit\.js'/);
  assert.match(route, /import\('\.\.\/tickets-timeline\.js'\)/);
});

test('the first timeline page is the fetched detail slice and older pages use the opaque cursor', async () => {
  const replies = Array.from({ length: 100 }, (_, index) => reply(`r${index}`));
  const calls = [];
  const pager = createReplyPager({
    ticketId: 'ticket 1',
    viewerKey: 'agent|authz:3',
    scope,
    replies,
    nextCursor: 'opaque +/=&',
    loadPage: async ({ ticketId, cursor, signal }) => {
      assert.equal(signal.aborted, false);
      calls.push({ ticketId, cursor });
      return { replies: [reply('older-1'), reply('older-2')], nextCursor: 'cursor 2' };
    },
  });

  const first = await pager.list(request(undefined));
  assert.equal(calls.length, 0);
  assert.deepEqual(first.entries.map((entry) => entry.id), replies.slice(0, 20).map((entry) => entry.id));
  assert.equal(first.nextCursor, 'opaque +/=&');
  assert.equal(first.viewId, 'surf-ticket-ticket 1');
  assert.equal(first.accessVersion, 'surf-ticket-ticket 1:agent|authz:3');
  assert.deepEqual(first.scope, scope);

  const second = await pager.list(request('opaque +/=&'));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { ticketId: 'ticket 1', cursor: 'opaque +/=&' });
  assert.deepEqual(second.entries.map((entry) => entry.id), ['older-1', 'older-2']);
  assert.equal(second.nextCursor, 'cursor 2');
  assert.equal(pager.repliesById.get('older-1').body, 'Body older-1');
  assert.equal(
    replyPagePath('ticket 1', 'opaque +/=&'),
    'tickets/ticket%201/replies?cursor=opaque%20%2B%2F%3D%26',
  );
});

test('filters keep the server cursor even when a page has no matching entries', async () => {
  const initial = [reply('new-comment'), reply('new-cited', { citation: { visible: true } })];
  const pager = createReplyPager({
    ticketId: 'ticket-1',
    viewerKey: 'agent|authz:3',
    scope,
    replies: initial,
    nextCursor: 'after-first-page',
    loadPage: async () => ({
      replies: [
        reply('older-cited', { citation: { visible: true } }),
        reply('older-cited', { citation: { visible: true } }),
      ],
      nextCursor: 'after-older-page',
    }),
  });

  const first = await pager.list(request(undefined, { eventTypes: ['comment.created.cited'] }));
  assert.deepEqual(first.entries.map((entry) => entry.id), ['new-cited']);
  assert.equal(first.nextCursor, 'after-first-page');

  const older = await pager.list(request('after-first-page', { eventTypes: ['comment.created'] }));
  assert.deepEqual(older.entries, []);
  assert.equal(older.nextCursor, 'after-older-page');
});

test('a repeated older-page click reuses one in-flight request and abort stays local', async () => {
  let loads = 0;
  const pager = createReplyPager({
    ticketId: 'ticket-1',
    viewerKey: 'agent|authz:3',
    scope,
    replies: [reply('r0')],
    nextCursor: 'page-2',
    loadPage: async ({ cursor }) => {
      loads += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(cursor, 'page-2');
      return { replies: [reply('r1')], nextCursor: null };
    },
  });
  await pager.list(request(undefined));

  const [left, right] = await Promise.all([
    pager.list(request('page-2')),
    pager.list(request('page-2')),
  ]);
  assert.equal(loads, 1);
  assert.deepEqual(left.entries.map((entry) => entry.id), ['r1']);
  assert.deepEqual(right.entries.map((entry) => entry.id), ['r1']);

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    pager.list(request('page-2', {}, aborted.signal)),
    (error) => error.name === 'AbortError',
  );
  assert.equal(loads, 1);
});

test('entry mapping preserves short, 8,000 character, citation and private note behavior', () => {
  const short = entryFromReply(reply('short'), scope, 'ja');
  assert.equal(short.eventType, 'comment.created');
  assert.equal(short.audience, 'participants');
  assert.equal(short.summary, '返信');
  assert.equal(short.content.body.text, 'Body short');

  const body8000 = 'a'.repeat(8000);
  const long = reply('long', { body: body8000 });
  assert.equal(exceedsPlainTextLimit(long), false);
  assert.equal(entryFromReply(long, scope, 'ja').content.body.text, body8000);

  // The DTO limit is UTF-8 bytes, so 8,000 Japanese characters take the
  // oversized path while the renderer still receives the full body from the map.
  assert.equal(exceedsPlainTextLimit(reply('wide', { body: 'あ'.repeat(8000) })), true);

  const oversized = reply('oversized', { body: 'あ'.repeat(6000) });
  assert.equal(exceedsPlainTextLimit(oversized), true);
  assert.equal(entryFromReply(oversized, scope, 'ja').content.body.text, '長文の返信');
  assert.equal(entryFromReply(oversized, scope, 'en').content.body.text, 'Long reply');

  const cited = entryFromReply(reply('cited', { citation: { visible: true } }), scope, 'ja');
  assert.equal(cited.eventType, CITED_EVENT);
  assert.equal(cited.summary, '引用付きの返信');

  const note = entryFromReply(reply('note', { visibility: 'private' }), scope, 'ja');
  assert.equal(note.eventType, 'comment.created');
  assert.equal(note.audience, 'internal');
  assert.equal(note.summary, '非公開メモ');
});

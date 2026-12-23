import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { autoReplyEditor, replyExcluded, replyIssue } from '../public/views/auto-reply.js';
import { CHROME_BIN, TIMEOUT, chromeAvailable, launchChrome, sleep, stopChrome } from './chrome.mjs';

const title = 'TypeScript の初回ビルドで TS2307 が出る場合';
const body = 'プロジェクトのルートで npm ci を実行します。';
const approval = { id: 'typescript', version: 1, keyword: 'TypeScript' };

test('reply approvals validate normalized keywords and never substitute updated article text', () => {
  const data = { provider: 'local', providers: ['openai'], articles: [approval], candidates: [
    { id: approval.id, version: 1, title, body: '</p><img>' },
    { id: 'other', version: 1, title, body },
  ] };
  const check = (articles, provider = 'local') => replyIssue({ provider, articles }, data);
  assert.equal(check([approval]), '');
  assert.ok(check([]));
  assert.equal(check([], 'off'), '');
  assert.ok(check([approval], 'opencode-go'));
  assert.ok(check([approval, { ...approval, keyword: 'TS2307' }]));
  assert.ok(check([approval, { ...approval, id: 'other', keyword: 'ＴｙｐｅＳｃｒｉｐｔ' }]));
  for (const keyword of ['TS', '2307', 'LedgerBuild', 'Script']) assert.ok(check([{ ...approval, keyword }]));
  assert.match(autoReplyEditor(data), /&lt;\/p&gt;&lt;img&gt;/);
  data.candidates[0] = { ...data.candidates[0], version: 2, body: 'Unapproved content' };
  assert.ok(check([approval]));
  assert.equal(check([approval], 'off'), '');
  const stale = autoReplyEditor(data);
  assert.match(stale, /data-version="1"/);
  assert.match(stale, /reply-stale/);
  assert.doesNotMatch(stale, /Unapproved content/);
});

test('excluded article panel escapes titles and shows human-readable reason labels', () => {
  assert.equal(replyExcluded([], 0, true), '');
  const html = replyExcluded([
    { id: 'bad"><script>', version: 3, title: '<b>Bad</b> & "quoted"', reasons: ['too_long', 'restricted'] },
    { id: 'lines', version: 2, title: 'Lines', reasons: ['too_many_lines', 'unsafe', 'empty', 'formatting'] },
  ], 5, true);
  assert.match(html, /^<details class="auto-reply-excluded" open>/);
  assert.match(html, /候補外になっている全社公開記事（5 件）— 選べない理由を確認/);
  assert.match(html, /href="#article\/bad%22%3E%3Cscript%3E\?version=3"/);
  assert.match(html, /&lt;b&gt;Bad&lt;\/b&gt; &amp; &quot;quoted&quot; \(v3\)/);
  assert.doesNotMatch(html, /<b>Bad<\/b>|<script>/);
  assert.match(html, /data-reason="too_long"[^>]*>1,200 文字を超えています/);
  assert.match(html, /data-reason="restricted"[^>]*>認証・パスワード/);
  assert.match(html, /data-reason="too_many_lines"[^>]*>本文が 6 行を超えています/);
  assert.match(html, /data-reason="unsafe"[^>]*>URL・HTML・起票案内/);
  assert.match(html, /data-reason="empty"[^>]*>本文が空か/);
  assert.match(html, /data-reason="formatting"[^>]*>見出し・箇条書き・太字/);
  assert.match(html, /全社公開・1,200 文字以内・本文 6 行以内/);
  assert.match(html, /認証・パスワード・URL・起票案内/);
  assert.match(html, /data-excluded-note>1,200文字超の記事は文字数のみで候補外として表示します/);
  assert.match(html, /候補外は最大10件表示します/);
  assert.doesNotMatch(replyExcluded([{ id: 'x', version: 1, title: 'X', reasons: ['unknown'] }]), / open>/);
});

test('admin searches beyond the first page, reviews the excerpt, stops and explicitly reapproves a revised article', {
  timeout: 120_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-auto-reply-ui-'));
  let app, cdp, chrome;
  try {
    // An isolated database with synthetic articles. No ticket or model call.
    app = await start({ assist:{ enabled:true, openai:'test-only' } });
    const article = id => app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(id);
    const version = (id, n, name, excerpt) => app.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES (?,?,?,'IT',?,'company','admin',?)`).bind(id, n, name, excerpt, new Date().toISOString());
    const fixtures = [article(approval.id), version(approval.id, 1, title, body)];
    for (let i = 0; i < 31; i++) {
      const id = 'guide-' + i;
      fixtures.push(article(id), version(id, 1, 'Guide for workspace ' + i, 'Browse recent files in the workspace.'));
    }
    fixtures.push(
      article('excluded-url'),
      version('excluded-url', 1, 'ExcludedUrlAlpha 手順', 'https://example.test/private'),
      article('excluded-long'),
      version('excluded-long', 1, 'ExcludedLongBeta 手順', 'あ'.repeat(1201)),
    );
    await app.db.batch(fixtures);
    ({ cdp, chrome } = await launchChrome(profile));
    async function evaluate(expression) {
      const r = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise:true, returnByValue:true, userGesture:true,
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result?.value;
    }
    async function wait(expression) {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(40);
      }
      assert.fail(expression + ' timed out. ' + await evaluate('document.querySelector("#auto-reply")?.innerText'));
    }
    const host = 'document.querySelector("#auto-reply")';
    const form = 'document.querySelector("#auto-reply-policy")';
    const read = () => evaluate("fetch('/api/v1/assist/auto-reply').then(r => r.json())");
    const set = (name, value) => evaluate(`(() => {
      const input = ${form}.elements.${name};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles:true }));
    })()`);
    const click = selector => evaluate(`${form}.querySelector('${selector}').click()`);
    const save = () => evaluate(`${form}.requestSubmit()`);
    const saved = () => wait(`!${host}.hasAttribute('data-dirty')`);
    await cdp.send('Page.navigate', { url:app.url.origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="admin"]').click()`);
    await wait("!!document.querySelector('#nav a')");
    await evaluate("location.hash='#assist?view=reply'");
    await wait(`!!${form}`);
    await evaluate(`${host}.open=true; window.confirm = message => { window.question = message; return false; }`);
    const excludedHost = `${form}.querySelector('[data-excluded-host]')`;
    assert.ok(await evaluate(`${excludedHost}.querySelectorAll('.auto-reply-excluded li').length`) >= 2);
    assert.equal(await evaluate(`${excludedHost}.querySelector('.auto-reply-excluded').open`), false);
    const excludedText = await evaluate(`${excludedHost}.querySelector('.auto-reply-excluded').textContent`);
    const initialExcludedCount = await evaluate(`${excludedHost}.querySelectorAll('.auto-reply-excluded li').length`);
    assert.match(excludedText, new RegExp(`候補外になっている全社公開記事（${initialExcludedCount} 件）— 選べない理由を確認`));
    assert.match(excludedText, /ExcludedUrlAlpha 手順 \(v1\)/);
    assert.match(excludedText, /ExcludedLongBeta 手順 \(v1\)/);
    assert.match(excludedText, /認証・パスワード/);
    assert.match(excludedText, /1,200 文字を超えています/);
    assert.match(excludedText, /全社公開・1,200 文字以内・本文 6 行以内/);
    await set('query', 'Excluded');
    await click('[data-search]');
    await wait(`!!${excludedHost}.querySelector('.auto-reply-excluded[open]')`);
    assert.equal(await evaluate(`${excludedHost}.querySelectorAll('.auto-reply-excluded li').length`), 2);
    assert.match(await evaluate(`${excludedHost}.textContent`), /ExcludedLongBeta 手順 \(v1\)/);
    assert.equal(await evaluate(`${form}.querySelector('select[name="candidate"]').value`), '');
    for (const width of [1440, 768, 375, 320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
      assert.ok(await evaluate(`${host}.scrollWidth <= ${host}.clientWidth + 1`), 'Excluded overflow at ' + width);
    }
    await set('query', 'TypeScript');
    await click('[data-search]');
    await wait(`!!${form}.querySelector('option[value=typescript]') && !${excludedHost}.querySelector('.auto-reply-excluded')`);
    assert.ok(!(await read()).candidates.some(x => x.id === approval.id));
    await set('candidate', approval.id);
    await click('[data-add]');
    await set('keyword', approval.keyword);
    await set('provider', 'openai');
    assert.match(await evaluate(`${host}.innerText`), /外部AI/);
    await set('provider', 'local');
    await set('query', 'Guide');
    await click('[data-search]');
    await wait(`!!${form}.querySelector('option[value=guide-1]')`);
    assert.equal(await evaluate(`${form}.querySelector('.reply-excerpt').textContent`), body);
    await save();
    await wait("typeof window.question === 'string'");
    assert.match(await evaluate('window.question'), /TypeScript.*v1/);
    assert.equal((await read()).provider, 'off');
    await evaluate("location.hash='#home'");
    await wait("location.hash==='#assist?view=reply' && window.question.includes('破棄')");
    assert.equal(await evaluate(`${form}.elements.keyword.value`), approval.keyword);
    await evaluate('window.confirm = () => true');
    await save();
    await saved();
    assert.deepEqual((await read()).articles, [approval]);

    const revised = 'プロジェクトのルートで npm ci を実行し、ビルドを再試行します。';
    await app.db.batch([version(approval.id, 2, title, revised), app.db.prepare(
      'UPDATE articles SET current_version=2,published_version=2 WHERE id=?').bind(approval.id)]);
    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await cdp.send('Emulation.setDeviceMetricsOverride', { width:375, height:860, deviceScaleFactor:1, mobile:false });
    await evaluate("location.hash='#assist?view=reply&mobile=1'");
    await wait(`!!${form}?.querySelector('.reply-stale')`);
    await evaluate(`${host}.open=true`);
    assert.doesNotMatch(await evaluate(`${host}.innerText`), /再試行/);
    await set('provider', 'off');
    await save();
    await saved();
    assert.equal((await read()).provider, 'off');
    assert.deepEqual((await read()).articles, [approval]);
    await set('provider', 'local');
    await save();
    assert.match(await evaluate(`${form}.querySelector('.form-error').textContent`), /unavailable/);
    await click('[data-remove]');
    await set('candidate', approval.id);
    await click('[data-add]');
    await set('keyword', approval.keyword);
    assert.equal(await evaluate(`${form}.querySelector('.form-error').hidden`), true);
    assert.equal(await evaluate(`${form}.querySelector('.reply-excerpt').textContent`), revised);
    assert.equal(await evaluate(`${host}.scrollWidth <= ${host}.clientWidth + 1`), true);
    await evaluate('window.confirm = message => { window.question = message; return true; }');
    await save();
    await saved();
    assert.match(await evaluate('window.question'), /TypeScript.*v2/);
    assert.deepEqual((await read()).articles, [{ ...approval, version:2 }]);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});

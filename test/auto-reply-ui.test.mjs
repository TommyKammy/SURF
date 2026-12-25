import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { autoReplyEditor, replyExcluded, replyIssue, replyModeCopy, trialResultHTML } from '../public/views/auto-reply.js';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';
import { navigation } from './company-helpers.mjs';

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

test('trial result renders code notes, related article, provider-off suppression and mode-aware save effects', () => {
  const off = trialResultHTML({
    outcome: 'no_reply', reason: 'priority_not_p4', mode: 'normal', externalCheck: true,
    notes: ['provider_off', 'external_check', 'consent_required', 'unknown_code'],
    related: { id: 'rel-1', version: 2, title: 'Related Guide' },
  });
  assert.match(off, /原因の記事/);
  assert.match(off, /href="#article\/rel-1\?version=2"/);
  assert.match(off, /Related Guide v2/);
  assert.match(off, /判定方法が停止中のため、実際は自動返信されません/);
  assert.match(off, /補足情報があります/);
  assert.doesNotMatch(off, /全対象です/);
  assert.doesNotMatch(off, /実際に送信され得ます/);
  assert.equal((off.match(/外部AIの確認が加わります/g) ?? []).length, 1);
  const shadow = trialResultHTML({
    outcome: 'no_reply', reason: 'policy_review', mode: 'shadow', externalCheck: false,
    notes: ['policy_not_checked_in_shadow'],
  });
  assert.match(shadow, /観測のみでは規程の照合をしないため、観測結果では返信候補として記録される場合があります/);
  assert.match(shadow, /観測のみ/);
  const competing = trialResultHTML({
    outcome: 'no_reply', reason: 'competing_article', mode: 'normal', externalCheck: false, notes: [],
    related: { id: 'compete-1', version: 3, title: 'Competing Guide' },
  });
  assert.match(competing, /競合する記事/);
  assert.match(competing, /href="#article\/compete-1\?version=3"/);
  assert.match(competing, /Competing Guide v3/);
  assert.match(competing, /同じ話題の記事が複数あると、どちらを送るべきか判断できないため返信しません。件名をより具体的にするか、別の話題の記事を選んでください。/);
  assert.doesNotMatch(competing, /取り下げ|削除/);
  const limited = trialResultHTML({
    outcome: 'no_reply', reason: 'competing_article', mode: 'normal', externalCheck: false, notes: [],
    related: { id: 'limited-1', version: 1, title: '閲覧範囲の限られた記事' },
  });
  assert.match(limited, /閲覧範囲の限られた記事/);
  const first = replyModeCopy('local', true, { mode: 'normal', active: false });
  assert.match(first.effect, /初回の有効化は観測のみから始まる/);
  assert.doesNotMatch(first.effect, /自動返信され得ます/);
  assert.match(replyModeCopy('local', true, { mode: 'normal', active: true }).effect, /自動返信され得ます/);
  assert.doesNotMatch(replyModeCopy('local', true, { mode: 'shadow', active: true }).effect, /自動返信され得ます/);
  assert.match(replyModeCopy('local', true, { mode: 'shadow', active: true }).effect, /観測のみ/);
  assert.doesNotMatch(replyModeCopy('local', true, { mode: 'paused', active: true }).effect, /自動返信され得ます/);
  assert.match(replyModeCopy('local', true, { mode: 'paused', active: true }).effect, /停止中/);
  assert.doesNotMatch(replyModeCopy('local', true, { mode: 'limited', active: true }).effect, /自動返信され得ます/);
  assert.match(replyModeCopy('local', true, { mode: 'limited', active: true }).effect, /限定運用の承認が外れる/);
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
    await approveAssist((await client(app)).api, 'openai', ['reply']);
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
      assert.fail(expression + ' timed out. ' + await evaluate('document.querySelector("#auto-reply")?.innerText') + '\n' + await describePage(evaluate));
    }
    const host = 'document.querySelector("#auto-reply")';
    const form = 'document.querySelector("#auto-reply-policy")';
    const candidates = `${form}.querySelector('[data-candidate-host]')`;
    const read = () => evaluate("fetch('/api/v1/assist/auto-reply').then(r => r.json())");
    const set = (name, value) => evaluate(`(() => {
      const input = ${form}.elements.${name};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles:true }));
    })()`);
    const click = selector => evaluate(`${form}.querySelector('${selector}').click()`);
    const addRow = id => evaluate(`${form}.querySelector('[data-candidate][data-id="${id}"] [data-add]').click()`);
    const save = () => evaluate(`${form}.requestSubmit()`);
    const saved = () => wait(`!${host}.hasAttribute('data-dirty')`);
    const { go } = navigation({ evaluate, until: wait });
    await cdp.send('Page.navigate', { url:app.url.origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="admin"]').click()`);
    await wait("!!document.querySelector('#nav a')");
    await go('#assist?view=reply');
    await wait(`!!${form}`);
    assert.equal(await evaluate(`${candidates}.querySelector('details.reply-unavailable')?.open`), false);
    await evaluate(`${candidates}.querySelector('details.reply-unavailable summary').click()`);
    await evaluate(`${host}.open=true; window.confirm = message => { window.question = message; return false; }`);
    const initialRows = await evaluate(`[...${candidates}.querySelectorAll('[data-candidate][data-state="unavailable"]')].map(row => row.innerText)`);
    assert.ok(initialRows.length >= 2);
    assert.ok(initialRows.some(text => text.includes('ExcludedUrlAlpha 手順') && text.includes('認証・パスワード')));
    assert.ok(initialRows.some(text => text.includes('ExcludedLongBeta 手順') && text.includes('1,200 文字を超えています')));
    assert.match(await evaluate(`${candidates}.innerText`), /自動返信に使えない記事（\d+件）|認証・パスワード/);
    await set('query', 'Excluded');
    await click('[data-search]');
    await wait(`!!${form}.querySelector('[data-candidate][data-id="excluded-url"]') && !${candidates}.innerText.includes('Guide for workspace')`);
    await evaluate(`${candidates}.querySelector('details.reply-unavailable summary').click()`);
    const excludedRows = await evaluate(`[...${form}.querySelectorAll('[data-candidate][data-state="unavailable"]')].map(row => row.innerText)`);
    assert.equal(excludedRows.length, 2);
    const urlRow = excludedRows.find(text => text.includes('ExcludedUrlAlpha 手順'));
    const longRow = excludedRows.find(text => text.includes('ExcludedLongBeta 手順'));
    assert.ok(longRow.includes('1,200 文字を超えています') && longRow.includes('記事を開いて直す'));
    assert.ok(urlRow.includes('この話題は担当者の対応に残すことをおすすめします。自動返信は、別の話題の短い記事から始めてください。'));
    assert.ok(urlRow.includes('認証・パスワード'));
    assert.ok(urlRow.includes('[redacted]'));
    assert.match(urlRow, /認証・パスワード・権限など機密語を含みます・URL・HTML/);
    assert.equal(await evaluate(`${form}.querySelector('[data-candidate][data-id="excluded-url"] [data-add]')`), null);
    assert.equal(await evaluate(`${form}.querySelector('[data-candidate][data-id="excluded-url"] [data-create-separate]')`), null);
    assert.equal(await evaluate(`${form}.querySelector('[data-candidate][data-id="excluded-url"] .reply-candidate-reasons')`), null);
    for (const width of [1440, 768, 375, 320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
      assert.ok(await evaluate(`${host}.scrollWidth <= ${host}.clientWidth + 1`), 'Excluded overflow at ' + width);
    }
    await set('query', 'TypeScript');
    await click('[data-search]');
    await wait(`!!${form}.querySelector('[data-candidate][data-id="typescript"][data-state="available"]') && !${candidates}.innerText.includes('ExcludedUrlAlpha')`);
    assert.ok(!(await read()).candidates.some(x => x.id === approval.id));
    await addRow(approval.id);
    await set('keyword', approval.keyword);
    await set('provider', 'openai');
    assert.match(await evaluate(`${host}.innerText`), /外部AI/);
    await set('provider', 'local');
    await set('query', 'Guide');
    await click('[data-search]');
    await wait(`!!${form}.querySelector('[data-candidate][data-id="guide-1"][data-state="available"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] .reply-excerpt').textContent`), body);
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
    assert.deepEqual((await read()).articles, [{ id: approval.id, version: 1, keywords: [approval.keyword] }]);

    const revised = 'プロジェクトのルートで npm ci を実行し、ビルドを再試行します。';
    await app.db.batch([version(approval.id, 2, title, revised), app.db.prepare(
      'UPDATE articles SET current_version=2,published_version=2 WHERE id=?').bind(approval.id)]);
    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await cdp.send('Emulation.setDeviceMetricsOverride', { width:375, height:860, deviceScaleFactor:1, mobile:false });
    await go('#assist?view=reply&mobile=1');
    await wait(`!!${form}?.querySelector('.reply-stale')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] [data-keyword-chip]').dataset.keywordChip`), approval.keyword);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] [data-remove-keyword]')`), null);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] [data-add-keyword]')`), null);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] [data-keyword]')`), null);
    assert.ok(await evaluate(`!!${form}.querySelector('[data-article] [data-remove]')`));
    await evaluate(`${host}.open=true`);
    assert.doesNotMatch(await evaluate(`${host}.innerText`), /再試行/);
    await set('provider', 'off');
    await save();
    await saved();
    assert.equal((await read()).provider, 'off');
    assert.deepEqual((await read()).articles, [{ id: approval.id, version: 1, keywords: [approval.keyword] }]);
    await set('provider', 'local');
    await save();
    assert.match(await evaluate(`${form}.querySelector('[data-policy-error]').textContent`), /unavailable/);
    await click('[data-remove]');
    await wait(`!!${form}.querySelector('[data-candidate][data-id="typescript"][data-version="2"] [data-add]')`);
    await addRow(approval.id);
    await set('keyword', approval.keyword);
    assert.equal(await evaluate(`${form}.querySelector('[data-policy-error]').hidden`), true);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] .reply-excerpt').textContent`), revised);
    assert.equal(await evaluate(`${host}.scrollWidth <= ${host}.clientWidth + 1`), true);
    await evaluate('window.confirm = message => { window.question = message; return true; }');
    await save();
    await saved();
    assert.match(await evaluate('window.question'), /TypeScript.*v2/);
    assert.deepEqual((await read()).articles, [{ id: approval.id, version: 2, keywords: [approval.keyword] }]);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});

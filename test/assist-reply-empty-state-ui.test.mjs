import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { browser } from './company-helpers.mjs';
import { autoReplyTemplate } from '../public/views/knowledge.js';
import { replyCopyFor } from '../public/views/auto-reply.js';

const form = "document.querySelector('#auto-reply-policy')";
const host = "document.querySelector('#auto-reply')";

async function loginAdmin(evaluate, until, origin) {
  await evaluate(`location.href='${origin}'`);
  await until(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
  await evaluate(`document.querySelector('[data-action="login"][data-id="admin"]').click()`);
  await until("!!document.querySelector('#nav a')");
}

function fillTrial(title, description) {
  return `(() => {
    const f=${form};
    f.elements.title.value=${JSON.stringify(title)};
    f.elements.description.value=${JSON.stringify(description)};
    f.elements.title.dispatchEvent(new Event('input',{bubbles:true}));
    f.elements.description.dispatchEvent(new Event('input',{bubbles:true}));
  })()`;
}

async function publish(api, fields) {
  const { targetId } = await api('admin', 'articles', {
    category: 'IT/テスト', visibility: 'company', publication: 'publish', ...fields,
  });
  return targetId;
}

test('Chrome: initial data guides an administrator from the empty reply state through template publish, suggestion trial and observe-only save', {
  timeout: 180_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const jaCopy = replyCopyFor('ja');
  const jaTemplate = autoReplyTemplate('ja');
  await browser(t, async ({ evaluate, until, cdp, go, rerender }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await go('#assist?view=reply');
    await until(`!!${form} && !!${host}?.open`);

    // Initial seed has no selectable articles, only two excluded articles.
    await until(`!!${form}.querySelector('[data-empty-state]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-empty-heading]').innerText`), '自動返信に使える記事がまだありません');
    assert.match(await evaluate(`${form}.querySelector('[data-empty-state]').innerText`), /記事の文面をそのまま依頼者に送ります/);
    assert.equal(await evaluate(`${form}.querySelector('[data-template-article]').getAttribute('href')`), '#knowledge?mode=edit&template=auto-reply');
    assert.equal(await evaluate(`${form}.querySelector('[data-template-article]').innerText`), 'ひな形から記事を作る');
    assert.equal(await evaluate(`${form}.querySelector('[data-blank-article]').getAttribute('href')`), '#knowledge?mode=edit&new=1');
    assert.equal(await evaluate(`${form}.querySelector('[data-blank-article]').innerText`), '空の記事を作る');
    assert.equal(await evaluate(`${form}.querySelector('[data-article-hint]').hidden`), true);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-guide]').hidden`), true);

    // A search miss uses its own wording instead of the initial guidance.
    await evaluate(`(() => { const q=${form}.elements.query; q.value='NoSuchTerm'; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`${form}.querySelector('[data-search]').click()`);
    await until(`!!${form}.querySelector('[data-empty-available]')`);
    assert.match(await evaluate(`${form}.querySelector('[data-empty-available]').innerText`), /『NoSuchTerm』に一致する使える記事はありません/);
    assert.doesNotMatch(await evaluate(`${form}.querySelector('[data-empty-available]').innerText`), /自動返信に使える記事がまだありません/);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-hint]').hidden`), true);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-guide]').hidden`), true);
    await evaluate(`(() => { const q=${form}.elements.query; q.value=''; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`${form}.querySelector('[data-search]').click()`);
    await until(`!!${form}.querySelector('[data-empty-state]')`);

    // Steps 2 and 4 show only their heading and one line while no article is selected.
    for (const [step, selector] of [['keywords', '#reply-keywords'], ['method', '#reply-method']]) {
      assert.equal(await evaluate(`${form}.querySelector('${selector} [data-step-compact="${step}"]').hidden`), false);
      assert.equal(await evaluate(`${form}.querySelector('${selector} [data-step-compact="${step}"]').innerText`), '先に記事を追加してください');
      assert.equal(await evaluate(`${form}.querySelector('${selector} [data-step-body="${step}"]').hidden`), true);
      assert.equal(await evaluate(`[...${form}.querySelectorAll('${selector} [data-step-body="${step}"] input, ${selector} [data-step-body="${step}"] select, ${selector} [data-step-body="${step}"] button')].every(el => el.offsetParent === null)`), true);
    }
    assert.equal(await evaluate(`${form}.querySelector('[data-trial]').disabled`), false);
    assert.equal(await evaluate(`${form}.elements.title.value`), '');
    assert.equal(await evaluate(`${form}.elements.description.value`), '');
    assert.equal(await evaluate(`${form}.elements.title.placeholder`), jaCopy.trialTitlePlaceholder);
    assert.equal(await evaluate(`${form}.elements.description.placeholder`), jaCopy.trialDescriptionPlaceholder);

    // Excluded articles are folded, closed initially, and open on demand.
    const unavailable = `${form}.querySelector('details.reply-unavailable')`;
    assert.equal(await evaluate(`${unavailable}.open`), false);
    assert.equal(await evaluate(`${unavailable}.querySelector('summary').innerText`), '自動返信に使えない記事（2件）');
    await evaluate(`${unavailable}.querySelector('summary').click()`);
    await until(`${unavailable}.open`);
    assert.match(await evaluate(`${unavailable}.innerText`), /記事そのものに問題があるわけではありません。文面をそのまま送ると安全でない内容を含むため、自動返信だけに使えません。/);
    assert.match(await evaluate(`${unavailable}.innerText`), /VPN に接続できないとき/);
    assert.match(await evaluate(`${unavailable}.innerText`), /パスワードを忘れたとき/);
    assert.equal(await evaluate(`[...${unavailable}.querySelectorAll('.reply-state')].every(el => el.textContent.trim() === '自動返信には使えません')`), true);
    const unavailableRows = await evaluate(`[...${unavailable}.querySelectorAll('[data-candidate]')].map(row => ({
      title: row.querySelector('strong')?.textContent ?? '', id: row.dataset.id,
      text: row.innerText, issues: [...row.querySelectorAll('[data-issues] q')].map(el => el.textContent),
    }))`);
    const vpnRow = unavailableRows.find(row => row.title.includes('VPN'));
    assert.match(vpnRow.text, /この話題は担当者の対応に残すことをおすすめします。自動返信は、別の話題の短い記事から始めてください。/);
    assert.match(vpnRow.text, /多要素認証の通知を承認します。/);
    assert.ok(vpnRow.issues.length > 0);
    assert.ok(vpnRow.issues.every(text => !/^\s*(?:-|##)\s/.test(text)));
    assert.equal(await evaluate(`${unavailable}.querySelector('[data-candidate][data-id="b0000000-0000-4000-8000-000000000001"] [data-create-separate]')`), null);
    assert.equal(await evaluate(`${unavailable}.querySelector('[data-candidate][data-id="b0000000-0000-4000-8000-000000000001"] .reply-candidate-reasons')`), null);
    assert.match(await evaluate(`${unavailable}.querySelector('[data-candidate][data-id="b0000000-0000-4000-8000-000000000001"] [data-support-topic]').innerText`), /この話題は担当者の対応に残すことをおすすめします/);
    const passwordRow = unavailableRows.find(row => row.title.includes('パスワード'));
    assert.match(passwordRow.text, /この話題は担当者の対応に残すことをおすすめします。自動返信は、別の話題の短い記事から始めてください。/);
    assert.doesNotMatch(passwordRow.text, /記事を開いて直す|短い記事を別に作る/);
    assert.equal(await evaluate(`${unavailable}.querySelector('[data-candidate][data-id="b0000000-0000-4000-8000-000000000002"] [data-support-topic]') !== null`), true);
    assert.equal(await evaluate(`!!${unavailable}.querySelector('[data-create-separate]')`), false);

    // 390px and dark mode have no horizontal overflow on the initial state.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.documentElement.dataset.theme='dark'");
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate(`${host}.scrollWidth <= ${host}.clientWidth + 1`), true);
    assert.notEqual(await evaluate("getComputedStyle(document.body).backgroundColor"), 'rgb(255, 255, 255)');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

    // Pressing Try with empty fields explains where to type and focuses the first empty field.
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-fields-error]').hidden`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-fields-error]').innerText`), '件名と詳細を入力してください。');
    assert.equal(await evaluate('document.activeElement?.name'), 'title');

    // With no selected articles the trial suggests unusable seed articles as a result.
    await evaluate(fillTrial('VPN に接続できない', '今朝から接続できません。'));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && !!${form}.querySelector('[data-trial-result] [data-trial-suggestion]')`);
    const seedSuggestion = await evaluate(`${form}.querySelector('[data-trial-result]').innerText`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-conclusion]').innerText`), '似た記事はありますが、自動返信には使えません');
    assert.match(seedSuggestion, /VPN に接続できないとき/);
    assert.match(seedSuggestion, /認証・パスワード|URL・HTML/);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-template]').getAttribute('href')`), '#knowledge?mode=edit&template=auto-reply');

    // An inquiry with no search hit offers the conclusion and template link.
    await evaluate(fillTrial('プリンターで用紙切れになった', '用紙を補充しても印刷が再開しません。手順を教えてください。'));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && ${form}.querySelector('[data-trial-result]').innerText.includes('この問い合わせに合う記事が見つかりません')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-conclusion]').innerText`), 'この問い合わせに合う記事が見つかりません');
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-template]').getAttribute('href')`), '#knowledge?mode=edit&template=auto-reply');

    const beforeTemplate = (await app.db.prepare('SELECT count(*) n FROM articles').first()).n;
    await rerender(() => evaluate(`${form}.querySelector('[data-trial-result] [data-trial-template]').click()`));
    await until(`document.querySelector('#dialog')?.open && !!document.querySelector('#save-article')`);
    const template = await evaluate(`(() => {
      const f=document.querySelector('#save-article');
      return {
        title:f.elements.title.value, body:f.elements.body.value, category:f.elements.category.value,
        visibility:f.elements.visibility.value, notice:document.querySelector('[data-article-template-notice]')?.innerText ?? '',
      };
    })()`);
    assert.equal(template.title, jaTemplate.title);
    assert.equal(template.body, jaTemplate.body);
    assert.equal(template.category, jaTemplate.category);
    assert.equal(template.visibility, 'company');
    assert.equal(template.notice, jaTemplate.notice);
    assert.equal((await app.db.prepare('SELECT count(*) n FROM articles').first()).n, beforeTemplate, 'template must not save automatically');

    // Publishing the template opens the article view with the existing link back.
    await rerender(() => evaluate(`document.querySelector('#save-article button[value="publish"]').click()`));
    await until("location.hash.startsWith('#article/') && !!document.querySelector('[data-auto-reply-link]')");
    const publishedId = await evaluate(`new URLSearchParams(location.hash.split('?')[1]).get('article') ?? location.hash.split('/')[1]`);
    assert.ok(publishedId);
    assert.equal(await evaluate(`document.querySelector('[data-auto-reply-link]').getAttribute('href')`), '#assist?view=reply&article=' + publishedId);
    await rerender(() => evaluate("document.querySelector('[data-auto-reply-link]').click()"));
    await until(`location.hash==='#assist?view=reply&article=${publishedId}' && !!${form}`);
    await until(`!!${form}.querySelector('[data-candidate][data-focus="true"][data-state="available"]')`);
    assert.equal(await evaluate(`!!${form}.querySelector('[data-empty-state]')`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-hint]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-hint]').innerText`), jaCopy.hint);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-guide]').hidden`), false);
    assert.match(await evaluate(`${form}.querySelector('[data-article-guide]').innerText`), /自動返信には使えません/);
    assert.doesNotMatch(await evaluate(`${form}.querySelector('[data-article-guide]').innerText`), /選べません/);

    // Adding the focused article opens steps 2 and 4 and focuses its keyword field.
    await evaluate(`${form}.querySelector('[data-candidate][data-focus="true"] [data-add]').click()`);
    await until(`!!${form}.querySelector('[data-article="${publishedId}"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-body="keywords"]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-compact="keywords"]').hidden`), true);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-body="method"]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-compact="method"]').hidden`), true);
    assert.equal(await evaluate(`document.activeElement === ${form}.querySelector('[data-article="${publishedId}"] input')`), true);
    await until(`!!${form}.querySelector('[data-article="${publishedId}"] [data-keyword="プリンター"]')`);
    const row = `[data-article="${publishedId}"]`;
    const chips = () => evaluate(`[...${form}.querySelectorAll('${row} [data-keyword-chip]')].map(el => el.dataset.keywordChip)`);
    const pressed = word => evaluate(`${form}.querySelector('${row} [data-keyword="${word}"]').getAttribute('aria-pressed')`);
    const inputValue = () => evaluate(`${form}.querySelector('${row} input[name="keyword"]').value`);
    const setManual = value => evaluate(`(() => {
      const input=${form}.querySelector('${row} input[name="keyword"]');
      input.focus();
      input.value=${JSON.stringify(value)};
      input.dispatchEvent(new InputEvent('input',{bubbles:true,data:${JSON.stringify(value)},inputType:'insertText'}));
    })()`);
    const enterKeyword = async (options = {}) => evaluate(`(() => {
      const input=${form}.querySelector('${row} input[name="keyword"]');
      input.focus();
      const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,isComposing:${Boolean(options.composing)}});
      ${options.keyCode ? `Object.defineProperty(event,'keyCode',{value:${options.keyCode}});` : ''}
      input.dispatchEvent(event);
      return { prevented:event.defaultPrevented, value:input.value, active:document.activeElement===input };
    })()`);
    assert.deepEqual(await chips(), []);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-keyword-required]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('${row} input[name="keyword"]').required`), false);
    await evaluate(fillTrial(jaCopy.trialTitlePlaceholder, jaCopy.trialDescriptionPlaceholder));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && ${form}.querySelector('[data-trial-result]').innerText.includes(${JSON.stringify(jaCopy.keywordsRequired)})`);
    await evaluate(`${form}.requestSubmit()`);
    await until(`!${form}.querySelector('[data-policy-error]').hidden`);
    assert.equal(await evaluate(`${form}.querySelector('[data-policy-error]').innerText`), jaCopy.keywordsRequired);

    // Candidate buttons add and remove independently without clearing other choices.
    await evaluate(`${form}.querySelector('${row} [data-keyword="プリンター"]').click()`);
    assert.deepEqual(await chips(), ['プリンター']);
    assert.equal(await evaluate(`${form}.querySelector('${row} input[name="keyword"]').value`), '');
    assert.equal(await pressed('プリンター'), 'true');
    await evaluate(`${form}.querySelector('${row} [data-keyword="対処手順"]').click()`);
    assert.deepEqual(await chips(), ['プリンター', '対処手順']);
    assert.equal(await pressed('プリンター'), 'true');
    assert.equal(await pressed('対処手順'), 'true');
    await evaluate(`${form}.querySelector('${row} [data-keyword="対処手順"]').click()`);
    assert.deepEqual(await chips(), ['プリンター']);
    assert.equal(await pressed('プリンター'), 'true');
    assert.equal(await pressed('対処手順'), 'false');
    await evaluate(`${form}.querySelector('${row} [data-keyword="対処手順"]').click()`);
    await evaluate(`${form}.querySelector('${row} [data-keyword="用紙切れ"]').click()`);
    assert.deepEqual(await chips(), ['プリンター', '対処手順', '用紙切れ']);

    // Removing a chip with × focuses the next remove control, then the input.
    const removedFirst = await evaluate(`(() => {
      const button=${form}.querySelector('${row} [data-keyword-chip="プリンター"] [data-remove-keyword]');
      const label=button.getAttribute('aria-label');
      button.click();
      return { label, next:document.activeElement?.dataset?.removeKeyword ?? null };
    })()`);
    assert.equal(removedFirst.label, '「プリンター」を削除');
    assert.equal(removedFirst.next, '対処手順');
    assert.deepEqual(await chips(), ['対処手順', '用紙切れ']);
    const removedLast = await evaluate(`(() => {
      const button=${form}.querySelector('${row} [data-keyword-chip="用紙切れ"] [data-remove-keyword]');
      button.click();
      return { name:document.activeElement?.name, tag:document.activeElement?.tagName };
    })()`);
    assert.deepEqual(removedLast, { name: 'keyword', tag: 'INPUT' });
    assert.deepEqual(await chips(), ['対処手順']);

    // Candidate clicks preserve manual text; Enter and the add button add chips.
    await setManual('切れの');
    await evaluate(`${form}.querySelector('${row} [data-keyword="プリンター"]').click()`);
    assert.deepEqual(await chips(), ['対処手順', 'プリンター']);
    assert.equal(await inputValue(), '切れの');
    await setManual('');
    await setManual('紙切れ');
    const entered = await enterKeyword();
    assert.deepEqual(entered, { prevented: true, value: '', active: true });
    assert.deepEqual(await chips(), ['対処手順', 'プリンター', '紙切れ']);
    await setManual('TS');
    await enterKeyword();
    assert.equal(await inputValue(), 'TS');
    assert.match(await evaluate(`${form}.querySelector('${row} [data-keyword-error]').innerText`), /3〜48/);
    assert.deepEqual(await chips(), ['対処手順', 'プリンター', '紙切れ']);
    await setManual('紙切れ');
    await evaluate(`${form}.querySelector('${row} [data-add-keyword]').click()`);
    assert.equal(await inputValue(), '紙切れ');
    assert.match(await evaluate(`${form}.querySelector('${row} [data-keyword-error]').innerText`), /すでに選択/);
    assert.deepEqual(await chips(), ['対処手順', 'プリンター', '紙切れ']);
    await setManual('');

    // Unusable leftover text stops both trial and save, and is never dropped silently.
    await setManual('存在しない語');
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-keyword-error]').innerText`), jaCopy.invalidTerm);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result]').innerText`), jaCopy.invalidTerm);
    assert.equal(await evaluate('document.activeElement.name'), 'keyword');
    await evaluate(`${form}.requestSubmit()`);
    assert.equal(await evaluate(`${form}.querySelector('[data-policy-error]').innerText`), jaCopy.invalidTerm);
    assert.equal(await inputValue(), '存在しない語');
    assert.equal(await evaluate(`${host}.hasAttribute('data-dirty')`), true);
    await setManual('');

    // IME composition Enter is ignored and preserves the pending text.
    await setManual('切れの');
    const composing = await enterKeyword({ composing: true });
    assert.equal(composing.prevented, false);
    assert.equal(composing.value, '切れの');
    assert.deepEqual(await chips(), ['対処手順', 'プリンター', '紙切れ']);
    const keyCode229 = await enterKeyword({ keyCode: 229 });
    assert.equal(keyCode229.prevented, false);
    assert.equal(keyCode229.value, '切れの');
    assert.deepEqual(await chips(), ['対処手順', 'プリンター', '紙切れ']);
    assert.equal(await evaluate(`${host}.hasAttribute('data-dirty')`), true);

    // Pending manual text counts for trial and save, while the inquiry example stays.
    await evaluate(`(() => {
      window.__trialPayloads=[];
      const real=window.fetch.bind(window);
      window.__restoreFetch=real;
      window.fetch=(input,init={})=>{
        const url=typeof input==='string'?input:input.url;
        if(url.endsWith('/api/v1/assist/auto-reply-trial') && (init.method??'GET').toUpperCase()==='POST') {
          window.__trialPayloads.push(JSON.parse(init.body));
        }
        return real(input,init);
      };
    })()`);
    await evaluate(fillTrial(jaCopy.trialTitlePlaceholder, jaCopy.trialDescriptionPlaceholder));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && ${form}.querySelector('[data-trial-result]').innerText.includes('返信候補になる')`);
    const trialPayloads = await evaluate('window.__trialPayloads');
    assert.deepEqual(trialPayloads.at(-1).articles[0].keywords, ['対処手順', 'プリンター', '紙切れ', '切れの']);
    await evaluate('window.fetch=window.__restoreFetch; delete window.__restoreFetch');
    const replyResult = await evaluate(`${form}.querySelector('[data-trial-result]').innerText`);
    assert.match(replyResult, /承認済みの記事と一致/);
    assert.match(replyResult, /用紙トレイを開けて用紙を補充します。/);
    assert.equal(await inputValue(), '切れの');

    // Existing first-enable confirmation is kept, saves pending text and stays within 390px/dark.
    await evaluate(`(() => {
      window.__confirms=[];
      window.confirm=message => { window.__confirms.push(message); return true; };
      const p=${form}.elements.provider;
      p.value='local'; p.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await evaluate(`${form}.requestSubmit()`);
    await until(`!${host}.hasAttribute('data-dirty')`);
    const confirms = await evaluate('window.__confirms');
    assert.ok(confirms.length >= 1);
    assert.match(confirms[0], /プリンター 用紙切れの対処手順/);
    assert.match(confirms[0], /プリンター 用紙切れの対処手順 v1 · 対処手順、プリンター、紙切れ、切れの/);
    assert.match(confirms[0], /観測のみ/);
    const saved = await app.db.prepare('SELECT provider,articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1').first();
    assert.equal(saved.provider, 'local');
    assert.deepEqual(JSON.parse(saved.articles), [
      { id: publishedId, version: 1, keywords: ['対処手順', 'プリンター', '紙切れ', '切れの'] },
    ]);
    assert.equal((await app.db.prepare('SELECT mode FROM assist_modes ORDER BY version DESC LIMIT 1').first()).mode, 'shadow');

    // Reopening the settings reloads every saved keyword as chips.
    await go('#home');
    await until(`!${form}`);
    await go('#assist?view=reply');
    await until(`!!${form} && !!${form}.querySelector('${row}')`);
    assert.deepEqual(await chips(), ['対処手順', 'プリンター', '紙切れ', '切れの']);
    assert.equal(await inputValue(), '');
    assert.equal(await evaluate(`${host}.hasAttribute('data-dirty')`), false);
    assert.match(await evaluate(`${form}.querySelector('[data-save-effect]').innerText`), /観測のみ/);

    // Keyboard input and activation reach the 8-keyword limit, disabling additions.
    for (const keyword of ['リンター', 'ンター', 'れの対', 'の対処']) {
      await evaluate(`${form}.querySelector('${row} input[name="keyword"]').focus()`);
      await cdp.send('Input.insertText', { text: keyword });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
      });
      await until(`${form}.querySelectorAll('${row} [data-keyword-chip]').length === ${5 + ['リンター', 'ンター', 'れの対', 'の対処'].indexOf(keyword)}`);
    }
    assert.deepEqual(await chips(), [
      '対処手順', 'プリンター', '紙切れ', '切れの', 'リンター', 'ンター', 'れの対', 'の対処',
    ]);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-keyword="用紙切れ"]').disabled`), true);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-keyword="プリンター"]').disabled`), false);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-add-keyword]').disabled`), true);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-keyword-limit]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-keyword-limit]').innerText`), jaCopy.keywordLimit);
    await evaluate(`${form}.querySelector('${row} [data-keyword="用紙切れ"]').click()`);
    assert.equal((await chips()).length, 8);
    await setManual('用紙切れ');
    await enterKeyword();
    assert.equal((await chips()).length, 8);
    assert.equal(await inputValue(), '用紙切れ');
    assert.match(await evaluate(`${form}.querySelector('${row} [data-keyword-error]').innerText`), /8件まで/);
    await setManual('');

    // 390px and dark mode stay within the viewport even with eight chips.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.documentElement.dataset.theme='dark'");
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate(`${host}.scrollWidth <= ${host}.clientWidth + 1`), true);
    assert.notEqual(await evaluate("getComputedStyle(document.body).backgroundColor"), 'rgb(255, 255, 255)');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

    // Keyboard activation of a chip's × removes it and re-enables additions.
    await evaluate(`${form}.querySelector('${row} [data-keyword-chip="の対処"] [data-remove-keyword]').focus()`);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r',
      windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await until(`${form}.querySelectorAll('${row} [data-keyword-chip]').length === 7`);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-keyword="用紙切れ"]').disabled`), false);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-add-keyword]').disabled`), false);
    assert.equal(await evaluate(`${form}.querySelector('${row} [data-keyword-limit]').hidden`), true);
    assert.equal(await evaluate(`document.activeElement === ${form}.querySelector('${row} input[name="keyword"]')`), true);

    // Removing the last article keeps the method save area available for stopping.
    await evaluate(`${form}.querySelector('[data-article="${publishedId}"] [data-remove]').click()`);
    await until(`!${form}.querySelector('[data-article="${publishedId}"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-body="keywords"]').hidden`), true);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-compact="keywords"]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-body="method"]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-compact="method"]').hidden`), true);
    assert.equal(await evaluate(`${form}.elements.provider.value`), 'local');
    await evaluate(`(() => { const p=${form}.elements.provider; p.value='off'; p.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await evaluate(`${form}.requestSubmit()`);
    await until(`!${host}.hasAttribute('data-dirty')`);
    await until(`${form}.querySelector('[data-step-body="method"]').hidden === true && ${form}.querySelector('[data-step-compact="method"]').hidden === false`);
    const stopped = await app.db.prepare('SELECT provider,articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1').first();
    assert.equal(stopped.provider, 'off');
    assert.equal(stopped.articles, '[]');
  });
});

test('Chrome: English empty state, fold, search miss and template example contain no untranslated Japanese and the English sample is eligible', {
  timeout: 180_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const enCopy = replyCopyFor('en');
  const enTemplate = autoReplyTemplate('en');
  await browser(t, async ({ evaluate, until, cdp, go, rerender }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await go('#assist?view=reply&lang=en');
    await until(`location.hash==='#assist?view=reply&lang=en' && !!${form} && !!${host}?.open`);
    await until(`!!${form}.querySelector('[data-empty-state]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-empty-heading]').innerText`), 'No articles are ready for automatic replies yet');
    assert.equal(await evaluate(`${form}.querySelector('[data-template-article]').innerText`), 'Create from a template');
    assert.equal(await evaluate(`${form}.querySelector('[data-blank-article]').innerText`), 'Create a blank article');
    assert.equal(await evaluate(`${form}.querySelector('[data-step-compact="keywords"]').innerText`), 'Add an article first');
    assert.equal(await evaluate(`${form}.querySelector('[data-step-compact="method"]').innerText`), 'Add an article first');
    assert.equal(await evaluate(`${form}.querySelector('[data-article-hint]').hidden`), true);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-guide]').hidden`), true);
    assert.equal(await evaluate(`${form}.elements.title.placeholder`), enCopy.trialTitlePlaceholder);
    assert.equal(await evaluate(`${form}.elements.description.placeholder`), enCopy.trialDescriptionPlaceholder);
    const unavailable = `${form}.querySelector('details.reply-unavailable')`;
    assert.equal(await evaluate(`${unavailable}.querySelector('summary').innerText`), 'Articles unavailable for automatic replies (2)');
    await evaluate(`${unavailable}.querySelector('summary').click()`);
    await until(`${unavailable}.open`);
    assert.match(await evaluate(`${unavailable}.innerText`), /The article itself is not the problem/);
    assert.equal(await evaluate(`[...${unavailable}.querySelectorAll('.reply-state')].every(el => el.textContent.trim() === 'Cannot be used for automatic replies')`), true);
    assert.equal(await evaluate(`[...${unavailable}.querySelectorAll('[data-support-topic]')].length`), 2);
    assert.match(await evaluate(`${unavailable}.innerText`), new RegExp(enCopy.supportTopic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const leftoverFor = (selector) => evaluate(`(() => {
      const clone=(document.querySelector(${JSON.stringify(selector)}) ?? document.querySelector('#main')).cloneNode(true);
      clone.querySelectorAll('[data-no-i18n], option, .body-text').forEach(el => el.remove());
      return clone.innerText.match(/[\\u3040-\\u30ff\\u3400-\\u9fff]/g)?.slice(0,20) ?? [];
    })()`);
    assert.deepEqual(await leftoverFor('#main'), []);

    // Search miss uses distinct English wording.
    await evaluate(`(() => { const q=${form}.elements.query; q.value='NoSuchTerm'; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`${form}.querySelector('[data-search]').click()`);
    await until(`!!${form}.querySelector('[data-empty-available]')`);
    assert.match(await evaluate(`${form}.querySelector('[data-empty-available]').innerText`), /No usable articles match “NoSuchTerm”\./);
    assert.doesNotMatch(await evaluate(`${form}.querySelector('[data-empty-available]').innerText`), /No articles are ready/);

    await evaluate(`(() => { const q=${form}.elements.query; q.value=''; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`${form}.querySelector('[data-search]').click()`);
    await until(`!!${form}.querySelector('[data-template-article]')`);
    await rerender(() => evaluate(`${form}.querySelector('[data-template-article]').click()`));
    await until(`document.querySelector('#dialog')?.open && !!document.querySelector('#save-article')`);
    const template = await evaluate(`(() => {
      const f=document.querySelector('#save-article');
      return {
        title:f.elements.title.value, body:f.elements.body.value, category:f.elements.category.value,
        visibility:f.elements.visibility.value, notice:document.querySelector('[data-article-template-notice]')?.innerText ?? '',
      };
    })()`);
    assert.equal(template.title, enTemplate.title);
    assert.equal(template.body, enTemplate.body);
    assert.equal(template.category, enTemplate.category);
    assert.equal(template.visibility, 'company');
    assert.equal(template.notice, enTemplate.notice);
    assert.deepEqual(await leftoverFor('#dialog'), []);

    // The English example publishes and appears as a selectable article.
    await rerender(() => evaluate(`document.querySelector('#save-article button[value="publish"]').click()`));
    await until("location.hash.startsWith('#article/') && !!document.querySelector('[data-auto-reply-link]')");
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.documentElement.dataset.theme='dark'");
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    await rerender(() => evaluate("document.querySelector('[data-auto-reply-link]').click()"));
    await until(`location.hash.startsWith('#assist?view=reply&article=') && !!${form}`);
    await until(`!!${form}.querySelector('[data-candidate][data-focus="true"][data-state="available"]')`);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-focus="true"]').innerText`), /Printer out of paper troubleshooting/);
    assert.deepEqual(await leftoverFor('#main'), []);
    await evaluate(`${form}.querySelector('[data-candidate][data-focus="true"] [data-add]').click()`);
    await until(`!!${form}.querySelector('[data-article] [data-keyword]')`);
    assert.deepEqual(await leftoverFor('#main'), []);
    const enKeyword = await evaluate(`${form}.querySelector('[data-article] [data-keyword]').dataset.keyword`);
    await evaluate(`${form}.querySelector('[data-article] [data-keyword]').click()`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] [data-keyword-chip]').dataset.keywordChip`), enKeyword);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] [data-remove-keyword]').getAttribute('aria-label')`), `Remove “${enKeyword}”`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article] [data-add-keyword]').innerText`), 'Add');
    assert.match(await evaluate(`${form}.querySelector('[data-article] [data-keyword-limit]').innerText`), /Up to 8 keywords/);
    assert.deepEqual(await leftoverFor('#main'), []);
  });
});

test('Chrome: no-article trial renders ready, not-ready and unusable suggestions, adds the ready article without saving and keeps the inquiry', {
  timeout: 180_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const { api } = await client(app);
  const readyId = await publish(api, { title: 'UiSuggestReady Alpha', body: '手順を実行します。' });
  const notReadyId = await publish(api, { title: 'UiSuggestNot Beta', body: '手順を実行します。' });
  const unusableId = await publish(api, { title: 'UiSuggestUnusable Gamma', body: 'パスワードを確認してください。\n再起動します。' });
  const competeTopId = await publish(api, { title: 'UiContestTop Zylor', body: 'uicontestshared を実行します。' });
  const competeOtherId = await publish(api, { title: 'UiContestRival Quux', body: 'uicontestshared を実行します。' });
  const jaCopy = replyCopyFor('ja');

  await browser(t, async ({ evaluate, until, go }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await go('#assist?view=reply');
    await until(`!!${form} && !!${host}?.open`);
    assert.equal(await evaluate(`${form}.querySelectorAll('[data-article]').length`), 0);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-hint]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-hint]').innerText`), jaCopy.hint);
    assert.equal(await evaluate(`${form}.querySelector('[data-article-guide]').hidden`), false);
    assert.doesNotMatch(await evaluate(`${form}.querySelector('[data-article-guide]').innerText`), /選べません/);

    await evaluate(fillTrial('UiSuggestNot', '状況を確認したいです。'));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && !!${form}.querySelector('[data-trial-suggestion][data-status="not_ready"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-conclusion]').innerText`), '似た記事はありますが、自動返信には使えません');
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-template]').getAttribute('href')`), '#knowledge?mode=edit&template=auto-reply');
    const notReady = await evaluate(`${form}.querySelector('[data-trial-suggestion][data-status="not_ready"]').innerText`);
    assert.match(notReady, /UiSuggestNot Beta/);
    assert.ok((await evaluate(`${form}.querySelector('[data-trial-suggestion][data-status="not_ready"]').innerText`)).replace('UiSuggestNot Beta', '').trim().length > 0);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-suggestion][data-status="not_ready"] [data-trial-add]')`), null);

    await evaluate(fillTrial('UiSuggestUnusable Gamma', '状況を確認したいです。'));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && !!${form}.querySelector('[data-trial-suggestion][data-status="unusable"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-conclusion]').innerText`), '似た記事はありますが、自動返信には使えません');
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-template]').getAttribute('href')`), '#knowledge?mode=edit&template=auto-reply');
    const unusable = await evaluate(`${form}.querySelector('[data-trial-suggestion][data-status="unusable"]').innerText`);
    assert.match(unusable, /UiSuggestUnusable Gamma/);
    assert.match(unusable, /認証・パスワード/);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-suggestion][data-status="unusable"] [data-trial-add]')`), null);

    await evaluate(fillTrial('UiContestTop Zylor', 'uicontestshared'));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && !!${form}.querySelector('[data-trial-suggestion][data-id="${competeTopId}"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-conclusion]').innerText`), '似た記事はありますが、自動返信には使えません');
    const competingRow = await evaluate(`${form}.querySelector('[data-trial-suggestion][data-id="${competeTopId}"]').innerText`);
    assert.match(competingRow, /UiContestRival Quux/);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-suggestion][data-id="${competeTopId}"] [data-trial-related] a').getAttribute('href')`), `#article/${competeOtherId}?version=1`);
    assert.match(competingRow, /同じ話題の記事が複数あると、どちらを送るべきか判断できないため返信しません。件名をより具体的にするか、別の話題の記事を選んでください。/);
    assert.doesNotMatch(competingRow, /取り下げ|削除/);

    await evaluate(fillTrial('UiSuggestReady Alpha', '状況を確認したいです。'));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && !!${form}.querySelector('[data-trial-suggestion][data-status="ready"] [data-trial-add]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-conclusion]').innerText`), '自動返信に使えそうな記事が見つかりました');
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-template]')`), null);
    const ready = await evaluate(`${form}.querySelector('[data-trial-suggestion][data-status="ready"]').innerText`);
    assert.match(ready, /この記事が使えそうです: UiSuggestReady Alpha/);
    assert.match(ready, /返信に使う抜粋/);
    assert.match(ready, /手順を実行します。/);
    assert.match(ready, /この記事を追加/);
    await evaluate(`${form}.querySelector('[data-trial-suggestion][data-status="ready"] [data-trial-add]').click()`);
    await until(`!!${form}.querySelector('[data-article="${readyId}"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="${readyId}"] input').value`), '');
    assert.equal(await evaluate(`${form}.querySelector('[data-article="${readyId}"] [data-keyword-chip]').dataset.keywordChip`), 'uisuggestready');
    assert.equal(await evaluate(`${form}.querySelector('[data-article="${readyId}"] .reply-excerpt').innerText`), '手順を実行します。');
    assert.equal(await evaluate(`${form}.elements.title.value`), 'UiSuggestReady Alpha');
    assert.equal(await evaluate(`${form}.elements.description.value`), '状況を確認したいです。');
    assert.equal(await evaluate(`document.activeElement === ${form}.querySelector('[data-article="${readyId}"] input')`), true);
    const beforeSave = await api('admin', 'assist/auto-reply');
    assert.equal(beforeSave.provider, 'off');
    assert.deepEqual(beforeSave.articles, []);

    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && ${form}.querySelector('[data-trial-result]').innerText.includes('返信候補になる')`);
    assert.match(await evaluate(`${form}.querySelector('[data-trial-result]').innerText`), /承認済みの記事と一致/);
    assert.ok(notReadyId && unusableId && competeTopId && competeOtherId);
  });
});

test('Chrome: template links open guarded editors, blank creation stays empty and non-admins are unaffected', {
  timeout: 120_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  await browser(t, async ({ evaluate, until, cdp, rerender }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await rerender(() => evaluate("location.hash='#knowledge?mode=edit&template=unknown'"));
    await until("!document.querySelector('#main').hasAttribute('aria-busy') && !!document.querySelector('[data-action=\"new-article\"]')");
    assert.equal(await evaluate("document.querySelector('#dialog').open"), false);
    assert.equal(await evaluate("!!document.querySelector('#save-article')"), false);

    await rerender(() => evaluate("location.hash='#knowledge?mode=edit&new=1'"));
    await until("document.querySelector('#dialog').open && !!document.querySelector('#save-article')");
    const blank = await evaluate(`(() => {
      const f=document.querySelector('#save-article');
      return { title:f.elements.title.value, body:f.elements.body.value, visibility:f.elements.visibility.value,
        notice:!!document.querySelector('[data-article-template-notice]') };
    })()`);
    assert.deepEqual(blank, { title: '', body: '', visibility: 'company', notice: false });
    await evaluate("document.querySelector('#dialog').close()");
    await until("!document.querySelector('#dialog').open");

    await rerender(() => evaluate("location.hash='#knowledge?mode=edit&template=auto-reply'"));
    await until("document.querySelector('#dialog').open && !!document.querySelector('#save-article')");
    assert.equal(await evaluate("document.querySelector('#save-article').elements.title.value"), 'プリンター 用紙切れの対処手順');
    assert.equal(await evaluate("!!document.querySelector('[data-article-template-notice]')"), true);
    await evaluate("document.querySelector('#dialog').close()");
    await until("!document.querySelector('#dialog').open");

    assert.equal(await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`), 200);
    await cdp.send('Page.navigate', { url: app.url.origin + '/?agent=1#knowledge?mode=edit&template=auto-reply' });
    await until("location.search==='?agent=1' && !!document.querySelector('[data-knowledge-list]') && !document.querySelector('#main').hasAttribute('aria-busy')");
    assert.equal(await evaluate("!!document.querySelector('#dialog')?.open"), false);
    assert.equal(await evaluate("!!document.querySelector('#save-article')"), false);
    assert.equal(await evaluate("!!document.querySelector('[data-action=\"new-article\"]')"), false);
  });
});

test('Chrome: a ready suggestion outside the 30-candidate list still shows its excerpt and adds with it', {
  timeout: 180_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const { api } = await client(app);
  const targetId = await publish(api, { title: 'OverflowTarget Alpha', body: 'OverflowTarget Alpha の手順を実行します。' });
  for (let i = 1; i <= 30; i++) {
    await publish(api, { title: 'OverflowFiller ' + String(i).padStart(2, '0'), body: '別の手順を実行します。' });
  }
  await app.db.prepare("UPDATE article_versions SET created_at='2000-01-01T00:00:00.000Z' WHERE article_id=?")
    .bind(targetId).run();
  const settings = await api('admin', 'assist/auto-reply');
  assert.equal(settings.candidates.some(item => item.id === targetId), false);
  const excerpt = 'OverflowTarget Alpha の手順を実行します。';
  await browser(t, async ({ evaluate, until, go }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await go('#assist?view=reply');
    await until(`!!${form} && !!${host}?.open`);
    assert.equal(await evaluate(`${form}.querySelectorAll('[data-article]').length`), 0);
    await evaluate(fillTrial('OverflowTarget Alpha', '状況を確認したいです。'));
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && !!${form}.querySelector('[data-trial-suggestion][data-status="ready"][data-id="${targetId}"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result] [data-trial-conclusion]').innerText`), '自動返信に使えそうな記事が見つかりました');
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-suggestion][data-id="${targetId}"] [data-trial-excerpt]').innerText`), excerpt);
    await evaluate(`${form}.querySelector('[data-trial-suggestion][data-id="${targetId}"] [data-trial-add]').click()`);
    await until(`!!${form}.querySelector('[data-article="${targetId}"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="${targetId}"] .reply-excerpt').innerText`), excerpt);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="${targetId}"] input').value`), '');
    assert.equal(await evaluate(`${form}.querySelector('[data-article="${targetId}"] [data-keyword-chip]').dataset.keywordChip`), 'overflowtarget');
    await evaluate(`(() => {
      window.confirm=() => true;
      const p=${form}.elements.provider;
      p.value='local'; p.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await evaluate(`${form}.requestSubmit()`);
    await until(`!${host}.hasAttribute('data-dirty')`);
    const saved = await app.db.prepare('SELECT provider,articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1').first();
    assert.equal(saved.provider, 'local');
    assert.deepEqual(JSON.parse(saved.articles), [{ id: targetId, version: 1, keywords: ['overflowtarget'] }]);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="${targetId}"] .reply-excerpt').innerText`), excerpt);
  });
});

test('Chrome: publishing returns to the article only for template or blank creation and resets after closing', {
  timeout: 180_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  await browser(t, async ({ evaluate, until, go, rerender }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    const publishDialog = async (title, body) => evaluate(`(() => {
      const f=document.querySelector('#dialog #save-article');
      f.elements.title.value=${JSON.stringify(title)};
      f.elements.category.value='IT/テスト';
      f.elements.body.value=${JSON.stringify(body)};
      f.querySelector('button[value="publish"]').click();
    })()`);

    // Normal creation from the management screen keeps the old #edit destination.
    await go('#knowledge?mode=edit');
    await until("!!document.querySelector('[data-action=\"new-article\"]') && !document.querySelector('#dialog').open");
    await evaluate("document.querySelector('[data-action=\"new-article\"]').click()");
    await until("document.querySelector('#dialog').open && !!document.querySelector('#dialog #save-article')");
    assert.equal(await evaluate("document.querySelector('#dialog #save-article').dataset.publishReturn ?? null"), null);
    await rerender(() => publishDialog('NormalPublish 手順', '通常の手順です。'));
    await until("location.hash.startsWith('#edit/') && document.querySelector('#main h1')?.textContent === '記事を編集'");
    assert.equal(await evaluate("location.hash.startsWith('#article/')"), false);

    // Closing a template dialog does not leak the article destination to the next normal create.
    await rerender(() => evaluate("location.hash='#knowledge?mode=edit&template=auto-reply'"));
    await until("location.hash==='#knowledge?mode=edit' && document.querySelector('#dialog').open && !!document.querySelector('#dialog [data-article-template-notice]')");
    assert.equal(await evaluate("document.querySelector('#dialog #save-article').dataset.publishReturn"), 'article');
    await evaluate("document.querySelector('#dialog').close()");
    await until("!document.querySelector('#dialog').open");
    await evaluate("document.querySelector('[data-action=\"new-article\"]').click()");
    await until("document.querySelector('#dialog').open && !!document.querySelector('#dialog #save-article')");
    assert.equal(await evaluate("document.querySelector('#dialog #save-article').dataset.publishReturn ?? null"), null);
    await rerender(() => publishDialog('AfterCloseNormal 手順', '閉じた後の通常手順です。'));
    await until("location.hash.startsWith('#edit/') && document.querySelector('#main h1')?.textContent === '記事を編集'");

    // Blank creation launched from the reply empty state publishes to the article view.
    await rerender(() => evaluate("location.hash='#knowledge?mode=edit&new=1'"));
    await until("location.hash==='#knowledge?mode=edit' && document.querySelector('#dialog').open && !!document.querySelector('#dialog #save-article')");
    assert.equal(await evaluate("document.querySelector('#dialog #save-article').dataset.publishReturn"), 'article');
    await rerender(() => publishDialog('BlankPublish 手順', '空の記事から作成した手順です。'));
    await until("location.hash.startsWith('#article/') && !!document.querySelector('[data-auto-reply-link]')");
  });
});

test('Chrome: a saved non-off provider with no articles keeps the method and save area available so replies can be stopped', {
  timeout: 180_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  await app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at)
    VALUES (2,'local','[]',?)`).bind(new Date().toISOString()).run();
  await browser(t, async ({ evaluate, until, go }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await go('#assist?view=reply');
    await until(`!!${form} && !!${host}?.open`);
    assert.equal(await evaluate(`${form}.querySelectorAll('[data-article]').length`), 0);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-body="method"]').hidden`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-step-compact="method"]').hidden`), true);
    assert.equal(await evaluate(`${form}.elements.provider.value`), 'local');
    assert.equal(await evaluate(`${form}.elements.provider.offsetParent !== null`), true);
    await evaluate(`(() => { const p=${form}.elements.provider; p.value='off'; p.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await evaluate(`${form}.requestSubmit()`);
    await until(`!${host}.hasAttribute('data-dirty')`);
    await until(`${form}.querySelector('[data-step-body="method"]').hidden === true && ${form}.querySelector('[data-step-compact="method"]').hidden === false`);
    const saved = await app.db.prepare('SELECT provider,articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1').first();
    assert.equal(saved.provider, 'off');
    assert.equal(saved.articles, '[]');
  });
});

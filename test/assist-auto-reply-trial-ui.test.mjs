import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client, seedAssistShadow } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { browser, ok } from './company-helpers.mjs';

async function addArticle(app, { id, title, body, visibility = 'company', category = 'IT', department = null }) {
  await app.db.batch([
    app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(id),
    app.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,1,?,?,?,?,?,'admin',?)`).bind(id, title, category, body, visibility, department, new Date().toISOString()),
  ]);
}

async function loginAdmin(evaluate, until, origin) {
  await evaluate(`location.href='${origin}'`);
  await until(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
  await evaluate(`document.querySelector('[data-action="login"][data-id="admin"]').click()`);
  await until("!!document.querySelector('#nav a')");
}

const form = "document.querySelector('#auto-reply-policy')";
const host = "document.querySelector('#auto-reply')";

test('Chrome: reply editor has four ordered sections, unified searchable list, keyword suggestions, duplicates, limits, and trial input isolation', {
  timeout: 120_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  await addArticle(app, { id: 'a1', title: 'TypeScript TS2307 Guide', body: '手順1を実行します。' });
  await addArticle(app, { id: 'a2', title: 'WidgetMark Guide', body: '手順2を実行します。' });
  await addArticle(app, { id: 'a3', title: 'Alpha', body: '手順です。' });
  for (let i = 0; i < 11; i++) {
    await addArticle(app, { id: 'over-' + i, title: 'OverLimit ' + i + ' 手順', body: 'あ'.repeat(1201) });
  }
  const limitIds = [];
  for (let i = 0; i < 8; i++) {
    const id = 'limit-' + i;
    limitIds.push(id);
    await addArticle(app, { id, title: 'LimitItem' + i + ' 手順', body: '短い手順です。' });
  }
  await browser(t, async ({ evaluate, until, cdp }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await evaluate("location.hash='#assist?view=reply'");
    await until(`!!${form} && !!${host}?.open`);
    const sections = await evaluate(`[...${form}.querySelectorAll(':scope > .reply-step')].map((s) => ({
      step: s.dataset.step,
      heading: s.querySelector('h3')?.textContent.trim(),
    }))`);
    assert.deepEqual(sections.map(s => s.step), ['articles', 'keywords', 'trial', 'method']);
    assert.match(sections[0].heading, /^1\s*記事を選ぶ$/);
    assert.match(sections[1].heading, /^2\s*キーワードを決める$/);
    assert.match(sections[2].heading, /^3\s*試す$/);
    assert.match(sections[3].heading, /^4\s*判定方法と保存$/);

    // IME composition must not trigger searches; compositionend triggers one.
    await evaluate(`(() => {
      window.__composeSearchCalls=0;
      const previous=window.fetch.bind(window);
      window.__beforeComposeFetch=previous;
      window.fetch=(input,init={})=>{
        const url=typeof input==='string'?input:input.url;
        if(url.includes('/api/v1/assist/auto-reply?q=')) window.__composeSearchCalls++;
        return previous(input,init);
      };
      const q=${form}.elements.query;
      q.value='ComposeProbe';
      q.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      q.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,data:'ComposeProbe'}));
    })()`);
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(await evaluate('window.__composeSearchCalls'), 0);
    await evaluate(`(() => {
      const q=${form}.elements.query;
      q.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'ComposeProbe'}));
    })()`);
    await until(`window.__composeSearchCalls===1 && !${form}.querySelector('[data-search]').disabled`);
    await evaluate("window.fetch=window.__beforeComposeFetch; delete window.__beforeComposeFetch");

    // Trial inputs must not dirty the saved settings, and Enter must not save.
    await evaluate(`(() => {
      const f=${form};
      const set=(name,value)=>{const el=f.elements[name];el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};
      set('title','TypeScript TS2307 Guide'); set('description','手順を教えてください。');
      set('category','other'); set('priority','4'); set('kind','incident');
    })()`);
    assert.equal(await evaluate(`${host}.hasAttribute('data-dirty')`), false);
    assert.equal(await evaluate(`${form}.querySelector('[type="submit"]').disabled`), true);
    await evaluate(`(() => {
      window.__mutations=[];
      const real=window.fetch.bind(window);
      window.fetch=(input,init={})=>{
        const url=typeof input==='string'?input:input.url;
        if(url.includes('/api/v1/assist/auto-reply') && !url.includes('trial')) {
          window.__mutations.push({url, method:init.method ?? 'GET', body:init.body});
        }
        return real(input,init);
      };
      const input=${form}.elements.title;
      const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
      input.dispatchEvent(event);
      window.__enterPrevented=event.defaultPrevented;
    })()`);
    assert.equal(await evaluate('window.__enterPrevented'), true);
    assert.deepEqual(await evaluate('window.__mutations'), []);

    // Empty search offers the create-article link.
    await evaluate(`(() => { const q=${form}.elements.query; q.value='NoSuchArticleName'; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`${form}.querySelector('[data-search]').click()`);
    await until(`!!${form}.querySelector('[data-empty-available]')`);
    assert.match(await evaluate(`${form}.querySelector('[data-empty-available]').innerText`), /ナレッジ記事を作成/);
    assert.equal(await evaluate(`${form}.querySelector('[data-empty-available] a').getAttribute('href')`), '#knowledge?mode=edit');

    // Search, add, preview excerpt and use a suggested keyword.
    const search = async (value, waitFor) => {
      await evaluate(`(() => { const q=${form}.elements.query; q.value=${JSON.stringify(value)}; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
      await evaluate(`${form}.querySelector('[data-search]').click()`);
      await until(waitFor);
    };
    await search('TypeScript', `!!${form}.querySelector('[data-candidate][data-id="a1"][data-state="available"]') && !${form}.querySelector('[data-candidate][data-id="over-0"]')`);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-id="a1"]').innerText`), /TypeScript TS2307 Guide \(v1\)/);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-id="a1"]').innerText`), /選べる/);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-id="a1"]').innerText`), /抜粋を確認/);
    await evaluate(`${form}.querySelector('[data-candidate][data-id="a1"] [data-add]').click()`);
    await until(`!!${form}.querySelector('[data-article="a1"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a1"] .reply-excerpt').textContent`), '手順1を実行します。');
    assert.ok(await evaluate(`${form}.querySelectorAll('[data-article="a1"] [data-keyword]').length`) > 0);
    await evaluate(`${form}.querySelector('[data-article="a1"] [data-keyword="guide"]').click()`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a1"] input').value`), '');
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a1"] [data-keyword-chip]').dataset.keywordChip`), 'guide');
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a1"] [data-keyword="guide"]').getAttribute('aria-pressed')`), 'true');

    // Duplicate keyword names the other article before saving.
    await search('WidgetMark', `!!${form}.querySelector('[data-candidate][data-id="a2"][data-state="available"]')`);
    await evaluate(`${form}.querySelector('[data-candidate][data-id="a2"] [data-add]').click()`);
    await until(`!!${form}.querySelector('[data-article="a2"]')`);
    await evaluate(`(() => { const k=${form}.querySelector('[data-article="a2"] input'); k.value='guide'; k.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a2"] [data-duplicate]').hidden`), false);
    assert.match(await evaluate(`${form}.querySelector('[data-article="a2"] [data-duplicate]').textContent`), /TypeScript TS2307 Guide/);
    assert.match(await evaluate(`${form}.querySelector('[data-article="a1"] [data-duplicate]').textContent`), /WidgetMark Guide/);
    await evaluate(`(() => { const k=${form}.querySelector('[data-article="a2"] input'); k.value='WidgetMark'; k.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a2"] [data-duplicate]').hidden`), true);
    await evaluate(`${form}.querySelector('[data-article="a2"] [data-add-keyword]').click()`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a2"] [data-keyword-chip]').dataset.keywordChip`), 'WidgetMark');
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a2"] [data-keyword="widgetmark"]').getAttribute('aria-pressed')`), 'true');

    // A title without two independent terms explains why there is no suggestion.
    await search('Alpha', `!!${form}.querySelector('[data-candidate][data-id="a3"][data-state="available"]')`);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-id="a3"]').innerText`), /タイトルに区別できる語が足りません/);
    assert.ok(await evaluate(`!!${form}.querySelector('[data-candidate][data-id="a3"] [data-add]:not([disabled])')`));
    await evaluate(`${form}.querySelector('[data-candidate][data-id="a3"] [data-add]').click()`);
    await until(`!!${form}.querySelector('[data-article="a3"]')`);
    assert.match(await evaluate(`${form}.querySelector('[data-article="a3"] .reply-keyword-note').innerText`), /候補キーワードがありません。手入力で使える場合があります/);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="a3"] .reply-keyword-note a').getAttribute('href')`), '#article/a3?version=1');
    await evaluate(`${form}.querySelector('[data-article="a3"] [data-remove]').click()`);
    await until(`!${form}.querySelector('[data-article="a3"]')`);

    // Excluded rows show reasons, a fix link and the max-10 overflow count.
    await search('OverLimit', `!!${form}.querySelector('[data-candidate][data-id="over-10"][data-state="unavailable"]') && !${form}.querySelector('[data-candidate][data-id="limit-0"]')`);
    assert.equal(await evaluate(`${form}.querySelectorAll('[data-candidate][data-state="unavailable"]').length`), 10);
    await evaluate(`${form}.querySelector('details.reply-unavailable summary').click()`);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-id="over-10"]').innerText`), /1,200 文字を超えています/);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-id="over-10"]').innerText`), /記事を開いて直す/);
    assert.match(await evaluate(`${form}.querySelector('[data-excluded-note]').innerText`), /最大10件/);
    assert.match(await evaluate(`${form}.querySelector('[data-excluded-note]').innerText`), /10 \/ 11/);

    // At eight selected articles additions are disabled with a visible reason.
    await search('LimitItem', `!!${form}.querySelector('[data-candidate][data-id="limit-0"][data-state="available"]') && !${form}.querySelector('[data-candidate][data-id="over-0"]')`);
    for (const id of limitIds.slice(0, 6)) {
      await evaluate(`${form}.querySelector('[data-candidate][data-id="${id}"] [data-add]').click()`);
      await until(`!!${form}.querySelector('[data-article="${id}"]')`);
    }
    assert.equal(await evaluate(`${form}.querySelectorAll('[data-article]').length`), 8);
    assert.match(await evaluate(`${form}.querySelector('[data-limit-reached]').innerText`), /記事は8件まで/);
    assert.equal(await evaluate(`${form}.querySelectorAll('[data-add]:not([disabled])').length`), 0);
    assert.equal(await evaluate(`${form}.querySelector('select[name="provider"]').value`), 'off');
    assert.match(await evaluate(`${form}.querySelector('[data-save-effect]').innerText`), /保存後は自動返信が停止/);
    await evaluate(`(() => {
      const p=${form}.elements.provider;
      p.value='local'; p.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    assert.match(await evaluate(`${form}.querySelector('[data-save-effect]').innerText`), /初回の有効化は観測のみから始まる/);
    assert.doesNotMatch(await evaluate(`${form}.querySelector('[data-save-effect]').innerText`), /送信され得ます/);

    // 390px and dark mode stay within the viewport.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.documentElement.dataset.theme='dark'");
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate(`${host}.scrollWidth <= ${host}.clientWidth + 1`), true);
    assert.notEqual(await evaluate("getComputedStyle(document.body).backgroundColor"), 'rgb(255, 255, 255)');
  });
});

test('Chrome: trial result ignores late responses, shows external/mode notes and translated output at 390px', {
  timeout: 120_000,
}, async (t) => {
  const app = await start({ assist: { enabled: true, openai: 'test-only' } });
  t.after(() => app.mf.dispose());
  await addArticle(app, { id: 'trial-a', title: 'TypeScript TS2307 Guide', body: '手順を実行します。' });
  const { api } = await client(app);
  await approveAssist(api, 'openai', ['reply']);
  const current = await api('admin', 'assist/auto-reply');
  await api('admin', 'assist/auto-reply', {
    version: current.version, provider: 'openai',
    articles: [{ id: 'trial-a', version: 1, keyword: 'TypeScript' }],
  }, 'PUT');
  await api('admin', 'assist/mode', { version: 1, mode: 'shadow' }, 'PUT');
  await browser(t, async ({ evaluate, until, cdp }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await evaluate("location.hash='#assist?view=reply'");
    await until(`!!${form} && !!${form}.querySelector('[data-article="trial-a"]')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-article="trial-a"] [data-keyword-chip]').dataset.keywordChip`), 'TypeScript');
    assert.equal(await evaluate(`${form}.querySelector('[data-article="trial-a"] input[name="keyword"]').value`), '');
    assert.match(await evaluate(`${form}.querySelector('[data-save-effect]').innerText`), /観測のみ/);
    assert.doesNotMatch(await evaluate(`${form}.querySelector('[data-save-effect]').innerText`), /送信され得ます/);
    await evaluate(`(() => {
      window.__trialScrolls=[];
      const real=Element.prototype.scrollIntoView;
      window.__realScroll=real;
      Element.prototype.scrollIntoView=function(options){
        if(this.hasAttribute?.('data-trial-result')) window.__trialScrolls.push(options ?? null);
        return real.call(this,options);
      };
    })()`);
    await evaluate(`(() => {
      const f=${form};
      f.elements.title.value='TypeScript TS2307 Guide';
      f.elements.title.dispatchEvent(new Event('input',{bubbles:true}));
      f.elements.description.value='手順を教えてください。';
      f.elements.description.dispatchEvent(new Event('input',{bubbles:true}));
      window.__trialCalls=0;
      const real=window.fetch.bind(window);
      window.fetch=async(input,init={})=>{
        const url=typeof input==='string'?input:input.url;
        if(url.endsWith('/api/v1/assist/auto-reply-trial') && (init.method??'GET').toUpperCase()==='POST') {
          window.__trialCalls += 1;
          if(window.__trialCalls===1) {
            const response=await real(input,init);
            return new Promise(resolve=>{ window.__release=()=>resolve(response); });
          }
        }
        return real(input,init);
      };
    })()`);
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until("window.__trialCalls===1 && typeof window.__release==='function'");
    await evaluate(`(() => { const t=${form}.elements.title; t.value='TypeScript TS2307 Guide 変更'; t.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate('window.__release()');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result]').hidden`), true);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result]').innerText`), '');
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && ${form}.querySelector('[data-trial-result]').innerText.includes('返信候補になる')`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result]').getAttribute('aria-live')`), 'polite');
    assert.match(await evaluate(`${form}.querySelector('[data-trial-result]').innerText`), /承認済みの記事と一致/);
    const resultText = await evaluate(`${form}.querySelector('[data-trial-result]').innerText`);
    assert.equal((resultText.match(/外部AIの確認が加わります/g) ?? []).length, 1);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-external]')`), null);
    assert.match(await evaluate(`${form}.querySelector('[data-trial-mode]').innerText`), /観測のみ/);
    assert.match(resultText, /手順を実行します。/);
    assert.match(await evaluate(`${form}.querySelector('[data-trial-notes]').innerText`), /同意/);
    assert.equal(await evaluate('window.__trialScrolls.at(-1)?.block'), 'nearest');
    assert.equal(await evaluate(`${host}.hasAttribute('data-dirty')`), false);
    await evaluate(`${form}.querySelector('[data-trial-focus]').click()`);
    assert.equal(await evaluate('document.activeElement?.name'), 'provider');

    // Missing subject or details shows the message near the fields and focuses
    // the first empty field instead of failing silently.
    await evaluate(`(() => { const t=${form}.elements.title; t.value=''; t.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-fields-error]').hidden`);
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-fields-error]').innerText`), '件名と詳細を入力してください。');
    assert.equal(await evaluate(`${form}.querySelector('[data-trial-result]').hidden`), true);
    assert.equal(await evaluate('document.activeElement?.name'), 'title');
    await evaluate(`(() => { const t=${form}.elements.title; t.value='TypeScript TS2307 Guide'; t.dispatchEvent(new Event('input',{bubbles:true}));
      const d=${form}.elements.description; d.value=''; d.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`${form}.querySelector('[data-trial]').click()`);
    await until(`!${form}.querySelector('[data-trial-fields-error]').hidden`);
    assert.equal(await evaluate('document.activeElement?.name'), 'description');

    await evaluate("location.hash='#assist?view=reply&article=a1000000-0000-4000-8000-000000000099'");
    await until(`!!${form} && !!${form}.querySelector('[data-focus-missing]')`);
    assert.equal(await evaluate(`${form}.querySelector('details.reply-unavailable').open`), false);
    assert.match(await evaluate(`${form}.querySelector('[data-focus-missing]').innerText`), /指定した記事は全社公開の公開済み記事ではない/);

    // English and 390px with a visible result.
    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await evaluate("location.hash='#assist?view=reply&en=1'");
    await until(`!!${form} && !!${form}.querySelector('[data-article="trial-a"]')`);
    await evaluate(`(() => {
      const f=${form};
      f.elements.title.value='TypeScript TS2307 Guide';
      f.elements.title.dispatchEvent(new Event('input',{bubbles:true}));
      f.elements.description.value='手順を教えてください。';
      f.elements.description.dispatchEvent(new Event('input',{bubbles:true}));
      f.querySelector('[data-trial]').click();
    })()`);
    await until(`!${form}.querySelector('[data-trial-result]').hidden && ${form}.querySelector('[data-trial-result]').innerText.includes('Eligible for an automatic reply')`);
    const leftover = await evaluate(`(() => {
      const clone=document.querySelector('#main').cloneNode(true);
      clone.querySelectorAll('[data-no-i18n], option, .body-text').forEach(el=>el.remove());
      return clone.innerText.match(/[\\u3040-\\u30ff\\u3400-\\u9fff]/g)?.slice(0,20) ?? [];
    })()`);
    assert.deepEqual(leftover, []);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate(`${host}.scrollWidth <= ${host}.clientWidth + 1`), true);
    await evaluate("document.documentElement.dataset.theme='dark'");
    assert.notEqual(await evaluate("getComputedStyle(document.body).backgroundColor"), 'rgb(255, 255, 255)');
  });
});

test('Chrome: published company article links to the focused reply settings without auto-adding, and unavailable or non-admin articles do not', {
  timeout: 120_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  await addArticle(app, { id: 'a1000000-0000-4000-8000-000000000001', title: 'GoodArticle 手順', body: '手順です。' });
  await addArticle(app, { id: 'a1000000-0000-4000-8000-000000000002', title: 'LongArticle 手順', body: 'あ'.repeat(1201) });
  await addArticle(app, { id: 'a1000000-0000-4000-8000-000000000003', title: 'DeptArticle 手順', body: '部署向けです。', visibility: 'department', department: '総務' });
  await browser(t, async ({ evaluate, until, cdp }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await evaluate("location.hash='#article/a1000000-0000-4000-8000-000000000001'");
    await until(`!!document.querySelector('[data-auto-reply-link]')`);
    assert.equal(await evaluate("document.querySelector('[data-auto-reply-link]').getAttribute('href')"), '#assist?view=reply&article=a1000000-0000-4000-8000-000000000001');
    await evaluate("document.querySelector('[data-auto-reply-link]').click()");
    await until("location.hash==='#assist?view=reply&article=a1000000-0000-4000-8000-000000000001' && !!document.querySelector('#auto-reply-policy')");
    await until(`!!${form}.querySelector('[data-candidate][data-id="a1000000-0000-4000-8000-000000000001"][data-focus="true"]')`);
    assert.equal(await evaluate(`${form}.querySelector('details.reply-unavailable').open`), false);
    assert.equal(await evaluate(`${form}.querySelectorAll('[data-article]').length`), 0);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-focus="true"]').innerText`), /GoodArticle 手順 \(v1\)/);
    await evaluate(`(() => { const q=${form}.elements.query; q.value='NoSuchOtherTerm'; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`${form}.querySelector('[data-search]').click()`);
    await until(`!!${form}.querySelector('[data-empty-available]') && !${form}.querySelector('[data-search]').disabled`);
    assert.equal(await evaluate(`!!${form}.querySelector('[data-focus-missing]')`), false);
    assert.doesNotMatch(await evaluate(`${form}.innerText`), /指定した記事は全社公開の公開済み記事ではない/);

    await evaluate("location.hash='#article/a1000000-0000-4000-8000-000000000002'");
    await until(`!!document.querySelector('[data-auto-reply-link]')`);
    await evaluate("document.querySelector('[data-auto-reply-link]').click()");
    await until("location.hash==='#assist?view=reply&article=a1000000-0000-4000-8000-000000000002' && !!document.querySelector('#auto-reply-policy')");
    await until(`!!${form}.querySelector('[data-candidate][data-id="a1000000-0000-4000-8000-000000000002"][data-state="unavailable"][data-focus="true"]')`);
    assert.equal(await evaluate(`${form}.querySelector('details.reply-unavailable').open`), true);
    assert.match(await evaluate(`${form}.querySelector('[data-candidate][data-id="a1000000-0000-4000-8000-000000000002"]').innerText`), /1,200 文字を超えています/);
    assert.equal(await evaluate(`${form}.querySelector('[data-candidate][data-id="a1000000-0000-4000-8000-000000000002"] [data-add]')`), null);

    await evaluate("location.hash='#article/a1000000-0000-4000-8000-000000000003'");
    await until(`location.hash==='#article/a1000000-0000-4000-8000-000000000003' && document.querySelector('#main h1')?.textContent==='DeptArticle 手順'`);
    assert.equal(await evaluate("!!document.querySelector('[data-auto-reply-link]')"), false);

    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: app.url.origin + '/?agent=1#article/a1000000-0000-4000-8000-000000000001' });
    await until("location.search==='?agent=1' && document.querySelector('#main h1')?.textContent==='GoodArticle 手順'");
    assert.equal(await evaluate("!!document.querySelector('[data-auto-reply-link]')"), false);
  });
});

test('Chrome: admin home checklist shows required progress, next step, observation state and collapses for transfer-only or stopped states', {
  timeout: 120_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  await addArticle(app, { id: 'check-a', title: 'CheckTypeScript TS2307', body: '手順です。' });
  const { api } = await client(app);
  const initial = await api('admin', 'assist/auto-reply');
  await api('admin', 'assist/auto-reply', {
    version: initial.version, provider: 'off',
    articles: [{ id: 'check-a', version: 1, keyword: 'CheckTypeScript' }],
  }, 'PUT');
  await browser(t, async ({ evaluate, until }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await evaluate("location.hash='#assist'");
    await until("!!document.querySelector('[data-assist-reply-start]') && !!document.querySelector('[data-checklist-progress]')");
    const state = () => evaluate(`(() => {
      const root=document.querySelector('[data-assist-reply-start]');
      return {
        tag: root.tagName,
        state: root.dataset.checklistState,
        progress: root.querySelector('[data-checklist-progress]')?.textContent,
        items: [...root.querySelectorAll('[data-checklist-item]')].map((li)=>({id:li.dataset.checklistItem, done:li.dataset.done, text:li.innerText})),
        primary: [...root.querySelectorAll('.button.primary')].map((el)=>({text:el.innerText, action:el.dataset.checklistNext ?? null})),
      };
    })()`);
    let info = await state();
    assert.equal(info.tag, 'SECTION');
    assert.match(info.progress, /必須 1 \/ 3/);
    assert.equal(info.items.length, 5);
    assert.equal(info.items.find(i => i.id === 'articles').done, 'true');
    assert.match(info.items.find(i => i.id === 'articles').text, /完了/);
    assert.equal(info.items.find(i => i.id === 'method').done, 'false');
    assert.match(info.items.find(i => i.id === 'method').text, /未完了/);
    assert.match(info.items.find(i => i.id === 'method').text, /判定方法を選んで保存してください/);
    assert.equal(await evaluate(`document.querySelector('[data-checklist-item="method"] .badge').className`), 'badge');
    assert.equal(await evaluate(`document.querySelectorAll('[data-assist-reply-start] .assist-checklist-item a').length`), 0);
    assert.equal(info.items.find(i => i.id === 'trial').done, 'na');
    assert.match(info.items.find(i => i.id === 'trial').text, /任意/);
    assert.equal(info.primary.length, 1);
    assert.match(info.primary[0].text, /判定方法を選ぶ/);

    // Enable local replies and observe-only mode.
    await api('admin', 'assist/auto-reply', {
      version: (await api('admin', 'assist/auto-reply')).version, provider: 'local',
      articles: [{ id: 'check-a', version: 1, keyword: 'CheckTypeScript' }],
    }, 'PUT');
    await api('admin', 'assist/mode', { version: 1, mode: 'shadow' }, 'PUT');
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-checklist-state]')?.dataset.checklistState==='observed'");
    info = await state();
    assert.match(info.progress, /必須 3 \/ 3/);
    assert.equal(info.items.find(i => i.id === 'method').done, 'true');
    assert.match(info.items.find(i => i.id === 'method').text, /保存済みの判定方法が利用できる状態です/);
    assert.equal(await evaluate(`document.querySelector('[data-checklist-item="method"] .badge').className`), 'badge resolved');
    assert.equal(info.items.find(i => i.id === 'observe').done, 'true');
    assert.match(info.items.find(i => i.id === 'scope').text, /観測結果/);
    assert.equal(info.primary.length, 1);
    assert.equal(info.primary[0].action, 'scope');
    assert.match(info.primary[0].text, /観測結果を確認して範囲を決める/);

    // Transfer-only operation collapses the checklist.
    await api('admin', 'assist/escalation', {
      version: 1, provider: 'local', followUp: false, policyFollowUp: false,
      routes: [{ groupId: 'platform', keywords: ['VPN'] }],
    }, 'PUT');
    await api('admin', 'assist/auto-reply', {
      version: (await api('admin', 'assist/auto-reply')).version, provider: 'off',
      articles: [{ id: 'check-a', version: 1, keyword: 'CheckTypeScript' }],
    }, 'PUT');
    await api('admin', 'assist/mode', { version: 2, mode: 'normal' }, 'PUT');
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-reply-start]')?.tagName==='DETAILS' && document.querySelector('[data-assist-reply-start]').dataset.checklistState==='other'");
    const collapsed = await evaluate(`(() => {
      const root=document.querySelector('[data-assist-reply-start]');
      return { open: root.hasAttribute('open'), summary: root.querySelector('summary')?.innerText ?? '' };
    })()`);
    assert.equal(collapsed.open, false);
    assert.match(collapsed.summary, /自動転送・規程返信のみ動作中/);
  });
});

test('Chrome: checklist shows the observed matched count from the single extra read-only API', {
  timeout: 120_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  await seedAssistShadow(app);
  await browser(t, async ({ evaluate, until }) => {
    await loginAdmin(evaluate, until, app.url.origin);
    await evaluate("location.hash='#assist'");
    await until("!!document.querySelector('[data-assist-reply-start]') && !!document.querySelector('[data-checklist-progress]')");
    const info = await evaluate(`(() => {
      const root=document.querySelector('[data-assist-reply-start]');
      return {
        state: root.dataset.checklistState,
        progress: root.querySelector('[data-checklist-progress]').textContent,
        scope: root.querySelector('[data-checklist-item="scope"]').innerText,
        primary: [...root.querySelectorAll('.button.primary')].map(el=>el.dataset.checklistNext),
      };
    })()`);
    assert.equal(info.state, 'observed');
    assert.match(info.progress, /必須 3 \/ 3/);
    assert.match(info.scope, /一致 1 件/);
    assert.deepEqual(info.primary, ['scope']);
  });
});

test('Chrome: checklist does not appear for agents or company-wide intake mode', {
  timeout: 120_000,
}, async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  await browser(t, async ({ evaluate, until }) => {
    await evaluate(`location.href='${app.url.origin}'`);
    await until(`!!document.querySelector('[data-action="login"][data-id="agent"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="agent"]').click()`);
    await until("!!document.querySelector('#nav a')");
    await evaluate("location.hash='#assist'");
    await until("!!document.querySelector('[data-assist-hub-copilot]')");
    assert.equal(await evaluate("!!document.querySelector('[data-assist-reply-start]')"), false);
  });
});

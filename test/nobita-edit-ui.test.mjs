import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeMarkdown } from '../public/nobita-draft.js';
import { browser, ok, site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

// The four saved sample articles in local/seed.sql, as classified by the
// previously bundled 0.1.1 Nobita bundle before the upgrade.
const SEED_ARTICLES = [
  {
    id: 'b0000000-0000-4000-8000-000000000001',
    body: '## 最初に確認すること\n- インターネットに接続できるか確認します。\n- VPN クライアントを再起動します。\n- 多要素認証の通知を承認します。\n\nエラーが続く場合は、発生時刻とエラー表示を添えて起票してください。',
    safe: false,
    byteStable: false,
    requiresConfirmation: false,
  },
  {
    id: 'b0000000-0000-4000-8000-000000000002',
    body: '## パスワードのリセット\nログイン画面で「パスワードを忘れた場合」を選び、画面の案内に従います。\n\n多要素認証を利用できない場合はヘルプデスクにご連絡ください。',
    safe: true,
    byteStable: true,
    requiresConfirmation: false,
  },
  {
    id: 'b0000000-0000-4000-8000-000000000003',
    body: '## 総務向けチェックリスト\n- 入社日と部署を確認します。\n- 必要な権限を申請します。',
    safe: true,
    byteStable: true,
    requiresConfirmation: false,
  },
  {
    id: 'b0000000-0000-4000-8000-000000000004',
    body: '## 初動対応\n影響範囲と緊急度を確認し、該当する担当グループを割り当てます。',
    safe: true,
    byteStable: true,
    requiresConfirmation: false,
  },
];

// The second article opened as Markdown only before paragraphs kept their blank line.
test('saved seed articles open in the editor as decided', () => {
  for (const article of SEED_ARTICLES) {
    const result = analyzeMarkdown(article.body);
    assert.equal(result.safe, article.safe, article.id);
    assert.equal(result.byteStable, article.byteStable, article.id);
    assert.equal(result.requiresConfirmation, article.requiresConfirmation, article.id);
  }
});

const EDITOR = `document.querySelector('[data-nobita-editor]')?.shadowRoot?.querySelector('.nb-body[role=textbox]')`;
const BLOCKS = `(() => {
  const body = ${EDITOR};
  if (!body) return [];
  return [...body.querySelectorAll(':scope > .nb-block')].map((block) => {
    const text = block.querySelector(':scope > .nb-row > .nb-content > .nb-text');
    return {
      type: block.dataset.type ?? null,
      level: block.dataset.level ?? null,
      text: text?.textContent ?? '',
      bold: [...(text?.querySelectorAll('.nb-m-bold') ?? [])].map((node) => node.textContent),
    };
  });
})()`;

function blockMatches(index, expected) {
  return `(() => {
    const block = (${BLOCKS})[${index}];
    if (!block) return false;
    return ${Object.entries(expected).map(([key, value]) => {
      if (key === 'bold') return `JSON.stringify(block.bold) === ${JSON.stringify(JSON.stringify(value))}`;
      return `block.${key} === ${JSON.stringify(value)}`;
    }).join(' && ')};
  })()`;
}

function blocksEqual(expected) {
  return `JSON.stringify(${BLOCKS}) === ${JSON.stringify(JSON.stringify(expected))}`;
}

async function press(cdp, key, code, vk, { text, modifiers = 0 } = {}) {
  const base = {
    key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers,
  };
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown', ...base, ...(text === undefined ? {} : { text }),
  });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

test('Chrome: article rich editor types Japanese, pastes, and undoes direct input and paste',
  { skip: !chromeAvailable }, async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  const { targetId } = await ok(await s.call('articles', admin, {
    title: '直接入力の試験', category: 'IT', body: '開始', visibility: 'company', publication: 'draft',
  }));
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('admin');
    await go(`#edit/${targetId}`);
    await until(`!!document.querySelector('#save-article [data-action=rich-draft]')?.offsetWidth`);
    await evaluate(`document.querySelector('#save-article [data-action=rich-draft]').click()`);
    await until(`!!${EDITOR}?.offsetWidth`);
    await evaluate(`(() => {
      const body = ${EDITOR};
      body.focus();
      const text = body.querySelector(':scope > .nb-block .nb-text');
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    await press(cdp, 'Backspace', 'Backspace', 8);
    await until(`${BLOCKS}[0]?.text === '' && (${BLOCKS}).length === 1`);

    const insert = (text) => cdp.send('Input.insertText', { text });
    const enter = () => press(cdp, 'Enter', 'Enter', 13, { text: '\r' });
    const undo = () => press(cdp, 'z', 'KeyZ', 90, { modifiers: 2 });
    const redo = () => press(cdp, 'z', 'KeyZ', 90, { modifiers: 2 | 8 });

    await insert('日本語の段落です。');
    await until(blockMatches(0, { type: 'paragraph', text: '日本語の段落です。' }));

    await enter();
    await until(blockMatches(1, { type: 'paragraph', text: '' }));
    await insert('#');
    await insert(' ');
    await insert('見出し');
    await until(blockMatches(1, { type: 'heading', level: '1', text: '見出し' }));

    await enter();
    await until(blockMatches(2, { type: 'paragraph', text: '' }));
    await insert('-');
    await insert(' ');
    await insert('箇条書き');
    await until(blockMatches(2, { type: 'bulleted', text: '箇条書き' }));

    await enter();
    await until(blockMatches(3, { type: 'bulleted', text: '' }));
    await enter();
    await until(blockMatches(3, { type: 'paragraph', text: '' }));
    await insert('これは**とても重要な**手順です。');
    await until(blockMatches(3, {
      type: 'paragraph', text: 'これはとても重要な手順です。', bold: ['とても重要な'],
    }));

    await enter();
    await until(blockMatches(4, { type: 'paragraph', text: '' }));
    await insert('**「重要」**を確認');
    await until(blockMatches(4, {
      type: 'paragraph', text: '「重要」を確認', bold: ['「重要」'],
    }));

    // Undo and redo the last direct input with keyboard shortcuts.
    await enter();
    await until(blockMatches(5, { type: 'paragraph', text: '' }));
    await insert('取り消し確認');
    await until(blockMatches(5, { type: 'paragraph', text: '取り消し確認' }));
    await undo();
    await until(blockMatches(5, { type: 'paragraph', text: '' }));
    await redo();
    await until(blockMatches(5, { type: 'paragraph', text: '取り消し確認' }));

    // Paste into a new paragraph, then undo and redo the paste.
    await enter();
    await until(`${BLOCKS}.length === 7 && (${BLOCKS})[6].text === ''`);
    const beforePaste = await evaluate(BLOCKS);
    const pasted = '日本語の**太字**を含む文章です。\n\n二つ目の段落です。';
    await evaluate(`(() => {
      const body = ${EDITOR};
      const data = new DataTransfer();
      data.setData('text/plain', ${JSON.stringify(pasted)});
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
      if (!event.clipboardData) Object.defineProperty(event, 'clipboardData', { value: data });
      body.dispatchEvent(event);
    })()`);
    await until(`${BLOCKS}.length === ${beforePaste.length + 1}
      && (${BLOCKS})[${beforePaste.length - 1}].text.length > 0`);
    const afterPaste = await evaluate(BLOCKS);
    assert.equal(afterPaste.length, beforePaste.length + 1);
    await undo();
    await until(blocksEqual(beforePaste));
    await redo();
    await until(blocksEqual(afterPaste));

    // Plain text without a block marker is pasted as written, symbols included.
    assert.deepEqual(afterPaste.slice(-2), [
      { type: 'paragraph', level: null, text: '日本語の**太字**を含む文章です。', bold: [] },
      { type: 'paragraph', level: null, text: '二つ目の段落です。', bold: [] },
    ]);
  });
});

test('Chrome: article rich edit save and reload keeps typed formatting and Markdown',
  { skip: !chromeAvailable }, async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  const { targetId } = await ok(await s.call('articles', admin, {
    title: '保存の試験', category: 'IT', body: '開始', visibility: 'company', publication: 'draft',
  }));
  const expectedMarkdown = [
    '日本語の段落です。',
    '# 見出し',
    '- 箇条書き',
    'これは**とても重要な**手順です。',
  ].join('\n');
  const expectedBlocks = [
    { type: 'paragraph', level: null, text: '日本語の段落です。', bold: [] },
    { type: 'heading', level: '1', text: '見出し', bold: [] },
    { type: 'bulleted', level: null, text: '箇条書き', bold: [] },
    { type: 'paragraph', level: null, text: 'これはとても重要な手順です。', bold: ['とても重要な'] },
  ];
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('admin');
    await go(`#edit/${targetId}`);
    await until(`!!document.querySelector('#save-article [data-action=rich-draft]')?.offsetWidth`);
    await evaluate(`document.querySelector('#save-article [data-action=rich-draft]').click()`);
    await until(`!!${EDITOR}?.offsetWidth`);
    await evaluate(`(() => {
      const body = ${EDITOR};
      body.focus();
      const text = body.querySelector(':scope > .nb-block .nb-text');
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    await press(cdp, 'Backspace', 'Backspace', 8);
    await until(`${BLOCKS}[0]?.text === '' && (${BLOCKS}).length === 1`);

    const insert = (text) => cdp.send('Input.insertText', { text });
    const enter = () => press(cdp, 'Enter', 'Enter', 13, { text: '\r' });
    await insert('日本語の段落です。');
    await until(blockMatches(0, { type: 'paragraph', text: '日本語の段落です。' }));
    await enter();
    await insert('#');
    await insert(' ');
    await insert('見出し');
    await until(blockMatches(1, { type: 'heading', level: '1', text: '見出し' }));
    await enter();
    await insert('-');
    await insert(' ');
    await insert('箇条書き');
    await until(blockMatches(2, { type: 'bulleted', text: '箇条書き' }));
    await enter();
    await enter();
    await insert('これは**とても重要な**手順です。');
    await until(blockMatches(3, {
      type: 'paragraph', text: 'これはとても重要な手順です。', bold: ['とても重要な'],
    }));
    assert.deepEqual(await evaluate(BLOCKS), expectedBlocks);

    await evaluate(`document.querySelector('[data-nobita-action=apply]').click()`);
    await until(`document.querySelector('#save-article [name=body]').value === ${JSON.stringify(expectedMarkdown)}`);
    await evaluate(`document.querySelector('#save-article button[name="publication"][value="draft"]').click()`);
    await until(`document.querySelector('#toast')?.textContent.includes('記事を保存しました。')`);
    const saved = await ok(await s.call(`articles/${targetId}?mode=edit`, admin));
    assert.equal(saved.article.body, expectedMarkdown);

    await cdp.send('Page.navigate', { url: `${s.origin}/#edit/${targetId}` });
    await until(`document.readyState === 'complete' && !!document.querySelector('#save-article [data-action=rich-draft]')?.offsetWidth`);
    await evaluate(`document.querySelector('#save-article [data-action=rich-draft]').click()`);
    await until(`!!${EDITOR}?.offsetWidth`);
    await until(blocksEqual(expectedBlocks));
    assert.deepEqual(await evaluate(BLOCKS), expectedBlocks);
  });
});

const PASTES = [
  {
    name: 'plain text',
    data: { 'text/plain': '一つ目の**太字**の段落です。\n\n二つ目の段落です。' },
    blocks: [
      { type: 'paragraph', level: null, text: '一つ目の**太字**の段落です。', bold: [] },
      { type: 'paragraph', level: null, text: '二つ目の段落です。', bold: [] },
    ],
    markdown: '一つ目の\\*\\*太字\\*\\*の段落です。\n\n二つ目の段落です。',
  },
  {
    name: 'Markdown text',
    data: { 'text/plain': '# 手順\n\n一つ目の**太字**の段落です。\n\n二つ目の段落です。' },
    blocks: [
      { type: 'heading', level: '1', text: '手順', bold: [] },
      { type: 'paragraph', level: null, text: '一つ目の太字の段落です。', bold: ['太字'] },
      { type: 'paragraph', level: null, text: '二つ目の段落です。', bold: [] },
    ],
    markdown: '# 手順\n一つ目の**太字**の段落です。\n\n二つ目の段落です。',
  },
  {
    name: 'HTML',
    data: {
      'text/plain': '一つ目の太字の段落です。\n\n二つ目の段落です。',
      'text/html': '<p>一つ目の<strong>太字</strong>の段落です。</p><p>二つ目の段落です。</p>',
    },
    blocks: [
      { type: 'paragraph', level: null, text: '一つ目の太字の段落です。', bold: ['太字'] },
      { type: 'paragraph', level: null, text: '二つ目の段落です。', bold: [] },
    ],
    markdown: '一つ目の**太字**の段落です。\n\n二つ目の段落です。',
  },
];

for (const paste of PASTES) test(`Chrome: pasted ${paste.name} survives save and reload`,
  { skip: !chromeAvailable }, async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  const { targetId } = await ok(await s.call('articles', admin, {
    title: '段落の試験', category: 'IT', body: '開始', visibility: 'company', publication: 'draft',
  }));
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('admin');
    await go(`#edit/${targetId}`);
    await until(`!!document.querySelector('#save-article [data-action=rich-draft]')?.offsetWidth`);
    await evaluate(`document.querySelector('#save-article [data-action=rich-draft]').click()`);
    await until(`!!${EDITOR}?.offsetWidth`);
    await evaluate(`(() => {
      const body = ${EDITOR};
      body.focus();
      const text = body.querySelector(':scope > .nb-block .nb-text');
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);
    await press(cdp, 'Backspace', 'Backspace', 8);
    await until(`${BLOCKS}[0]?.text === '' && (${BLOCKS}).length === 1`);
    await evaluate(`(() => {
      const body = ${EDITOR};
      const data = new DataTransfer();
      for (const [type, value] of Object.entries(${JSON.stringify(paste.data)})) data.setData(type, value);
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
      if (!event.clipboardData) Object.defineProperty(event, 'clipboardData', { value: data });
      body.dispatchEvent(event);
    })()`);
    await until(`${BLOCKS}.length === ${paste.blocks.length}`);
    const edited = await evaluate(BLOCKS);
    assert.deepEqual(edited, paste.blocks);
    await evaluate(`document.querySelector('[data-nobita-action=apply]').click()`);
    await until(`document.querySelector('#save-article [name=body]').value.length > 0`);
    const textareaValue = await evaluate(`document.querySelector('#save-article [name=body]').value`);
    await evaluate(`document.querySelector('#save-article button[name="publication"][value="draft"]').click()`);
    await until(`document.querySelector('#toast')?.textContent.includes('記事を保存しました。')`);
    const saved = await ok(await s.call(`articles/${targetId}?mode=edit`, admin));
    await cdp.send('Page.navigate', { url: `${s.origin}/#edit/${targetId}` });
    await until(`document.readyState === 'complete' && !!document.querySelector('#save-article [data-action=rich-draft]')?.offsetWidth`);
    await evaluate(`document.querySelector('#save-article [data-action=rich-draft]').click()`);
    await until(`!!${EDITOR}?.offsetWidth`);
    await until(`${BLOCKS}.length > 0 && (${BLOCKS})[0].text.length > 0`);
    assert.deepEqual({
      textarea: textareaValue,
      db: saved.article.body,
      blocks: await evaluate(BLOCKS),
    }, {
      textarea: paste.markdown,
      db: paste.markdown,
      blocks: edited,
    });
  });
});

/*
 * Optional Nobita rich editor for an editable KB article or personal draft.
 *
 * The server/D1 contract is unchanged: the only persisted body is Markdown in
 * the existing `<textarea name="body">`. Nobita is loaded lazily, the original
 * bytes stay in the textarea until the author explicitly reflects rich changes,
 * and conversions that cannot round-trip are never saved silently.
 */
import {
  blocksToMarkdown,
  createDoc,
  createEditor,
  docToJSON,
  ja,
  markdownToBlocks,
} from './vendor/nobita/nobita.js';
import { t } from './ui.js';

const MAX_BODY_LENGTH = 10000;
const SAFE_BLOCKS = new Set([
  'paragraph', 'heading', 'bulleted', 'numbered', 'todo', 'quote',
  'code', 'divider', 'image', 'table',
]);
const SAFE_MARKS = new Set(['bold', 'italic', 'strike', 'code', 'link']);
const MARK_LABELS = {
  underline: '下線',
  highlight: 'ハイライト',
  color: '文字色',
  mention: 'メンション',
  page: 'ページ参照',
};
const BLOCK_LABELS = {
  callout: 'コールアウト',
  database: 'データベース',
  page: 'ページ参照',
};
const HTML_PATTERN = /<!--|<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/iu;

function addReason(reasons, reason) {
  reasons.add(reason);
}

function inspectRuns(runs, reasons) {
  for (const run of runs ?? []) {
    for (const [key, value] of Object.entries(run.marks ?? {})) {
      if (!value || SAFE_MARKS.has(key)) continue;
      addReason(reasons, `書式「${MARK_LABELS[key] ?? key}」はMarkdownに完全保存できません。`);
    }
  }
}

function inspectTable(table, reasons) {
  if (!table) return;
  if (table.columns.some((column) => column.width != null || column.backgroundColor)) {
    addReason(reasons, '表の列幅・背景色はMarkdownに保存されません。');
  }
  for (const row of table.rows) {
    if (row.backgroundColor) addReason(reasons, '表の行背景色はMarkdownに保存されません。');
    for (const cell of Object.values(row.cells)) {
      if ((cell.colspan ?? 1) > 1 || (cell.rowspan ?? 1) > 1) {
        addReason(reasons, 'セル結合はMarkdownに保存されません。');
      }
      inspectRuns(cell.runs, reasons);
    }
  }
}

function inspectHtmlText(text, reasons) {
  if (HTML_PATTERN.test(text ?? '')) {
    addReason(reasons, 'HTMLタグを含む本文はMarkdownへ完全には戻せません。');
  }
}

function inspectHtml(blocks, reasons) {
  for (const block of blocks) {
    if (block.type !== 'code') {
      for (const run of block.text ?? []) inspectHtmlText(run.text, reasons);
      for (const row of block.props.table?.rows ?? []) {
        for (const cell of Object.values(row.cells)) {
          inspectHtmlText(cell.text, reasons);
          for (const run of cell.runs ?? []) inspectHtmlText(run.text, reasons);
        }
      }
    }
    inspectHtml(block.children ?? [], reasons);
  }
}

function inspectBlocks(blocks, reasons) {
  for (const block of blocks) {
    const label = BLOCK_LABELS[block.type];
    if (label) addReason(reasons, `${label}はMarkdownの別記法に変換され、元の情報は失われます。`);
    else if (!SAFE_BLOCKS.has(block.type)) {
      addReason(reasons, `ブロック「${block.type}」はMarkdownに保存できません。`);
    }
    if (block.type === 'heading' && block.props.level === 6) {
      addReason(reasons, '見出し6は既存のMarkdownプレビューで表示できません。');
    }
    if (block.type === 'image' && block.props.caption) {
      addReason(reasons, '画像のキャプションはMarkdownに保存されません。');
    }
    if (block.props.align && block.props.align !== 'left') {
      addReason(reasons, '文字揃えはMarkdownに保存されません。');
    }
    if (block.props.table) inspectTable(block.props.table, reasons);
    inspectRuns(block.text, reasons);
    inspectBlocks(block.children ?? [], reasons);
  }
}

function unsupportedReasons(blocks) {
  const reasons = new Set();
  inspectBlocks(blocks, reasons);
  inspectHtml(blocks, reasons);
  return [...reasons];
}

function toMarkdown(blocks) {
  return blocksToMarkdown(createDoc({ title: '', blocks }), { title: false });
}

/**
 * blocksToMarkdown puts one LF between blocks, so some neighbours, such as two
 * paragraphs, would be read back as one. An empty paragraph is written as a
 * blank line; add it only where the pair would otherwise merge.
 */
function normalizeBlocks(blocks) {
  const separated = [];
  for (const block of blocks) {
    const previous = separated.at(-1);
    if (previous && !isEmptyParagraph(previous) && !isEmptyParagraph(block)
      && markdownToBlocks(toMarkdown([previous, block])).blocks.length < 2) {
      separated.push(...markdownToBlocks('').blocks);
    }
    separated.push(block);
  }
  return toMarkdown(separated);
}

function isEmptyParagraph(block) {
  return block.type === 'paragraph' && !block.children?.length
    && !(block.text ?? []).some((run) => run.text.trim());
}

const sortedMarks = (marks = {}) => Object.entries(marks).filter(([, value]) => value).sort();

function textShape(runs = []) {
  const shape = [];
  for (const run of runs) {
    if (!run.text) continue;
    const marks = JSON.stringify(sortedMarks(run.marks));
    if (shape.at(-1)?.[1] === marks) shape.at(-1)[0] += run.text;
    else shape.push([run.text, marks]);
  }
  if (shape.length) shape.at(-1)[0] = shape.at(-1)[0].replace(/[ \t]+$/, '');
  return shape;
}

/** What a reader sees: block kinds, text, and formatting, without editor IDs. */
function documentShape(blocks) {
  return blocks.filter((block) => !isEmptyParagraph(block)).map((block) => [
    block.type,
    block.type === 'heading' ? block.props.level : null,
    block.type === 'todo' ? Boolean(block.props.checked) : null,
    block.type === 'image' ? [block.props.src, block.props.alt || ''] : null,
    textShape(block.text),
    block.props.table?.rows.map((row) => block.props.table.columns.map(({ id }) => {
      const cell = row.cells[id];
      return textShape(cell?.runs ?? [{ text: cell?.text ?? '' }]);
    })) ?? null,
    documentShape(block.children ?? []),
  ]);
}

/**
 * blocksToMarkdown always appends exactly one LF. Match the original body's
 * trailing-LF convention without trimming any author-authored blank lines.
 */
function alignTrailingLineFeed(markdown, original) {
  if (!markdown.endsWith('\n')) return markdown;
  const body = markdown.slice(0, -1);
  return original.endsWith('\n') ? `${body}\n` : body;
}

/**
 * Check whether a Markdown body can be opened in Nobita and returned to
 * Markdown without changing its bytes or losing semantics.
 */
export function analyzeMarkdown(markdown) {
  const parsed = markdownToBlocks(markdown);
  const generated = normalizeBlocks(parsed.blocks);
  const normalized = alignTrailingLineFeed(generated, markdown);
  const lossReasons = unsupportedReasons(parsed.blocks);
  const byteStable = normalized === markdown;
  const reasons = [...lossReasons];
  if (!byteStable) {
    reasons.unshift('原文の改行・空行・記法がMarkdown再生成時に正規化されます。');
  }
  return {
    // `safe` means byte-identical round-trip and no semantic loss. Editing a
    // merely normalizing draft does not require a second confirmation.
    safe: lossReasons.length === 0 && byteStable,
    requiresConfirmation: lossReasons.length > 0,
    lossReasons,
    byteStable,
    reasons,
    normalized,
    blocks: parsed.blocks,
  };
}

/**
 * Check the current rich document before it is written back to Markdown.
 * `markdown` is the only value the host may put in the existing textarea.
 */
export function analyzeRichDoc(doc) {
  const markdown = normalizeBlocks(doc.blocks);
  const parsed = markdownToBlocks(markdown);
  const reparsed = normalizeBlocks(parsed.blocks);
  const lossReasons = unsupportedReasons(doc.blocks);
  const stable = reparsed === markdown;
  const reasons = [...lossReasons];
  const sameShape = JSON.stringify(documentShape(parsed.blocks)) === JSON.stringify(documentShape(doc.blocks));
  if (!stable) reasons.unshift('生成したMarkdownが再解析で変化します。');
  if (!sameShape) reasons.unshift('保存して読み直すと、段落の区切りや書式が変わります。');
  const safe = lossReasons.length === 0 && stable && sameShape;
  return {
    safe,
    requiresConfirmation: !safe,
    lossReasons,
    stable,
    reasons,
    markdown,
    blocks: parsed.blocks,
  };
}

function currentTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function safeSameOriginUrl(url) {
  try {
    const parsed = new URL(url, location.href);
    return parsed.origin === location.origin ? parsed.href : null;
  } catch {
    return null;
  }
}

function errorText(error) {
  return error instanceof Error && error.message ? error.message : t('処理を完了できませんでした。時間をおいてお試しください。');
}

function shadowSelection(root) {
  if (!root) return null;
  const getter = root.getSelection;
  if (typeof getter === 'function') {
    const selection = getter.call(root);
    if (selection?.rangeCount) return selection;
  }
  const selection = root.ownerDocument?.getSelection?.();
  return selection?.rangeCount ? selection : null;
}

function isNonEditable(node) {
  for (let element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    element; element = element.parentElement) {
    if (element.getAttribute?.('contenteditable') === 'false') return true;
  }
  return false;
}

function textAtEdge(node, atEnd) {
  if (!node) return null;
  if (node.nodeType === Node.TEXT_NODE) return node.data.length ? node : null;
  if (node.nodeType !== Node.ELEMENT_NODE || isNonEditable(node)) return null;
  const children = node.childNodes;
  for (let index = atEnd ? children.length - 1 : 0;
    atEnd ? index >= 0 : index < children.length;
    index += atEnd ? -1 : 1) {
    const text = textAtEdge(children[index], atEnd);
    if (text) return text;
  }
  return null;
}

/**
 * Chromium can leave a collapsed caret on an element boundary when the click
 * lands just past the last glyph. IME composition started from that boundary
 * may insert the first key outside the composition. Move such a caret onto the
 * nearest text node at the same visual edge. Only standard Selection/DOM APIs
 * and the contenteditable contract are used; no editor-internal selectors.
 */
function collapseBoundarySelection(root) {
  const selection = shadowSelection(root);
  if (!selection || selection.rangeCount !== 1 || !selection.isCollapsed) return false;
  const node = selection.anchorNode;
  if (!node || node.nodeType !== Node.ELEMENT_NODE || !root.contains(node) || isNonEditable(node)) {
    return false;
  }
  const offset = selection.anchorOffset;
  let text = null;
  let textOffset = 0;
  if (offset > 0) {
    text = textAtEdge(node.childNodes[offset - 1], true);
    if (text) textOffset = text.data.length;
  }
  if (!text && offset < node.childNodes.length) {
    text = textAtEdge(node.childNodes[offset], false);
  }
  if (!text || isNonEditable(text)) return false;
  const range = root.ownerDocument.createRange();
  range.setStart(text, textOffset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

/**
 * Mount the optional editor on an existing `#draft-save` or `#save-article`
 * form. The returned controller is idempotent so route disposal can always
 * call destroy().
 */
export function mountNobitaDraft(form, { notify = () => {} } = {}) {
  const textarea = form.elements.namedItem('body');
  const titleInput = form.elements.namedItem('title');
  if (!(textarea instanceof HTMLTextAreaElement) || !(titleInput instanceof HTMLInputElement)) {
    throw new Error(t('下書きフォームを確認できませんでした。'));
  }

  const label = textarea.closest('label');
  const titleLabel = titleInput.closest('label');
  const entry = form.querySelector('[data-rich-entry]');
  const panel = form.closest('.draft-panel') ?? form;
  const originalBody = textarea.value;
  const initial = analyzeMarkdown(originalBody);
  if (!initial.safe) {
    const notice = document.createElement('div');
    notice.className = 'nobita-warning';
    notice.dataset.nobitaDraft = '';
    const heading = document.createElement('strong');
    heading.textContent = t('この下書きは原文のMarkdownをそのまま保持するため、リッチ編集を開きません。');
    const list = document.createElement('ul');
    for (const reason of initial.reasons) {
      const item = document.createElement('li');
      item.textContent = t(reason);
      list.append(item);
    }
    const hint = document.createElement('p');
    hint.textContent = t('本文はMarkdownのtextareaで編集・保存できます。無編集なら原文は変更されません。');
    notice.append(heading, list, hint);
    form.insertBefore(notice, label ?? form.firstChild);
    if (entry) entry.hidden = true;
    return {
      form,
      get dirty() { return false; },
      destroy() {
        notice.remove();
        if (entry) entry.hidden = false;
      },
    };
  }
  let disposed = false;
  let mode = 'rich';
  let editor = null;
  let editorShadow = null;
  let currentDoc = null;
  let baselineBody = '';
  let baselineTitle = '';
  let bodyDirty = false;
  let titleDirty = false;
  let reflected = false;
  let composing = false;
  let compositionTimer = 0;
  let imeKeyDown = false;
  let clickReanchorFrame = 0;
  let lastStatus = '';
  let observer = null;

  const root = document.createElement('div');
  root.className = 'nobita-draft';
  root.dataset.nobitaDraft = '';
  root.innerHTML = `
    <div class="nobita-mode-bar">
      <div class="nobita-mode-switch" role="group" aria-label="${escapeAttribute(t('本文の編集モード'))}">
        <button type="button" class="button secondary" data-nobita-mode="markdown" aria-pressed="false">${escapeHtml(t('Markdown'))}</button>
        <button type="button" class="button secondary" data-nobita-mode="rich" aria-pressed="true">${escapeHtml(t('リッチ編集'))}</button>
      </div>
      <span class="nobita-status" data-nobita-status role="status" aria-live="polite"></span>
      <button type="button" class="button secondary" data-nobita-action="apply" hidden>${escapeHtml(t('Markdownへ反映'))}</button>
      <button type="button" class="button secondary" data-nobita-action="close">${escapeHtml(t('Markdownに戻る'))}</button>
    </div>
    <p class="nobita-note" data-nobita-note hidden></p>
    <div class="nobita-warning" data-nobita-warning hidden>
      <strong>${escapeHtml(t('Markdownに完全には戻せない変更があります。'))}</strong>
      <ul data-nobita-reasons></ul>
      <p>${escapeHtml(t('内容を確認し、正規化されたMarkdownとして保存してよい場合だけ反映してください。'))}</p>
      <div class="nobita-warning-actions">
        <button type="button" class="button primary" data-nobita-action="confirm-apply">${escapeHtml(t('正規化して反映'))}</button>
        <button type="button" class="button secondary" data-nobita-action="cancel-apply">${escapeHtml(t('キャンセル'))}</button>
      </div>
    </div>
    <div class="nobita-editor" data-nobita-editor></div>
    <p class="muted nobita-help">${escapeHtml(t('本文はリッチ編集で表示しています。保存される形式は従来どおりMarkdownです。'))}</p>
  `;
  form.insertBefore(root, label?.nextSibling ?? form.firstChild);
  if (label) label.hidden = true;
  if (titleLabel) titleLabel.hidden = true;
  if (entry) entry.hidden = true;

  const statusNode = root.querySelector('[data-nobita-status]');
  const noteNode = root.querySelector('[data-nobita-note]');
  const warningNode = root.querySelector('[data-nobita-warning]');
  const reasonsNode = root.querySelector('[data-nobita-reasons]');
  const applyButton = root.querySelector('[data-nobita-action="apply"]');
  const editorHost = root.querySelector('[data-nobita-editor]');

  function setStatus(message) {
    if (lastStatus === message) return;
    lastStatus = message;
    statusNode.textContent = message;
  }

  function setNote(message, reasons = []) {
    noteNode.hidden = !message && reasons.length === 0;
    noteNode.textContent = message;
    if (!message && reasons.length === 0) return;
    const list = reasons.length
      ? ` ${t('（')}${reasons.slice(0, 3).join(t(' / '))}${reasons.length > 3 ? t(' ほか') : ''}${t('）')}`
      : '';
    noteNode.textContent = message + list;
  }

  function updateButtons() {
    applyButton.hidden = !bodyDirty;
    const richButton = root.querySelector('[data-nobita-mode="rich"]');
    const markdownButton = root.querySelector('[data-nobita-mode="markdown"]');
    richButton?.setAttribute('aria-pressed', String(mode === 'rich'));
    markdownButton?.setAttribute('aria-pressed', String(mode === 'markdown'));
  }

  function updateDirty() {
    if (!currentDoc) return;
    const body = docToJSON({ ...currentDoc, title: '', id: '' });
    const title = currentDoc.title;
    const nextBodyDirty = body !== baselineBody;
    const nextTitleDirty = title !== baselineTitle;
    const changed = nextBodyDirty !== bodyDirty || nextTitleDirty !== titleDirty;
    bodyDirty = nextBodyDirty;
    titleDirty = nextTitleDirty;
    root.toggleAttribute('data-dirty', bodyDirty || titleDirty);
    if (!changed) return;
    updateButtons();
    if (bodyDirty) {
      setStatus(initial.requiresConfirmation
        ? t('未反映の本文変更があります。保存には「Markdownへ反映」が必要です。')
        : t('未反映の本文変更があります。保存するとMarkdownへ変換されます。'));
    } else if (titleDirty) {
      setStatus(t('未反映のタイトル変更があります。'));
    } else {
      setStatus('');
    }
  }

  function syncTitle() {
    if (!currentDoc || titleInput.value === currentDoc.title) return;
    titleInput.value = currentDoc.title;
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function writeMarkdown(markdown) {
    const body = alignTrailingLineFeed(markdown, originalBody);
    if (body.length > MAX_BODY_LENGTH) {
      setStatus(t('本文が10000文字を超えるため反映できません。'));
      return false;
    }
    textarea.value = body;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    reflected = true;
    return true;
  }

  function commitBaseline() {
    if (!currentDoc) return;
    baselineBody = docToJSON({ ...currentDoc, title: '', id: '' });
    baselineTitle = currentDoc.title;
    bodyDirty = false;
    titleDirty = false;
    root.removeAttribute('data-dirty');
    warningNode.hidden = true;
    updateButtons();
  }

  function applyRich({ confirmed = false } = {}) {
    if (!currentDoc) return false;
    if (composing) {
      setStatus(t('IMEの変換確定後に反映してください。'));
      return false;
    }
    if (titleDirty) syncTitle();
    if (!bodyDirty) {
      setStatus(t('本文の変更はありません。'));
      commitBaseline();
      return true;
    }
    const analysis = analyzeRichDoc(currentDoc);
    const needsConfirmation = initial.requiresConfirmation || !analysis.safe;
    if (needsConfirmation && !confirmed) {
      const reasons = analysis.reasons.length ? analysis.reasons : initial.reasons;
      reasonsNode.replaceChildren(...reasons.map((reason) => {
        const item = document.createElement('li');
        item.textContent = t(reason);
        return item;
      }));
      warningNode.hidden = false;
      setStatus(t('Markdownへ戻せない変更があるため、確認が必要です。'));
      warningNode.querySelector('[data-nobita-action="confirm-apply"]')?.focus();
      return false;
    }
    if (!writeMarkdown(analysis.markdown)) return false;
    warningNode.hidden = true;
    commitBaseline();
    setStatus(t('Markdownへ反映しました。下書きを保存すると確定します。'));
    return true;
  }

  function restoreMarkdownMode({ confirmDiscard = true } = {}) {
    if (disposed) return;
    if (composing) {
      setStatus(t('IMEの変換確定後に切り替えてください。'));
      return;
    }
    if (bodyDirty && confirmDiscard
      && !window.confirm(t('未反映のリッチ編集を破棄してMarkdownに戻りますか？'))) {
      return;
    }
    if (titleDirty) syncTitle();
    mode = 'markdown';
    disposed = true;
    if (editor) {
      editor.destroy();
      editor = null;
    }
    root.remove();
    if (label) label.hidden = false;
    if (titleLabel) titleLabel.hidden = false;
    if (entry) entry.hidden = false;
    cleanup();
  }

  function showSaveBlocked(message) {
    setNote(message);
    setStatus(message);
  }

  // Chromium can report a collapsed caret at the end of a text node yet still
  // start IME composition from a stale boundary. Rebuild that same collapsed
  // Range on the next frame, after the click's own selection work has settled.
  function onEditorClick(event) {
    if (disposed || !editor || event.button !== 0) return;
    const selection = shadowSelection(editorHost.shadowRoot);
    if (!selection || selection.rangeCount !== 1 || !selection.isCollapsed) return;
    const node = selection.anchorNode;
    const offset = selection.anchorOffset;
    if (node?.nodeType !== Node.TEXT_NODE || !node.data.length
      || offset !== node.data.length || isNonEditable(node)
      || !editorHost.shadowRoot?.contains(node)) return;
    if (clickReanchorFrame) window.cancelAnimationFrame(clickReanchorFrame);
    clickReanchorFrame = window.requestAnimationFrame(() => {
      clickReanchorFrame = 0;
      if (disposed || !editor || composing || imeKeyDown) return;
      const current = shadowSelection(editorHost.shadowRoot);
      if (!current || current.rangeCount !== 1 || !current.isCollapsed
        || current.anchorNode !== node || current.anchorOffset !== offset) return;
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      current.removeAllRanges();
      current.addRange(range);
    });
  }

  function onEditorInteraction(event) {
    if (disposed || !editor) return;
    if (event.type === 'keyup') {
      imeKeyDown = false;
      return;
    }
    if (event.type === 'keydown') {
      imeKeyDown = event.isComposing || event.keyCode === 229 || event.key === 'Process';
      if (!imeKeyDown) return;
    }
    collapseBoundarySelection(editorHost.shadowRoot);
  }

  function onModeClick(event) {
    if (disposed) return;
    const button = event.target.closest('[data-nobita-mode]');
    if (!button) return;
    if (button.dataset.nobitaMode === 'markdown') restoreMarkdownMode();
  }

  function onActionClick(event) {
    if (disposed) return;
    const button = event.target.closest('[data-nobita-action]');
    if (!button) return;
    const action = button.dataset.nobitaAction;
    if (action === 'apply') applyRich();
    else if (action === 'confirm-apply') applyRich({ confirmed: true });
    else if (action === 'cancel-apply') {
      warningNode.hidden = true;
      setStatus('');
    } else if (action === 'close') {
      restoreMarkdownMode();
    }
  }

  function cancelCompositionReset() {
    if (!compositionTimer) return;
    window.clearTimeout(compositionTimer);
    compositionTimer = 0;
  }

  function onCompositionStart(event) {
    if (form.contains(event.target) || root.contains(event.target)) composing = true;
    cancelCompositionReset();
  }

  function onCompositionEnd() {
    composing = false;
    imeKeyDown = false;
    cancelCompositionReset();
    // Some IMEs deliver a late keydown (keyCode 229) after compositionend.
    // Clear it on the next task so the following save is not blocked.
    compositionTimer = window.setTimeout(() => {
      compositionTimer = 0;
      composing = false;
    }, 0);
  }

  function onKeyDown(event) {
    composing = event.isComposing || event.keyCode === 229 || event.key === 'Process';
  }

  function onFormClick(event) {
    if (disposed || !currentDoc || event.target.closest('[data-nobita-draft]')) return;
    const submitter = event.target.closest('button, input[type="submit"]');
    if (!submitter || submitter.form !== form) return;
    if (!bodyDirty && !titleDirty) return;
    if (composing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showSaveBlocked(t('IMEの変換確定後に保存してください。'));
      return;
    }
    if (currentDoc.title.trim() === '') {
      event.preventDefault();
      event.stopImmediatePropagation();
      showSaveBlocked(t('タイトルを入力してください。'));
      return;
    }
    syncTitle();
    if (!bodyDirty) return;
    const analysis = analyzeRichDoc(currentDoc);
    if (initial.requiresConfirmation || !analysis.safe) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showSaveBlocked(t('未反映のリッチ編集があります。「Markdownへ反映」で内容を確認してから保存してください。'));
      applyRich();
      return;
    }
    if (!writeMarkdown(analysis.markdown)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    commitBaseline();
  }

  function onFormSubmit(event) {
    if (disposed) return;
    if (event.target === form) {
      if (composing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        showSaveBlocked(t('IMEの変換確定後に保存してください。'));
        return;
      }
      if (titleDirty) syncTitle();
      if (!bodyDirty) return;
      const analysis = analyzeRichDoc(currentDoc);
      if (initial.requiresConfirmation || !analysis.safe) {
        event.preventDefault();
        event.stopImmediatePropagation();
        showSaveBlocked(t('未反映のリッチ編集があります。「Markdownへ反映」で内容を確認してから保存してください。'));
        applyRich();
        return;
      }
      if (!writeMarkdown(analysis.markdown)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      commitBaseline();
      return;
    }
    if (panel.contains(event.target) && (bodyDirty || titleDirty || reflected)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showSaveBlocked(t('未保存の変更があります。先に下書きを保存してください。'));
    }
  }

  function onDocumentClick(event) {
    if (disposed) return;
    if (!bodyDirty && !titleDirty && !reflected) return;
    if (root.contains(event.target) || form.contains(event.target)) return;
    if (root.closest('#item-detail') && document.documentElement.hasAttribute('data-detail-panel')) return;
    const anchor = event.target.closest('a[href]');
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!anchor && action !== 'close-detail') return;
    if (!window.confirm(t('未保存のリッチ編集があります。破棄して移動しますか？'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    bodyDirty = false;
    titleDirty = false;
    reflected = false;
    root.removeAttribute('data-dirty');
  }

  function onBeforeUnload(event) {
    if (!bodyDirty && !reflected) return;
    event.preventDefault();
    event.returnValue = '';
  }

  function cleanup() {
    cancelCompositionReset();
    if (clickReanchorFrame) {
      window.cancelAnimationFrame(clickReanchorFrame);
      clickReanchorFrame = 0;
    }
    document.removeEventListener('click', onDocumentClick, true);
    document.removeEventListener('compositionstart', onCompositionStart, true);
    document.removeEventListener('compositionend', onCompositionEnd, true);
    form.removeEventListener('keydown', onKeyDown, true);
    form.removeEventListener('click', onFormClick, true);
    form.removeEventListener('submit', onFormSubmit, true);
    editorShadow?.removeEventListener('click', onEditorClick);
    editorHost.removeEventListener('click', onEditorInteraction);
    editorHost.removeEventListener('keydown', onEditorInteraction, true);
    editorHost.removeEventListener('keyup', onEditorInteraction, true);
    window.removeEventListener('beforeunload', onBeforeUnload);
    observer?.disconnect();
  }

  root.addEventListener('click', onModeClick);
  root.addEventListener('click', onActionClick);
  document.addEventListener('click', onDocumentClick, true);
  document.addEventListener('compositionstart', onCompositionStart, true);
  document.addEventListener('compositionend', onCompositionEnd, true);
  editorHost.addEventListener('click', onEditorInteraction);
  editorHost.addEventListener('keydown', onEditorInteraction, true);
  editorHost.addEventListener('keyup', onEditorInteraction, true);
  form.addEventListener('keydown', onKeyDown, true);
  form.addEventListener('click', onFormClick, true);
  form.addEventListener('submit', onFormSubmit, true);
  window.addEventListener('beforeunload', onBeforeUnload);

  observer = new MutationObserver(() => {
    if (editor) editor.setTheme(currentTheme());
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  if (initial.requiresConfirmation) {
    setNote(
      t('この下書きにはMarkdownへ完全に戻せない記法が含まれます。無編集なら原文は変更されません。'),
      initial.reasons,
    );
  } else if (!initial.byteStable) {
    setNote(t('原文の改行・空行は保存時に正規化されます。無編集なら原文は変更されません。'));
  }

  try {
    const doc = createDoc({ title: titleInput.value, blocks: initial.blocks });
    currentDoc = doc;
    baselineBody = docToJSON({ ...doc, title: '', id: '' });
    baselineTitle = doc.title;
    editor = createEditor(editorHost, {
      doc,
      theme: currentTheme(),
      dictionary: ja,
      placeholder: t('本文を入力…'),
      historyLimit: 100,
      sanitizeMediaUrl: safeSameOriginUrl,
      onBlockedMediaUrl: () => notify(t('外部URLの画像は読み込めません。')),
      onChange(next) {
        if (disposed) return;
        currentDoc = next;
        updateDirty();
      },
    });
    editorShadow = editorHost.shadowRoot;
    editorShadow?.addEventListener('click', onEditorClick);
  } catch (error) {
    root.remove();
    if (label) label.hidden = false;
    if (titleLabel) titleLabel.hidden = false;
    if (entry) entry.hidden = false;
    disposed = true;
    cleanup();
    throw error;
  }

  setStatus(initial.requiresConfirmation
    ? t('リッチ編集を読み込みました。反映時に確認が必要です。')
    : t('リッチ編集を読み込みました。無編集ならMarkdownは変更されません。'));
  updateButtons();

  return {
    form,
    get dirty() { return bodyDirty || titleDirty; },
    destroy() {
      if (disposed) return;
      disposed = true;
      if (editor) {
        editor.destroy();
        editor = null;
      }
      if (root.isConnected) root.remove();
      if (label) label.hidden = false;
      if (titleLabel) titleLabel.hidden = false;
      if (entry) entry.hidden = false;
      cleanup();
    },
  };

  // Keeps the module's byte-preservation guarantee explicit in one place.
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }

  function escapeAttribute(value) {
    return escapeHtml(value);
  }
}

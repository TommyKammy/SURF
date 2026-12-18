import { ViewList, type Viewport } from './virtualizer.js';
import { btn } from './button.js';
import type { Block, CustomBlockType } from '@nobita/core';
import { createDatabaseData, createTableData, isCustomBlockType } from '@nobita/core';
import type { BlockHost } from './bridge.js';
import type { DatabaseView, DatabaseHost } from './database-view.js';
import type { SimpleTableView } from './table-view.js';
import { el, imeKey, domPointToOffset, selectionRange } from './dom.js';
import { createIcon } from './icons.js';
import { renderInlineRuns } from './inline-dom.js';

const CODE_LANGUAGES = [
  'text',
  'typescript',
  'javascript',
  'tsx',
  'jsx',
  'json',
  'html',
  'css',
  'python',
  'go',
  'rust',
  'sql',
  'bash',
  'markdown',
  'yaml',
] as const;

const CALLOUT_TONES = [
  { value: 'info', label: 'Info' },
  { value: 'success', label: 'Success' },
  { value: 'warning', label: 'Warning' },
  { value: 'danger', label: 'Danger' },
] as const;

function gutterButton(kind: 'add' | 'drag', label: string, title = label): HTMLButtonElement {
  return btn(`nb-gutter-btn nb-${kind}`, { icon: kind === 'add' ? 'plus' : 'drag', ariaLabel: label, title });
}

export interface BlockRenderContext {
  depth: number;
  index: number;
  /** 1-based ordinal for numbered lists, 0 otherwise. */
  number: number;
}

export type CustomBlockRenderer = (block: Readonly<Block>, readonly: boolean, signal: AbortSignal) => Node | string;

interface Renderers {
  table: typeof SimpleTableView;
  database: typeof DatabaseView;
}

export interface DeferredRenderers {
  table?: Renderers['table'] | undefined;
  database?: Renderers['database'] | undefined;
  print(views: ReadonlyMap<string, BlockView>, enabled: boolean): void;
  load(kind: keyof Renderers, host: BlockHost, view: BlockView, printing: boolean, ready: () => void): {
    element: HTMLElement;
    dispose(): void;
    print(enabled: boolean): void;
  };
}

export interface BlockDisplayState extends Viewport {
  renderers: (Renderers & { load?: never; print?: never }) | DeferredRenderers;
  custom: Map<CustomBlockType, CustomBlockRenderer>;
  databases: Map<string, DatabaseView['localState']>;
  revealed: WeakSet<Block['props']>;
}

export class BlockList extends ViewList<BlockView> {
  syncBlocks(host: BlockHost, body: HTMLElement, blocks: readonly Block[], depth: number, display: BlockDisplayState, preserve = true) {
    let number = 0, previous = -1;
    this.sync(body, blocks, display, (index, view) => {
      const block = blocks[index]!;
      if (block.type === 'numbered' && previous !== index - 1) {
        number = 0;
        for (let i = index - 1; i >= 0 && blocks[i]!.type === 'numbered'; i--) number++;
      }
      previous = index;
      number = block.type === 'numbered' ? number + 1 : 0;
      const context = { depth, index, number };
      if (!view) return new BlockView(host, block, context, display);
      view.update(block, context, false, preserve);
      return view;
    }, preserve);
  }
}

export class BlockView {
  readonly element: HTMLElement;
  readonly id: string;
  block: Block;

  #host: BlockHost;
  #row: HTMLElement;
  #marker: HTMLElement;
  #content: HTMLElement;
  #children: HTMLElement;
  #text: HTMLElement | null = null;
  #codeLang: HTMLSelectElement | null = null;
  #toneSelect: HTMLSelectElement | null = null;
  #pageLink: HTMLElement | null = null;
  #pageIcon: HTMLElement | null = null;
  #pageLabel: HTMLElement | null = null;
  #image: HTMLElement | null = null;
  #caption: HTMLElement | null = null;
  #customEvents: AbortController | undefined;
  #database: DatabaseView | null = null;
  #table: SimpleTableView | null = null;
  // The constructor's first #buildContent initializes this along with every rebuild.
  declare deferredView: ReturnType<DeferredRenderers['load']> | null;
  #childViews?: BlockList;
  #context: BlockRenderContext | null = null;
  #markerKey = '';

  constructor(host: BlockHost, block: Block, context: BlockRenderContext, private display: BlockDisplayState) {
    this.#host = host;
    this.block = block;
    this.id = block.id;
    host.registerView(this);

    this.element = el('div', 'nb-block');
    this.element.dataset.blockId = block.id;

    this.#row = el('div', 'nb-row');

    const gutter = el('div', 'nb-gutter');
    gutter.contentEditable = 'false';
    gutter.append(
      gutterButton('add', host.t('Add block below')),
      gutterButton('drag', host.t('Drag to move, click for actions'), host.t('Drag to move · click for actions'))
    );

    this.#marker = el('div', 'nb-marker');
    this.#marker.contentEditable = 'false';
    this.#content = el('div', 'nb-content');

    this.#row.append(gutter, this.#marker, this.#content);
    this.#children = el('div', 'nb-children');
    this.element.append(this.#row, this.#children);

    this.update(block, context, true);
  }

  update(block: Block, context: BlockRenderContext, force = false, preserve = true): void {
    const previous = this.block;
    const contextChanged =
      !this.#context ||
      this.#context.depth !== context.depth ||
      this.#context.number !== context.number;
    if (!force && previous === block && !contextChanged) return;
    this.block = block;
    this.#context = context;

    if (block.props.collapsed && previous.props.collapsed && this.display.revealed.has(previous.props))
      this.display.revealed.add(block.props);
    const rebuild = force || previous.type !== block.type;
    if (rebuild) {
      this.#buildContent(block);
    }

    if (rebuild || contextChanged || previous.props.level !== block.props.level ||
        previous.props.checked !== block.props.checked || previous.props.tone !== block.props.tone ||
        previous.props.collapsed !== block.props.collapsed || (block.props.collapsed && previous.props !== block.props) || previous.props.align !== block.props.align) {
      this.element.dataset.type = block.type;
      this.element.dataset.depth = String(context.depth);
      if (block.type === 'heading') this.element.dataset.level = String(block.props.level ?? 1);
      else delete this.element.dataset.level;
      if (block.type === 'todo') this.element.dataset.checked = String(Boolean(block.props.checked));
      else delete this.element.dataset.checked;
      if (block.type === 'callout') this.element.dataset.tone = block.props.tone ?? 'info';
      else delete this.element.dataset.tone;
      if (block.props.collapsed && !this.display.revealed.has(block.props)) this.element.dataset.collapsed = 'true';
      else delete this.element.dataset.collapsed;

      if (block.props.align) this.#content.style.textAlign = block.props.align;
      else this.#content.style.removeProperty('text-align');
    }

    this.#renderMarker(context);

    if (block.type === 'database' && this.#database) {
      this.#database.update(block.props.database ?? createDatabaseData({ variant: 'database' }));
    }
    if (block.type === 'table' && this.#table) {
      this.#table.update(block.props.table ?? createTableData());
    }

    if (!rebuild && previous !== block && isCustomBlockType(block.type)) this.renderCustomBlock();

    if (this.#text) {
      if (rebuild || previous.text !== block.text) {
        this.renderRuns();
      }
    }

    if (this.#codeLang) {
      this.#syncCodeLanguage(block.props.language ?? 'text');
    }
    if (this.#toneSelect) {
      this.#toneSelect.value = block.props.tone ?? 'info';
    }
    if (block.type === 'page' && this.#pageLink) {
      this.#syncPageLink(block);
    }

    if (block.type === 'image') {
      if (force || previous.props.src !== block.props.src) this.#buildImage(block);
      if (this.#caption && !this.#caption.matches(':focus')) {
        const caption = block.props.caption ?? '';
        if (this.#caption.textContent !== caption) this.#caption.textContent = caption;
      }
    }

    if ((block.children.length || this.#childViews) &&
        (force || contextChanged || previous.children !== block.children)) {
      (this.#childViews ??= new BlockList()).syncBlocks(
        this.#host, this.#children, block.children, context.depth + 1, this.display, preserve
      );
    }
  }

  #disposeCustom(): void {
    this.#customEvents?.abort();
    this.#customEvents = undefined;
  }

  renderCustomBlock(): void {
    const block = this.block;
    if (!isCustomBlockType(block.type)) return;
    this.#disposeCustom();
    const render = this.display.custom.get(block.type);
    const widget = el('div', 'nb-custom', block.type);
    widget.contentEditable = 'false';
    if (render) {
      try {
        this.#customEvents = new AbortController();
        widget.replaceChildren(render(block, this.#host.readonly, this.#customEvents.signal));
      } catch {
        this.#disposeCustom();
        // Keep the type label when the host cannot render a newer payload.
      }
    }
    this.#content.replaceChildren(widget);
  }

  #defer(kind: keyof Renderers): void {
    // Only the deferred entry can omit a constructor. A rebuild, eviction or
    // destruction invalidates the pending view. Same-type updates use fresh data.
    const pending = this.display.renderers.load!(kind, this.#host, this, this.display.isPrinting, () => {
      if (this.deferredView === pending) this.#buildContent(this.block);
    });
    this.deferredView = pending;
    this.#content.append(pending.element);
  }

  #buildContent(block: Block): void {
    this.#disposeCustom();
    this.deferredView?.dispose();
    this.deferredView = null;
    this.#database?.destroy();
    this.#database = null;
    this.#table?.destroy();
    this.#table = null;
    this.#text = null;
    this.#codeLang = null;
    this.#toneSelect = null;
    this.#pageLink = null;
    this.#pageIcon = null;
    this.#pageLabel = null;
    this.#image = null;
    this.#caption = null;
    this.#content.replaceChildren();
    if (isCustomBlockType(block.type)) {
      this.renderCustomBlock();
      return;
    }

    if (block.type === 'page') {
      const link = el('div', 'nb-page-link');
      link.contentEditable = 'false';
      link.tabIndex = 0;
      link.setAttribute('role', 'link');
      const pageIcon = el('span', 'nb-page-icon');
      const label = el('span', 'nb-page-label');
      const arrow = el('span', 'nb-page-arrow');
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '↗';
      link.append(pageIcon, label, arrow);
      link.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        this.#openPage();
      });
      link.addEventListener('keydown', event => {
        if (imeKey(event)) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        this.#openPage();
      });
      this.#pageLink = link;
      this.#pageIcon = pageIcon;
      this.#pageLabel = label;
      this.#content.append(link);
      this.#syncPageLink(block);
      return;
    }

    if (block.type === 'table') {
      const host = this.#host;
      const blockId = this.id;
      const View = this.display.renderers.table;
      if (!View) return this.#defer('table');
      const view = new View(
        {
          t: host.t,
          get readonly() {
            return host.readonly;
          },
          leaveGrid: backwards => host.leaveGrid(blockId, backwards),
          resolvePage: pageId => host.pageInfo(pageId),
          commit: (data, options) => host.updateTable(blockId, data, options),
          undo: () => host.undoTable(),
          redo: () => host.redoTable(),
          focusAfterHistory: () => host.focusAfterTableHistory(blockId),
        },
        block.props.table ?? createTableData()
      );
      this.#table = view;
      this.#content.append(view.element);
      return;
    }

    if (block.type === 'database') {
      const host = this.#host;
      const blockId = this.id;
      const View = this.display.renderers.database;
      if (!View) return this.#defer('database');
      const view = new View(
        {
          t: host.t,
          get readonly() {
            return host.readonly;
          },
          get uploadImage() {
            return host.uploadImage;
          },
          leaveGrid: backwards => host.leaveGrid(blockId, backwards),
          resolvePage: pageId => host.pageInfo(pageId),
          databaseId: blockId,
          get pageId() { return host.doc.id; },
          resolveDatabase: (id,page) => host.resolveDatabase(id,page),
          databaseTargets: query => host.databaseTargets(query),
          observeDatabases: fn => host.observeDatabases(fn),
          mediaUrl: (url, kind, notify) => host.mediaUrl(url, kind, notify),
          commit: (data, options) => host.updateDatabase(blockId, data, options),
          undo: () => host.undoDatabase(),
          redo: () => host.redoDatabase(),
          focusAfter: () => host.focusAfterBlock(blockId),
        } satisfies DatabaseHost,
        block.props.database ?? createDatabaseData({ variant: 'database' }),
        this.display.databases.get(blockId),
        this.display
      );
      this.display.databases.delete(blockId);
      this.#database = view;
      this.#content.append(view.element);
      return;
    }

    if (block.type === 'divider') {
      const line = el('div', 'nb-divider');
      line.contentEditable = 'false';
      this.#content.append(line);
      return;
    }

    if (block.type === 'image') {
      this.#image = document.createElement('div');
      this.#content.append(this.#image);
      this.#buildImage(block);
      return;
    }

    const text = el('div', 'nb-text');
    this.#text = text;
    this.#content.append(text);

    if (block.type === 'code') {
      const lang = el('select', 'nb-code-lang');
      lang.contentEditable = 'false';
      lang.disabled = this.#host.readonly;
      lang.setAttribute('aria-label', this.#host.t('Code language'));
      for (const language of CODE_LANGUAGES) {
        const option = document.createElement('option');
        option.value = language;
        option.textContent = language;
        lang.append(option);
      }
      lang.addEventListener('change', () => {
        this.#host.setCodeLanguage(this.id, lang.value);
      });
      this.#codeLang = lang;
      this.#content.append(lang);
      this.#syncCodeLanguage(block.props.language ?? 'text');
    }
    if (block.type === 'callout') {
      const tone = el('select', 'nb-callout-tone');
      tone.contentEditable = 'false';
      tone.disabled = this.#host.readonly;
      tone.setAttribute('aria-label', this.#host.t('Callout tone'));
      for (const item of CALLOUT_TONES) {
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = this.#host.t(item.label);
        tone.append(option);
      }
      tone.value = block.props.tone ?? 'info';
      tone.addEventListener('change', () => {
        this.#host.setCalloutTone(this.id, tone.value as 'info' | 'success' | 'warning' | 'danger');
      });
      this.#toneSelect = tone;
      this.#content.append(tone);
    }
  }

  renderRuns(): void {
    const text = this.#text;
    if (!text) return;
    renderInlineRuns(text, this.block.text, pageId => this.#host.pageInfo(pageId));
  }

  #openPage(): void {
    const pageId = this.block.props.pageId;
    if (!pageId) return;
    this.#host.setFocusedBlock(this.id);
    this.#host.openPage(pageId);
  }

  #syncPageLink(block: Block): void {
    if (!this.#pageLink || !this.#pageIcon || !this.#pageLabel) return;
    const pageId = block.props.pageId ?? '';
    const info = pageId ? this.#host.pageInfo(pageId) : null;
    const title =
      (info?.title ?? block.props.pageTitle ?? '').trim() ||
      (pageId ? this.#host.t('Untitled page') : this.#host.t('Missing page'));
    const pageIcon = info?.icon ?? block.props.pageIcon;
    if (pageIcon) this.#pageIcon.textContent = pageIcon;
    else this.#pageIcon.replaceChildren(createIcon('page'));
    this.#pageLabel.textContent = title;
    this.#pageLink.dataset.pageId = pageId;
    this.#pageLink.dataset.missing = String(!pageId);
    this.#pageLink.title = pageId ? title : this.#host.t('Missing page link');
    this.#pageLink.setAttribute(
      'aria-label',
      pageId ? this.#host.t('Open page: {name}', title) : this.#host.t('Missing page link')
    );
  }

  refreshPageLink(): void {
    if (this.block.type === 'page') {
      this.#syncPageLink(this.block);
    }
  }

  focusPageLink(): void {
    this.#pageLink?.focus();
  }

  #syncCodeLanguage(language: string): void {
    const select = this.#codeLang;
    if (!select) return;
    if (
      language !== 'ts' && !Array.from(select.options).some(option => option.value === language)
    ) {
      const option = document.createElement('option');
      option.value = language;
      option.textContent = language;
      select.append(option);
    }
    select.value = language === 'ts' ? 'typescript' : language;
  }

  #renderMarker(context: BlockRenderContext): void {
    const block = this.block;
    const number = context.number;
    const key = [
      block.type,
      block.props.checked ? '1' : '0',
      number,
      block.children.length,
      block.type === 'callout' ? (block.props.tone ?? 'info') : '',
    ].join('|');
    if (key === this.#markerKey) return;
    this.#markerKey = key;
    this.#marker.replaceChildren();
    this.#marker.style.display = '';

    switch (block.type) {
      case 'bulleted': {
        const bullet = document.createElement('span');
        bullet.className = block.children.length > 0 ? 'nb-bullet nb-bullet-open' : 'nb-bullet';
        this.#marker.append(bullet);
        break;
      }
      case 'numbered': {
        const number = el('span', 'nb-number');
        number.textContent = String(context.number);
        this.#marker.append(number);
        break;
      }      case 'todo': {
        const box = btn('nb-checkbox');
        box.setAttribute('role', 'checkbox');
        box.setAttribute('aria-checked', String(Boolean(block.props.checked)));
        box.setAttribute('aria-label', block.props.checked ? this.#host.t('Mark as not done') : this.#host.t('Mark as done'));
        box.append(createIcon('check'));
        box.addEventListener('mousedown', event => event.preventDefault());
        box.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          this.#host.toggleTodo(this.id);
        });
        this.#marker.append(box);
        break;
      }
      case 'callout':
        this.#marker.append(createIcon('callout'));
        break;
      default:
        this.#marker.style.display = 'none';
        break;
    }
  }

  refreshMedia(): void {
    if (this.block.type === 'image') this.#buildImage(this.block, true);
    this.#database?.render();
  }

  #saveCaption(caption: HTMLElement): void {
    const value = caption.textContent ?? '';
    if (value !== (this.block.props.caption ?? '')) {
      this.#host.setImage(this.id, { caption: value });
    }
  }

  #buildImage(block: Block, refresh = false): void {
    if (!this.#image) return;
    const src = this.#host.mediaUrl(block.props.src, 'image');
    if (refresh && this.#caption) {
      if (src !== null) {
        const img = this.#image.firstElementChild as HTMLImageElement;
        if (img.getAttribute('src') !== src) {
          img.alt = block.props.alt ?? '';
          img.src = src;
        }
        return;
      }
      this.#saveCaption(this.#caption);
    }
    this.#image.replaceChildren();
    this.#caption = null;
    if (src === null) {
      const wrap = el('div', 'nb-image-placeholder');
      wrap.contentEditable = 'false';
      const row = el('div', 'nb-image-placeholder-row');
      const input = el('input', 'nb-image-input');
      input.type = 'url';
      input.placeholder = this.#host.t('Paste an image URL…');
      input.setAttribute('aria-label', this.#host.t('Image URL'));
      const button = el('button', 'nb-link-apply');
      button.type = 'button';
      button.textContent = this.#host.t('Add image');
      const commit = (): void => {
        const value = input.value.trim();
        if (!value) return;
        this.#host.setImage(this.id, { src: value });
      };
      button.addEventListener('click', event => {
        event.preventDefault();
        commit();
      });
      input.addEventListener('keydown', event => {
        if (imeKey(event)) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      });
      input.addEventListener('mousedown', event => event.stopPropagation());
      row.append(input, button);
      const hint = el('div', 'nb-image-hint');
      hint.textContent = this.#host.t('Use a direct image link (https://…/photo.jpg).');
      wrap.append(row, hint);
      this.#image.append(wrap);
      return;
    }

    const img = el('img', 'nb-image');
    img.src = src;
    img.alt = block.props.alt ?? '';
    img.loading = 'lazy';
    img.draggable = false;
    img.contentEditable = 'false';
    img.addEventListener(
      'error',
      () => {
        img.alt = this.#host.t('Image failed to load');
      }
    );

    const caption = el('div', 'nb-caption');
    caption.contentEditable = this.#host.readonly ? 'false' : 'true';
    caption.tabIndex = this.#host.readonly ? -1 : 0;
    caption.dataset.placeholder = this.#host.t('Write a caption…');
    caption.spellcheck = true;
    caption.textContent = block.props.caption ?? '';
    caption.addEventListener('blur', () => this.#saveCaption(caption));
    caption.addEventListener('keydown', event => {
      if (imeKey(event)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        caption.blur();
      }
    });
    caption.addEventListener('paste', event => {
      event.preventDefault();
      const text = event.clipboardData?.getData('text/plain') ?? '';
      document.execCommand('insertText', false, text.replace(/\r?\n/gu, ' '));
    });
    this.#caption = caption;
    this.#image.append(img, caption);
  }

  get textElement(): HTMLElement | null {
    return this.#text;
  }

  setPlaceholder(value: string): void {
    if (this.#text && (this.#text.dataset.placeholder ?? '') !== value) {
      this.#text.dataset.placeholder = value;
    }
  }

  focusFirstCell(): void {
    this.deferredView?.element.focus();
    this.#table?.focusFirstCell();
    this.#database?.focusFirstCell();
  }

  focusImageInput(): void {
    const input = this.#image?.querySelector<HTMLInputElement>('input.nb-image-input');
    input?.focus();
  }

  focusImageCaption(): void {
    this.#caption?.focus();
  }

  setReadonly(readonly: boolean): void {
    this.renderCustomBlock();
    this.#table?.setReadonly(readonly);
    if (this.#codeLang) this.#codeLang.disabled = readonly;
    if (this.#toneSelect) this.#toneSelect.disabled = readonly;
    if (this.#caption) {
      this.#caption.contentEditable = readonly ? 'false' : 'true';
      this.#caption.tabIndex = readonly ? -1 : 0;
    }
    this.#database?.setReadonly(readonly);
    if (this.#childViews) for (const view of this.#childViews.values()) view.setReadonly(readonly);
  }

  caretOffset(): number {
    const text = this.#text;
    if (!text) return 0;
    const range = selectionRange(this.element.getRootNode() as ShadowRoot);
    if (!range || !text.contains(range.startContainer)) return 0;
    return domPointToOffset(text, range.startContainer, range.startOffset);
  }

  destroy(evicted = false): void {
    this.#disposeCustom();
    this.deferredView?.dispose();
    this.deferredView = null;
    if (evicted && this.#database) this.display.databases.set(this.id, this.#database.localState);
    this.#database?.destroy();
    this.#database = null;
    this.#table?.destroy();
    this.#table = null;
    this.#childViews?.destroy(evicted);
    this.#host.unregisterView(this.id);
    this.element.remove();
  }
}

import {
  type EditorBase,
  rebindScrollParent,
  type ImageUploadHandler,
  type MentionProvider,
  type NobitaOptions,
  type NobitaTheme,
  type PageProvider,
} from './editor.js';
import { blocksToMarkdown, docToJSON, parseDoc, type Doc, type EditorSelection, type PageInfo } from '@nobita/core';

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

export interface NobitaChangeDetail {
  doc: Doc;
  source: string;
}

export interface NobitaPageOpenDetail {
  pageId: string;
}

/**
 * Shared custom element lifecycle. The entry point supplies the editor factory.
 * Attributes: `readonly`, `theme` (light|dark|auto), `placeholder`,
 * `min-height`. Set the document with the `doc` property or `value` JSON.
 */
export class EditorHost<Editor extends EditorBase> extends Base {
  static observedAttributes = ['readonly', 'theme', 'placeholder', 'min-height', 'doc'];

  #editor: Editor | null = null;
  #lastDoc: Doc | null = null;
  #mentionProvider: MentionProvider | undefined;
  #pageProvider: PageProvider | undefined;
  #uploadImage: ImageUploadHandler | undefined;
  /** Set before connecting the element. */
  virtualize?: NobitaOptions['virtualize'];
  dictionary?: NobitaOptions['dictionary'];
  databaseProvider?: NobitaOptions['databaseProvider'];
  resolveDatabase?: NobitaOptions['resolveDatabase'];
  #collaboration: NobitaOptions['collaboration'];
  get collaboration(){return this.#collaboration;}
  set collaboration(adapter:NobitaOptions['collaboration']) {
    if(adapter===this.#collaboration)return;
    this.#collaboration=adapter;
    this.#editor?.setCollaboration(adapter??null);
  }
  #onRelationSync: NobitaOptions['onRelationSync'];
  #sanitizeMediaUrl: NobitaOptions['sanitizeMediaUrl'];
  #onBlockedMediaUrl: NobitaOptions['onBlockedMediaUrl'];
  get sanitizeMediaUrl() { return this.#sanitizeMediaUrl; }
  set sanitizeMediaUrl(value: NobitaOptions['sanitizeMediaUrl']) {
    this.#sanitizeMediaUrl = value;
    this.#editor?.setMediaUrlSanitizer(value);
  }
  get onBlockedMediaUrl() { return this.#onBlockedMediaUrl; }
  set onBlockedMediaUrl(value: NobitaOptions['onBlockedMediaUrl']) {
    this.#onBlockedMediaUrl = value;
    this.#editor?.setMediaUrlBlockedHandler(value);
  }
  get onRelationSync() { return this.#onRelationSync; }
  set onRelationSync(callback: NobitaOptions['onRelationSync']) {
    this.#onRelationSync = callback;
    this.#editor?.setRelationSync(callback);
  }
  #onOpenPage: ((pageId: string) => void) | undefined;
  #resolvePage: ((pageId: string) => PageInfo | null) | undefined;

  #mount: (host: HTMLElement, options: NobitaOptions) => Editor;

  constructor(mount: (host: HTMLElement, options: NobitaOptions) => Editor) {
    super();
    this.#mount = mount;
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback(): void {
    if (this.#editor) {
      this.connectedMoveCallback();
      return;
    }
    const doc = this.#lastDoc ?? this.getAttribute('doc') ?? undefined;
    this.#editor = this.#mount(this, {
      ...(doc === undefined ? {} : { doc }),
      ...(this.virtualize !== undefined && { virtualize: this.virtualize }),
      ...(this.dictionary && { dictionary: this.dictionary }),
      readonly: this.hasAttribute('readonly'),
      theme: (this.getAttribute('theme') as NobitaTheme | null) ?? 'light',
      ...(this.hasAttribute('placeholder')
        ? { placeholder: this.getAttribute('placeholder') as string }
        : {}),
      onChange: (nextDoc, meta) => {
        this.#lastDoc = nextDoc;
        this.dispatchEvent(
          new CustomEvent<NobitaChangeDetail>('nobita-change', {
            detail: { doc: nextDoc, source: meta.source },
            bubbles: true,
            composed: true,
          })
        );
      },
      onSelectionChange: (selection: EditorSelection | null) => {
        this.dispatchEvent(
          new CustomEvent<{ selection: EditorSelection | null }>('nobita-selection', {
            detail: { selection },
            bubbles: true,
            composed: true,
          })
        );
      },
      ...(this.#mentionProvider ? { mentionProvider: this.#mentionProvider } : {}),
      ...(this.#pageProvider ? { pageProvider: this.#pageProvider } : {}),
      ...(this.#uploadImage ? { uploadImage: this.#uploadImage } : {}),
      onOpenPage: pageId => {
        this.#onOpenPage?.(pageId);
        this.dispatchEvent(
          new CustomEvent<NobitaPageOpenDetail>('nobita-page-open', {
            detail: { pageId },
            bubbles: true,
            composed: true,
          })
        );
      },
      databaseProvider: query => this.databaseProvider?.(query) ?? [],
      resolveDatabase: (id,page) => this.resolveDatabase?.(id,page),
      onRelationSync: this.onRelationSync,
      ...(this.#sanitizeMediaUrl && { sanitizeMediaUrl: this.#sanitizeMediaUrl }),
      ...(this.#onBlockedMediaUrl && { onBlockedMediaUrl: this.#onBlockedMediaUrl }),
      ...(this.collaboration && {collaboration:this.collaboration}),
      resolvePage: pageId => this.#resolvePage?.(pageId) ?? null,
    });
    this.#applyMinHeight();
    const editor = this.#editor;
    const ready = () => {
      if (editor === this.#editor) this.dispatchEvent(new CustomEvent('nobita-ready', { bubbles: true, composed: true }));
    };
    if (this.collaboration) void editor.collaborationReady.then(ready);
    else ready();
  }

  connectedMoveCallback(): void {
    this.#editor?.[rebindScrollParent]();
  }

  disconnectedCallback(): void {
    const editor = this.#editor;
    if (!editor) return;
    // Ordinary DOM moves disconnect and reconnect in the same turn.
    queueMicrotask(() => {
      if (this.isConnected || this.#editor !== editor) return;
      this.#lastDoc = editor.getDoc();
      editor.destroy();
      this.#editor = null;
    });
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null): void {
    if (!this.#editor) {
      if (name === 'doc' && value !== null) this.doc = value;
      return;
    }
    switch (name) {
      case 'readonly':
        this.#editor.setReadonly(value !== null);
        break;
      case 'theme':
        this.#editor.setTheme((value as NobitaTheme | null) ?? 'light');
        break;
      case 'placeholder':
        this.#editor.setPlaceholder(value ?? undefined);
        break;
      case 'min-height':
        this.#applyMinHeight();
        break;
      case 'doc':
        if (value !== null) this.#editor.setDoc(value);
        break;
      default:
        break;
    }
  }

  get editor(): Editor | null {
    return this.#editor;
  }

  get doc(): Doc | null {
    return this.#editor?.getDoc() ?? this.#lastDoc;
  }

  set doc(value: Doc | string) {
    // Controlled hosts can pass the exact document from nobita-change back to us.
    if (this.#editor && value === this.#editor.doc) return;
    if (this.#editor) this.#editor.setDoc(value);
    else this.#lastDoc = typeof value === 'string' ? parseDoc(value) : value;
  }

  get mentionProvider(): MentionProvider | undefined {
    return this.#mentionProvider;
  }

  set mentionProvider(value: MentionProvider | undefined) {
    this.#mentionProvider = value;
    this.#editor?.setMentionProvider(value);
  }

  get pageProvider(): PageProvider | undefined {
    return this.#pageProvider;
  }

  set pageProvider(value: PageProvider | undefined) {
    this.#pageProvider = value;
    this.#editor?.setPageProvider(value);
  }

  get uploadImage(): ImageUploadHandler | undefined {
    return this.#uploadImage;
  }

  set uploadImage(value: ImageUploadHandler | undefined) {
    this.#uploadImage = value;
    this.#editor?.setUploadImage(value);
  }

  get onOpenPage(): ((pageId: string) => void) | undefined {
    return this.#onOpenPage;
  }

  set onOpenPage(value: ((pageId: string) => void) | undefined) {
    this.#onOpenPage = value;
  }

  get resolvePage(): ((pageId: string) => PageInfo | null) | undefined {
    return this.#resolvePage;
  }

  set resolvePage(value: ((pageId: string) => PageInfo | null) | undefined) {
    this.#resolvePage = value;
    this.#editor?.refreshPageLinks();
  }

  get value(): string {
    return this.getJSON();
  }

  set value(json: string) {
    this.doc = json;
  }

  get markdown(): string {
    return this.getMarkdown();
  }

  override focus(options?: FocusOptions): void {
    void options;
    this.#editor?.focus();
  }

  undo(): boolean {
    return this.#editor?.undo() ?? false;
  }

  redo(): boolean {
    return this.#editor?.redo() ?? false;
  }

  getMarkdown(): string {
    if (this.#editor) return this.#editor.getMarkdown();
    return this.#lastDoc ? blocksToMarkdown(this.#lastDoc, {
      resolveDatabase: (id, page) => this.resolveDatabase?.(id, page),
    }) : '';
  }

  getJSON(): string {
    const doc = this.doc;
    return doc ? docToJSON(doc) : '';
  }

  insertPageLink(page: PageInfo, options: { afterBlockId?: string } = {}): string | null {
    return this.#editor?.insertPageLink(page, options) ?? null;
  }

  insertInlinePageLink(page: PageInfo): boolean {
    return this.#editor?.insertInlinePageLink(page) ?? false;
  }

  refreshPageLinks(): void {
    this.#editor?.refreshPageLinks();
  }

  getSelectedBlockIds(): string[] {
    return this.#editor?.getSelectedBlockIds() ?? [];
  }

  selectBlocks(ids: readonly string[]): void {
    this.#editor?.selectBlocks(ids);
  }

  clearBlockSelection(): void {
    this.#editor?.clearBlockSelection();
  }

  setReadonly(readonly: boolean): void {
    if (readonly) this.setAttribute('readonly', '');
    else this.removeAttribute('readonly');
  }

  setTheme(theme: NobitaTheme): void {
    this.setAttribute('theme', theme);
  }

  #applyMinHeight(): void {
    const minHeight = this.getAttribute('min-height');
    if (minHeight) this.style.setProperty('--nb-min-height', minHeight);
    else this.style.removeProperty('--nb-min-height');
  }
}

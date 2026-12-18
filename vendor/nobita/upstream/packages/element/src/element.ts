import { EditorBase, type NobitaOptions, type NobitaTheme } from './editor.js';
import { EditorHost } from './element-host.js';
export type { NobitaChangeDetail, NobitaPageOpenDetail } from './element-host.js';
import { styles } from './styles.js';
import { styleInstaller } from './install-styles.js';
import { DatabaseView } from './database-view.js';
import { SimpleTableView } from './table-view.js';

const installStyles = styleInstaller(styles);

export class NobitaEditor extends EditorBase {
  constructor(host: HTMLElement, options: NobitaOptions = {}) {
    super(host, options, { table: SimpleTableView, database: DatabaseView }, installStyles);
  }
}

export class NobitaEditorElement extends EditorHost<NobitaEditor> {
  constructor() {
    super(createEditor);
  }
}

export function defineNobitaEditor(tagName = 'nobita-editor'): void {
  if (typeof customElements === 'undefined') return;
  if (customElements.get(tagName)) return;
  customElements.define(tagName, NobitaEditorElement);
}

export function createEditor(container: HTMLElement, options: NobitaOptions = {}): NobitaEditor {
  return new NobitaEditor(container, options);
}

export type { NobitaOptions, NobitaTheme };

import { EditorHost } from './element-host.js';
import {
  type Block, DatabaseEvalContext, databaseCellDisplay, databaseView, databaseVisibleColumns,
  groupedDatabaseRows, tableCellText, tableSpanAt,
} from '@nobita/core';
import type { BlockHost } from './bridge.js';
import type { DeferredRenderers } from './block-view.js';
import { styleInstaller } from './install-styles.js';
import { styles } from './base-styles.js';
import { el } from './dom.js';
import { EditorBase, type NobitaOptions } from './editor.js';

export type { CustomBlockRenderer } from './block-view.js';
export type { NobitaExtension, NobitaExtensionHost, SlashBlockCommand } from './editor.js';
export type { NobitaDictionary } from './dictionary.js';
export type { EditorBase as NobitaEditor, MentionItem, MentionProvider, NobitaOptions } from './editor.js';

// beforeprint cannot await import(). Use the saved view and text-only cells.
function printBlock(block: Block, host: BlockHost): HTMLElement {
  const output = el('table');
  output.contentEditable = 'false';
  output.style.width = '100%';
  output.style.tableLayout = 'fixed';
  output.style.overflowWrap = 'anywhere';
  output.style.whiteSpace = 'pre-wrap';
  const { table, database } = block.props;
  if (block.type === 'table' && table) {
    for (const [r, row] of table.rows.entries()) {
      const tr = output.insertRow();
      for (const [c, column] of table.columns.entries()) {
        const span = tableSpanAt(table, r, c);
        if (span && (span.rowStart !== r || span.columnStart !== c)) continue;
        const td = tr.insertCell();
        td.textContent = tableCellText(row, column.id);
        if (span) {
          td.rowSpan = span.rowEnd - r + 1;
          td.colSpan = span.columnEnd - c + 1;
        }
      }
    }
  } else if (database) {
    const view = databaseView(database);
    const columns = databaseVisibleColumns(database, view);
    if (database.title) output.createCaption().textContent = database.title;
    const header = output.createTHead().insertRow();
    for (const column of columns) header.append(el('th', '', column.name));
    const context = new DatabaseEvalContext((id, page) => host.resolveDatabase(id, page));
    const body = output.createTBody();
    for (const group of groupedDatabaseRows(database, view, context)) {
      if (group.hidden || group.collapsed) continue;
      for (const row of group.rows) {
        const tr = body.insertRow();
        for (const column of columns) {
          const text = databaseCellDisplay(row.cells[column.id], column.type);
          tr.insertCell().textContent = column.type === 'image' && text
            ? host.t('{name}: image', column.name) : text;
        }
      }
    }
  }
  return output;
}

// Each live placeholder waits for the next successful import of its own kind.
const waiting = { table: new Set<() => void>(), database: new Set<() => void>() };
const installBase = styleInstaller(styles);
const sheets: Partial<Record<'table' | 'database', typeof installBase>> = {};
const renderers: DeferredRenderers = {
  print(views, enabled) {
    // Include nested and already-mounted views, even if their block didn't change.
    for (const view of views.values()) view.deferredView?.print(enabled);
  },
  load(kind, host, view, printing, ready) {
    const { t } = host;
    const placeholder = el('div', 'nb-custom');
    const status = el('div');
    status.setAttribute('role', 'status');
    placeholder.append(status);
    placeholder.contentEditable = 'false';
    placeholder.tabIndex = -1;
    let started = false;
    const retry = el('button', '', t('Retry'));
    retry.type = 'button';
    const mount = () => {
      if (printing) return;
      const focused = placeholder.matches(':focus-within');
      ready();
      if (focused) host.focusBlock(view.id);
    };
    waiting[kind].add(mount);
    const load = async () => {
      started = true;
      if (retry.matches(':focus')) placeholder.focus();
      status.textContent = t(kind === 'table' ? 'Loading table…' : 'Loading database…');
      try {
        if (kind === 'table') {
          const module = await import('./table-view.js');
          sheets.table ??= styleInstaller(module.styles);
          renderers.table = module.SimpleTableView;
        } else {
          const module = await import('./database-view.js');
          sheets.database ??= styleInstaller(module.styles);
          renderers.database = module.DatabaseView;
        }
      } catch {
        status.textContent = t(kind === 'table' ? 'Could not load table.' : 'Could not load database.');
        status.append(' ', retry);
        return;
      }
      for (const show of waiting[kind]) show();
    };
    retry.addEventListener('click', load);
    if (!printing) void load();
    return {
      element: placeholder,
      dispose: () => waiting[kind].delete(mount),
      print(enabled) {
        printing = enabled;
        if (enabled) {
          placeholder.replaceChildren(printBlock(view.block, host));
        } else if (renderers[kind]) {
          ready();
        } else {
          // Keep a pending request or failed retry intact. Only start a new
          // download if a print-only block remains in the viewport.
          placeholder.replaceChildren(status);
          if (!started) void load();
        }
      },
    };
  },
};

/** Mount without registering a custom element. Load rich block UIs on first render. */
export function createEditor(container: HTMLElement, options: NobitaOptions = {}): EditorBase {
  // Imports are shared; install a feature sheet just once per shadow root.
  const pending = new Set(['table', 'database']);
  let ensure: (kind: 'table' | 'database') => void;
  return new EditorBase(container, options, {
    print: renderers.print,
    load: renderers.load,
    get table() { ensure('table'); return renderers.table; },
    get database() { ensure('database'); return renderers.database; },
  }, (root, signal) => {
    installBase(root, signal);
    ensure = kind => {
      const install = sheets[kind];
      if (install && pending.delete(kind)) install(root, signal);
    };
  });
}

/** For adapters that need an element. Importing lite does not register a tag. */
export class NobitaLiteEditorElement extends EditorHost<EditorBase> {
  constructor() {
    super(createEditor);
  }
}

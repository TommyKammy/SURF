import {
  databaseTitleColumn,
  databaseViewColumnStates,
  databaseViews,
  databaseVisibleColumns,
  filteredDatabaseRows,
  groupFilteredDatabaseRows,
  searchDatabaseRows,
  type DatabaseColumn,
  type DatabaseData,
  type DatabaseRow,
  type DatabaseView as DatabaseViewConfig,
  type DatabaseViewColumn,
} from '@nobita/core';
import type { Translate } from './dictionary.js';

type View = DatabaseViewConfig & { id: string; name: string };
type Overrides = ReadonlyMap<string, { hide?: boolean; collapsed?: boolean }>;

/** Cached projections for one document snapshot, search and local view state.
 * No DOM references. Group visibility overrides are local to readonly views.
 */
export class DatabaseQuery {
  readonly views: View[];
  readonly activeView: View;
  #rowsByViewId = new Map<string, { filtered: DatabaseRow[]; matched: DatabaseRow[] }>();
  #groupsByViewId = new Map<string, ReturnType<typeof groupFilteredDatabaseRows>>();
  #statesByViewId = new Map<string, ReturnType<typeof databaseViewColumnStates>>();

  constructor(
    readonly data: DatabaseData,
    readonly searchQuery: string,
    readonly readonlyActiveViewId: string | null,
    readonly overrides: Overrides | null,
    private t: Translate
  ) {
    const views = databaseViews(data).map((view, index) => ({
      ...view,
      id: view.id ?? (index === 0 ? 'view-default' : `view-${index}`),
      name: view.name ?? (view.type === 'board' ? 'Board' : 'Table'),
      filters: view.filters ?? [],
    }));
    this.views = views;
    this.activeView =
      (readonlyActiveViewId !== null
        ? views.find(view => view.id === readonlyActiveViewId)
        : undefined) ??
      views.find(view => view.id === data.activeViewId) ??
      views[0]!;
  }

  viewColumns(view: DatabaseViewConfig = this.activeView): DatabaseViewColumn[] {
    return this.columnStates(view).map(item => {
      const column: DatabaseViewColumn = { id: item.column.id, width: item.width };
      if (item.hide) column.hide = true;
      if (item.stat) column.stat = item.stat;
      return column;
    });
  }

  viewsWithColumn(
    columnId: string,
    anchorId: string | null,
    after: boolean,
    width = 180,
    copyFromId?: string
  ): DatabaseViewConfig[] {
    return this.views.map(view => {
      const columns = this.viewColumns(view);
      if (columns.some(column => column.id === columnId)) return view;
      let index = anchorId
        ? columns.findIndex(column => column.id === anchorId)
        : columns.length;
      if (index < 0) index = columns.length;
      else if (after) index += 1;
      const template = copyFromId
        ? columns.find(column => column.id === copyFromId)
        : undefined;
      columns.splice(index, 0, {
        ...(template ?? { id: columnId, width }),
        id: columnId,
      });
      return { ...view, columns };
    });
  }

  columnStates(
    view: DatabaseViewConfig = this.activeView
  ): ReturnType<typeof databaseViewColumnStates> {
    const key = view.id ?? '';
    const cached = this.#statesByViewId.get(key);
    if (cached) return cached;
    const result = databaseViewColumnStates(this.data, view);
    this.#statesByViewId.set(key, result);
    return result;
  }

  visibleColumns(view: DatabaseViewConfig = this.activeView): DatabaseColumn[] {
    return databaseVisibleColumns(this.data, view);
  }

  titleColumn(view: DatabaseViewConfig = this.activeView): DatabaseColumn | undefined {
    return databaseTitleColumn(this.data, view);
  }

  #queryRows(view: DatabaseViewConfig) {
    const key = view.id ?? '';
    const cached = this.#rowsByViewId.get(key);
    if (cached) return cached;
    const filtered = filteredDatabaseRows(this.data, view);
    const matched =
      this.searchQuery.trim().length > 0
        ? searchDatabaseRows(this.data, filtered, this.searchQuery)
        : filtered;
    const result = { filtered, matched };
    this.#rowsByViewId.set(key, result);
    return result;
  }

  rowsFor(view: DatabaseViewConfig = this.activeView): DatabaseRow[] {
    return this.#queryRows(view).matched;
  }

  groupsFor(
    view: DatabaseViewConfig = this.activeView
  ): ReturnType<typeof groupFilteredDatabaseRows> {
    const key = view.id ?? '';
    const cached = this.#groupsByViewId.get(key);
    if (cached) return cached;
    const { filtered, matched } = this.#queryRows(view);
    const allowed = matched !== filtered
      ? new Set(matched.map(row => row.id))
      : null;
    const hasOverrides = this.overrides?.size;
    const baseGroups = groupFilteredDatabaseRows(this.data, view, filtered);
    const groupedColumn = this.data.columns.find(column => column.id === view.groupBy);
    for (const group of baseGroups) {
      if (!groupedColumn || groupedColumn.type === 'checkbox' || !group.key) {
        group.label = this.t(group.label);
      }
    }
    const groups =
      allowed || hasOverrides
        ? baseGroups.map(group => {
            const override = hasOverrides
              ? this.overrides!.get(group.key)
              : undefined;
            return {
              ...group,
              ...(override?.hide !== undefined ? { hidden: override.hide } : {}),
              ...(override?.collapsed !== undefined
                ? { collapsed: override.collapsed }
                : {}),
              ...(allowed
                ? { rows: group.rows.filter(row => allowed.has(row.id)) }
                : {}),
            };
          })
        : baseGroups;
    const result = view.hideEmptyGroups
      ? groups.filter(group => group.rows.length > 0)
      : groups;
    this.#groupsByViewId.set(key, result);
    return result;
  }

  visibleKeyFor(view: DatabaseViewConfig = this.activeView): string {
    if (view.type === 'board' || view.groupBy) {
      return this.groupsFor(view)
        .map(group => `${group.key}:${group.rows.map(row => row.id).join(',')}`)
        .join('\u0001');
    }
    return this.rowsFor(view).map(row => row.id).join('\u0001');
  }
}

/** Structural changes require rebuilding controls even if row IDs stay stable. */
export function databaseStructureKey(data: DatabaseData, readonly: boolean): string {
  const views = data.views ?? (data.view ? [data.view] : []);
  return JSON.stringify({
    readonly,
    variant: data.variant,
    columns: data.columns.map(column => [
      column.id,
      column.name,
      column.type,
      column.options?.join('\u0001') ?? '',
      column.data ?? null,
    ]),
    rows: data.rows.map(row => row.id),
    activeViewId: data.activeViewId ?? null,
    titleColumnId: data.titleColumnId ?? null,
    views: views.map(view => ({
      id: view.id ?? null,
      name: view.name ?? null,
      type: view.type,
      filter: view.filter ?? null,
      filters: view.filters,
      filterMode: view.filterMode ?? 'and',
      groupBy: view.groupBy ?? null,
      groupProperties: view.groupProperties ?? [],
      hideEmptyGroups: view.hideEmptyGroups === true,
      sorts: view.sorts ?? (view.sort ? [view.sort] : []),
      columns: view.columns ?? [],
      hiddenColumns: view.hiddenColumns ?? [],
      stats: view.stats ?? {},
      header: view.header ?? null,
      coverColumnId: view.coverColumnId ?? null,
    })),
    sort: data.sort ?? null,
  });
}

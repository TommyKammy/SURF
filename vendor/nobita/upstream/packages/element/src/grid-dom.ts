// Shared by table and database views. Keep database-only UI out of the table chunk.
import { normalizeRuns, plainText } from '@nobita/core';
import type { BooleanMarkKey, InlineRun, PageInfo } from '@nobita/core';
import { btn } from './button.js';
import type { IconName } from './icons.js';
import { readRunsFromDom, renderInlineRuns } from './inline-dom.js';
export { el, selectionOffsets, setSelectionOffsets } from './dom.js';
export { btn };

export const TAG_TO_MARK: Record<string, BooleanMarkKey> = {
  strong: 'bold',
  em: 'italic',
  u: 'underline',
  s: 'strike',
  code: 'code',
};

/** Create an icon-only button with matching title and aria-label. */
export function iconBtn(
  className: string,
  iconName: IconName,
  label: string,
  options: { title?: string; disabled?: boolean; dataset?: Record<string, string> } = {}
): HTMLButtonElement {
  return btn(className, {
    ...options,
    icon: iconName,
    title: options.title ?? label,
    ariaLabel: label,
  });
}

export const cellKey = (rowId: string, columnId: string): string =>
  `${rowId}\u0000${columnId}`;

export function isComposingKey(
  event: KeyboardEvent,
  composingTargets: WeakSet<HTMLElement>,
  target?: HTMLElement | null
): boolean {
  return (
    event.isComposing ||
    event.keyCode === 229 ||
    Boolean(target && composingTargets.has(target))
  );
}

export function shortcutTag(event: KeyboardEvent): string | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  const key = event.key.toLowerCase();
  if (key === 'b') return 'strong';
  if (key === 'i') return 'em';
  if (key === 'u') return 'u';
  if (key === 'e') return 'code';
  if (key === 's' && event.shiftKey) return 's';
  return null;
}

export function runsSignature(runs: readonly InlineRun[] | undefined): string {
  return JSON.stringify(runs ?? []);
}

export function readCellRuns(element: HTMLElement): InlineRun[] {
  return normalizeRuns(
    readRunsFromDom(element).map(run => ({
      ...run,
      text: run.text.replace(/\r?\n/gu, ' '),
      ...(run.marks ? { marks: { ...run.marks } } : {}),
    }))
  );
}

export function isMultilineRichText(target: HTMLElement): boolean {
  return target.classList.contains('nb-db-page-text') || target.dataset.multiline === 'true';
}

export function readRichTextRuns(target: HTMLElement): InlineRun[] {
  return isMultilineRichText(target)
    ? normalizeRuns(readRunsFromDom(target))
    : readCellRuns(target);
}

export function renderRichTextRuns(
  target: HTMLElement,
  runs: readonly InlineRun[],
  resolvePage?: (pageId: string) => PageInfo | null
): void {
  if (isMultilineRichText(target)) {
    if (runs.length > 0) renderInlineRuns(target, runs, resolvePage);
    else target.replaceChildren();
    return;
  }
  if (runs.some(run => run.marks)) renderInlineRuns(target, runs, resolvePage);
  else target.textContent = plainText(runs);
}

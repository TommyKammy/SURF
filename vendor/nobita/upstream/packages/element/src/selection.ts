import {
  duplicateBlockTree,
  flattenBlocks,
  normalizeRuns,
  removeBlocks,
  runsLength,
  sliceRuns,
  updateBlock,
} from '@nobita/core';
import type { Block, Doc, EditorSelection, Point } from '@nobita/core';

export interface BlockRange {
  flat: Block[];
  start: Point;
  end: Point;
  startIndex: number;
  endIndex: number;
}

/** Resolve both endpoints once and return them in document order. */
export function blockRange(
  blocks: readonly Block[],
  { anchor, focus }: EditorSelection
): BlockRange | null {
  const flat = flattenBlocks(blocks);
  const a = flat.findIndex(block => block.id === anchor.blockId);
  const b = anchor.blockId === focus.blockId ? a : flat.findIndex(block => block.id === focus.blockId);
  if (a < 0 || b < 0) return null;
  return a < b || (a === b && anchor.offset <= focus.offset)
    ? { flat, start: anchor, end: focus, startIndex: a, endIndex: b }
    : { flat, start: focus, end: anchor, startIndex: b, endIndex: a };
}

export function replaceBlockText(doc: Doc, blockId: string, runs: Block['text']): Doc {
  return updateBlock(doc, blockId, block => block.text === runs ? block : { ...block, text: runs });
}

/** Delete one continuous range, keeping unselected subtrees in document order. */
export function applyDeletion(doc: Doc, selection: EditorSelection): { doc: Doc; caret: Point | null } {
  const range = blockRange(doc.blocks, selection);
  if (!range) return { doc, caret: null };
  const { flat, start, end, startIndex, endIndex } = range;
  const startBlock = flat[startIndex]!;
  const endBlock = flat[endIndex]!;
  const text = normalizeRuns([
    ...sliceRuns(startBlock.text, 0, start.offset),
    ...sliceRuns(endBlock.text, end.offset, runsLength(endBlock.text)),
  ]);
  const caret = { blockId: start.blockId, offset: Math.min(start.offset, runsLength(text)) };
  if (startIndex === endIndex) return { doc: replaceBlockText(doc, start.blockId, text), caret };
  const removed = new Set(flat.slice(startIndex + 1, endIndex + 1).map(block => block.id));
  // Only the end block and its removed ancestors can have surviving children.
  // Collect them inside out, before any later siblings still under the start.
  const retained: Block[] = [];
  for (let i = endIndex; i > startIndex; i--) {
    for (const child of flat[i]!.children) {
      if (!removed.has(child.id)) retained.push(child);
    }
  }
  const next = updateBlock(removeBlocks(doc, removed).doc, start.blockId, block => ({
    ...block, text, children: [...retained, ...block.children],
  }));
  return { doc: next, caret };
}

/** Slice a selection into clipboard-ready blocks, keeping partial first/last runs. */
export function selectionBlocks(
  blocks: readonly Block[],
  selection: EditorSelection
): Block[] {
  const range = blockRange(blocks, selection);
  if (!range) return [];
  const { flat, start, end, startIndex, endIndex } = range;
  const selected = new Set(flat.slice(startIndex, endIndex + 1));
  // Parents precede descendants. Consume each selected subtree once, skipping unrelated branches.
  const visit = (block: Block): Block => {
    selected.delete(block);
    const children = block.children.filter(child => selected.has(child)).map(visit);
    const from = block.id === start.blockId ? start.offset : 0;
    const to = block.id === end.blockId ? end.offset : runsLength(block.text);
    return { ...block, text: sliceRuns(block.text, from, to), children };
  };
  const result: Block[] = [];
  for (const block of selected) result.push(duplicateBlockTree(visit(block)));
  return result;
}

export function isCollapsed(selection: EditorSelection): boolean {
  return (
    selection.anchor.blockId === selection.focus.blockId &&
    selection.anchor.offset === selection.focus.offset
  );
}

export function offsetInSelection(blockId: string, selection: EditorSelection): number {
  if (selection.focus.blockId === blockId) return selection.focus.offset;
  if (selection.anchor.blockId === blockId) return selection.anchor.offset;
  return 0;
}

export function selectionKey(selection: EditorSelection): string {
  return `${selection.anchor.blockId}:${selection.anchor.offset}:${selection.focus.blockId}:${selection.focus.offset}`;
}

export function caretSelection(point: Point): EditorSelection {
  return { anchor: point, focus: point };
}

export function visibleBlocks(blocks: readonly Block[], revealed: WeakSet<Block['props']>): Block[] {
  const out: Block[] = [];
  const visit = (list: readonly Block[]): void => {
    for (const block of list) {
      out.push(block);
      if (block.children.length && (!block.props.collapsed || revealed.has(block.props))) {
        visit(block.children);
      }
    }
  };
  visit(blocks);
  return out;
}

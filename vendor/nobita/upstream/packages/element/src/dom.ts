/** DOM ⇄ text-offset mapping shared by the inline editor and selection code. */

export function imeKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/** Return the zero-based child index of `node` among its siblings without allocating. */
export function childIndex(node: ChildNode): number {
  let index = 0;
  for (let prev = node.previousSibling; prev; prev = prev.previousSibling) {
    index += 1;
  }
  return index;
}

export function isTextNode(node: Node | null): node is Text {
  return node?.nodeType === Node.TEXT_NODE;
}

export const isBlockElement = (node: Node): boolean => {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const tag = (node as Element).tagName;
  return tag === 'DIV' || tag === 'P' || tag === 'LI';
};

export const stripZeroWidth = (text: string): string => text.replace(/\u200B|\uFEFF/gu, '');

function rawOffsetForCleanOffset(raw: string, cleanOffset: number): number {
  if (cleanOffset <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === '\u200B' || ch === '\uFEFF') continue;
    seen += 1;
    if (seen === cleanOffset) return i + 1;
  }
  return raw.length;
}

/**
 * Convert a DOM point inside `root` to an offset in the plain text produced by
 * `readRunsFromDom(root)`, accounting for block-generated newlines and stripped zero-width chars.
 */
export function domPointToRunsOffset(
  root: HTMLElement,
  node: Node,
  offset: number
): number {
  let total = 0;
  let endsWithNewline = false;
  let result = 0;
  let found = false;

  const addText = (text: string): void => {
    const clean = stripZeroWidth(text);
    if (!clean) return;
    total += clean.length;
    endsWithNewline = clean.endsWith('\n');
  };

  const addNewline = (): void => {
    total += 1;
    endsWithNewline = true;
  };

  const visit = (current: Node): void => {
    if (found) return;
    if (current.nodeType === Node.TEXT_NODE) {
      const data = (current as Text).data;
      if (current === node) {
        const clamped = Math.max(0, Math.min(offset, data.length));
        result = total + stripZeroWidth(data.slice(0, clamped)).length;
        found = true;
        return;
      }
      addText(data);
      return;
    }
    if (current.nodeType !== Node.ELEMENT_NODE) return;
    const element = current as Element;
    const atomicLenAttr =
      current !== root ? element.getAttribute('data-atomic-length') : null;
    if (atomicLenAttr !== null) {
      const len = Number(atomicLenAttr) || 0;
      if (current === node || current.contains(node)) {
        result = total + (offset > 0 ? len : 0);
        found = true;
        return;
      }
      total += len;
      if (len > 0) endsWithNewline = false;
      return;
    }
    if (element.tagName === 'BR') {
      if (current === node) {
        result = total;
        found = true;
        return;
      }
      addNewline();
      return;
    }
    if (current !== root && isBlockElement(element) && total > 0 && !endsWithNewline) {
      addNewline();
    }
    const isTarget = current === node;
    let index = 0;
    for (
      let child = element.firstChild;
      child && (!isTarget || index < offset);
      child = child.nextSibling, index += 1
    ) {
      if (current === root && child.nodeName === 'BR' && child === root.lastChild) {
        continue;
      }
      visit(child);
      if (found) return;
    }
    if (isTarget) {
      result = total;
      found = true;
    }
  };

  visit(root);
  return found ? result : total;
}

/**
 * Convert an offset in `readRunsFromDom(root)` plain text back to a DOM point inside `root`.
 */
export function runsOffsetToDomPoint(
  root: HTMLElement,
  offset: number
): { node: Node; offset: number } {
  const target = Math.max(0, offset);
  let total = 0;
  let endsWithNewline = false;
  let lastText: Text | null = null;

  const visit = (node: Node): { node: Node; offset: number } | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      const clean = stripZeroWidth(textNode.data);
      const end = total + clean.length;
      if (target <= end) {
        const localClean = Math.max(0, target - total);
        return {
          node: textNode,
          offset: rawOffsetForCleanOffset(textNode.data, localClean),
        };
      }
      total = end;
      if (clean.length > 0) endsWithNewline = clean.endsWith('\n');
      lastText = textNode;
      return null;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const element = node as Element;
    if (element.tagName === 'BR') {
      const parent = element.parentNode ?? root;
      const index = childIndex(element as ChildNode);
      if (target <= total) return { node: parent, offset: Math.max(0, index) };
      if (target <= total + 1) return { node: parent, offset: Math.max(0, index + 1) };
      total += 1;
      endsWithNewline = true;
      lastText = null;
      return null;
    }
    if (
      element !== root &&
      element.getAttribute('contenteditable') === 'false'
    ) {
      const atomicLenAttr = element.getAttribute('data-atomic-length');
      const length =
        atomicLenAttr !== null
          ? Number(atomicLenAttr) || 0
          : domPointToRunsOffset(
              element as HTMLElement,
              element,
              element.childNodes.length
            );
      const end = total + length;
      const parent = element.parentNode ?? root;
      const index = childIndex(element as ChildNode);
      if (target <= total) return { node: parent, offset: Math.max(0, index) };
      if (target <= end) return { node: parent, offset: Math.max(0, index + 1) };
      total = end;
      if (length > 0) endsWithNewline = false;
      lastText = null;
      return null;
    }
    if (element !== root && isBlockElement(element) && total > 0 && !endsWithNewline) {
      if (target <= total) {
        if (lastText) return { node: lastText, offset: lastText.data.length };
        const parent = element.parentNode ?? root;
        const index = childIndex(element as ChildNode);
        return { node: parent, offset: Math.max(0, index) };
      }
      total += 1;
      endsWithNewline = true;
      lastText = null;
    }
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (element === root && child.nodeName === 'BR' && child === root.lastChild) {
        continue;
      }
      const point = visit(child);
      if (point) return point;
    }
    if (
      element !== root &&
      isBlockElement(element) &&
      target <= total &&
      element.childNodes.length === 0
    ) {
      return { node: element, offset: 0 };
    }
    return null;
  };

  const point = visit(root);
  if (point) return point;
  const last = lastText as Text | null;
  if (last) return { node: last, offset: last.data.length };
  if (root.lastChild?.nodeName === 'BR' && target <= total) {
    return { node: root, offset: Math.max(0, root.childNodes.length - 1) };
  }
  return { node: root, offset: root.childNodes.length };
}

export { domPointToRunsOffset as domPointToOffset, runsOffsetToDomPoint as offsetToDomPoint };

/**
 * Return the selection that actually belongs to the editor. Chromium exposes
 * shadow-tree selections through ShadowRoot#getSelection; the document-level
 * selection can otherwise report a stale caret on the host page.
 */
export function nativeSelection(root: ShadowRoot): Selection | null {
  const shadow = root as ShadowRoot & { getSelection?: () => Selection | null };
  if (typeof shadow.getSelection === 'function') {
    const local = shadow.getSelection();
    if (local && local.rangeCount > 0) return local;
  }
  return root.ownerDocument.getSelection();
}

function composedRange(root: ShadowRoot, selection: Selection): StaticRange | undefined {
  // Older WebKit accepts the roots as positional arguments.
  for (const options of [{ shadowRoots: [root] }, root]) {
    try {
      const range = selection.getComposedRanges?.(options as GetComposedRangesOptions)[0];
      if (range && root.contains(range.startContainer) && root.contains(range.endContainer)) return range;
    } catch {
      // Try the other signature.
    }
  }
}

export function selectionEndpoints(root: ShadowRoot): {
  anchorNode: Node;
  anchorOffset: number;
  focusNode: Node;
  focusOffset: number;
} | null {
  const selection = nativeSelection(root);
  if (!selection) return null;
  const { anchorNode, focusNode } = selection;
  if (anchorNode && focusNode && root.contains(anchorNode) && root.contains(focusNode)) {
    return selection as Selection & { anchorNode: Node; focusNode: Node };
  }
  const range = composedRange(root, selection);
  if (!range) return null;
  const { startContainer, startOffset, endContainer, endOffset } = range;
  return selection.direction === 'backward'
    ? { anchorNode: endContainer, anchorOffset: endOffset, focusNode: startContainer, focusOffset: startOffset }
    : { anchorNode: startContainer, anchorOffset: startOffset, focusNode: endContainer, focusOffset: endOffset };
}

export function selectionRange(root: ShadowRoot): Range | null {
  const selection = nativeSelection(root);
  if (!selection) return null;
  if (selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    if (root.contains(range.startContainer) && root.contains(range.endContainer)) return range;
  }
  const composed = composedRange(root, selection);
  if (!composed) return null;
  const range = root.ownerDocument.createRange();
  range.setStart(composed.startContainer, composed.startOffset);
  range.setEnd(composed.endContainer, composed.endOffset);
  return range;
}

export function selectionOffsets(
  element: HTMLElement
): { start: number; end: number } | null {
  const range = selectionRange(element.getRootNode() as ShadowRoot);
  if (
    !range ||
    !element.contains(range.startContainer) ||
    !element.contains(range.endContainer)
  ) {
    return null;
  }
  const start = domPointToRunsOffset(element, range.startContainer, range.startOffset);
  const end = domPointToRunsOffset(element, range.endContainer, range.endOffset);
  return {
    start: Math.min(start, end),
    end: Math.max(start, end),
  };
}

// Cancelling a replacement can leave the selected text missing in Chrome.
// Snapshot only the edited cell, and only for nonempty selections.
export function saveCellSelection(
  element: HTMLElement,
  range: { start: number; end: number } | null
) {
  if (!range || range.start === range.end) return;
  const copy = element.cloneNode(true);
  return () => {
    element.replaceChildren(...copy.childNodes);
    setSelectionOffsets(element, range.start, range.end);
  };
}

export function setSelectionOffsets(
  element: HTMLElement,
  start: number,
  end: number
): void {
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  const startPoint = runsOffsetToDomPoint(element, from);
  const endPoint = runsOffsetToDomPoint(element, to);
  const selection = nativeSelection(element.getRootNode() as ShadowRoot);
  selection?.setBaseAndExtent(startPoint.node, startPoint.offset, endPoint.node, endPoint.offset);
}

/** Place a collapsed caret at the start or end of an element's contents. */
export function placeCaret(element: HTMLElement, at: 'start' | 'end'): void {
  const selection = nativeSelection(element.getRootNode() as ShadowRoot);
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(at === 'start');
  selection.removeAllRanges();
  selection.addRange(range);
}

export function caretRect(element: HTMLElement): DOMRect {
  const selection = selectionRange(element.getRootNode() as ShadowRoot);
  if (selection && element.contains(selection.endContainer)) {
    const range = selection.cloneRange();
    range.collapse(false);
    const rects = range.getClientRects();
    const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
    if (rect.width + rect.height > 0) return rect;
  }
  const point = runsOffsetToDomPoint(element, 0);
  const range = element.ownerDocument.createRange();
  try {
    range.setStart(point.node, point.offset);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.width + rect.height > 0) return rect;
  } catch {
    // fall through
  }
  return element.getBoundingClientRect();
}

export function selectionRect(root: ShadowRoot): DOMRect | null {
  const range = selectionRange(root);
  if (!range) return null;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return rect;
}

export function isNodeInside(node: Node | null, container: Node): boolean {
  let current: Node | null = node;
  while (current) {
    if (current === container) return true;
    current = current.parentNode ?? (current instanceof ShadowRoot ? current.host : null);
  }
  return false;
}

export function closestElement(node: Node | null, selector: string): HTMLElement | null {
  if (!node) return null;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return (element?.closest(selector) as HTMLElement | null) ?? null;
}

/** Handle Cmd/Ctrl+Z / Shift+Z / Y undo/redo shortcuts. */
export function handleHistoryKey(
  event: KeyboardEvent,
  onHistory: (redo: boolean) => void,
  stopPropagation = false
): boolean {
  if (!(event.metaKey || event.ctrlKey)) return false;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return false;
  event.preventDefault();
  if (stopPropagation) event.stopPropagation();
  onHistory(key === 'y' || event.shiftKey);
  return true;
}

/** Create an element with optional class name and text content. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Finding the tapped text: caret -> character -> up to N code points of base text in the block.
// textAtPoint is a thin shell over pure helpers that work on any DOM-shaped objects.

export interface TapText {
  text: string;
  slices: { node: Text; start: number; end: number }[];
  block: Element;
  /** Code-point index of the tapped character within `text`. */
  tapIndex: number;
}

/** Block-level elements in EPUB content. The one place this set is defined. */
export const BLOCK_TAGS = new Set([
  'P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TD', 'TH', 'SECTION',
  'ARTICLE', 'BODY', 'FIGCAPTION', 'DT', 'DD'
]);
export const SKIP_TAGS = new Set(['RT', 'RP', 'SCRIPT', 'STYLE']);
// Elements that end a text run without being blocks.
export const BREAK_TAGS = new Set(['BR', 'HR', 'IMG', 'SVG', 'IMAGE', 'VIDEO', 'AUDIO', 'CANVAS']);

const BLANK = /^[\p{White_Space}\p{P}\p{Cc}]$/u;

export function isBlankChar(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return true;
  return BLANK.test(String.fromCodePoint(cp));
}

const tagOf = (n: any): string => (n?.nodeType === 1 ? String(n.tagName).toUpperCase() : '');
const isText = (n: any): n is Text => n?.nodeType === 3;

function ancestorWithTag(node: any, tags: Set<string>): any {
  for (let n = node?.parentNode; n; n = n.parentNode) if (tags.has(tagOf(n))) return n;
  return null;
}

export function blockOf(node: any): Element {
  let top: any = node;
  for (let n = node?.parentNode; n; n = n.parentNode) {
    if (n.nodeType === 1) {
      top = n;
      if (BLOCK_TAGS.has(tagOf(n))) return n;
    }
  }
  return top?.nodeType === 1 ? top : node?.parentNode;
}

const BREAK = null;
type Item = Text | typeof BREAK;

function flatten(block: any): Item[] {
  const out: Item[] = [];
  const walk = (n: any) => {
    for (const c of Array.from(n.childNodes ?? []) as any[]) {
      if (isText(c)) {
        if (c.data.length) out.push(c);
      } else if (c.nodeType === 1) {
        const tag = tagOf(c);
        if (SKIP_TAGS.has(tag)) continue;
        if (BREAK_TAGS.has(tag)) out.push(BREAK);
        else if (BLOCK_TAGS.has(tag)) {
          out.push(BREAK);
          walk(c);
          out.push(BREAK);
        } else walk(c);
      }
    }
  };
  walk(block);
  return out;
}

/** The contiguous base-text nodes (no block / <br> / image boundary between them) containing `node`. */
export function runOf(block: Element, node: Text): Text[] {
  const items = flatten(block);
  const at = items.indexOf(node);
  if (at < 0) return [node];
  let s = at;
  while (s > 0 && items[s - 1] !== BREAK) s--;
  let e = at;
  while (e < items.length - 1 && items[e + 1] !== BREAK) e++;
  return items.slice(s, e + 1) as Text[];
}

interface Ch {
  node: Text;
  i: number;
  len: number;
  ch: string;
}

function charsOf(run: Text[]): Ch[] {
  const out: Ch[] = [];
  for (const node of run) {
    let i = 0;
    for (const ch of node.data) {
      out.push({ node, i, len: ch.length, ch });
      i += ch.length;
    }
  }
  return out;
}

function indexOfChar(chars: Ch[], node: Text, offset: number): number {
  return chars.findIndex((c) => c.node === node && c.i === offset);
}

function toTapText(chars: Ch[], block: Element, tapIndex: number): TapText {
  const slices: TapText['slices'] = [];
  for (const c of chars) {
    const last = slices[slices.length - 1];
    if (last && last.node === c.node && last.end === c.i) last.end += c.len;
    else slices.push({ node: c.node, start: c.i, end: c.i + c.len });
  }
  return { text: chars.map((c) => c.ch).join(''), slices, block, tapIndex };
}

/** Forward text from (node, offset), up to `max` code points, within the block run. */
export function tapTextAt(node: Text, offset: number, max = 16): TapText | null {
  const block = blockOf(node);
  const chars = charsOf(runOf(block, node));
  const at = indexOfChar(chars, node, offset);
  if (at < 0) return null;
  return toTapText(chars.slice(at, at + max), block, 0);
}

export function withLookback(t: TapText, back: 1 | 2): TapText | null {
  const first = t.slices[0];
  if (!first) return null;
  const chars = charsOf(runOf(t.block, first.node));
  const at = indexOfChar(chars, first.node, first.start);
  if (at < back) return null;
  const before = chars.slice(at - back, at);
  if (before.some((c) => isBlankChar(c.ch))) return null;
  const tailChars: Ch[] = [];
  for (const s of t.slices) {
    let i = s.start;
    for (const ch of s.node.data.slice(s.start, s.end)) {
      tailChars.push({ node: s.node, i, len: ch.length, ch });
      i += ch.length;
    }
  }
  return toTapText([...before, ...tailChars], t.block, back + t.tapIndex);
}

export function rangesFor(t: TapText, lengthCodePoints: number): Range[] {
  const ranges: Range[] = [];
  let skip = t.tapIndex;
  let left = lengthCodePoints;
  for (const s of t.slices) {
    if (left <= 0) break;
    let start = s.start;
    let end = s.start;
    for (const ch of s.node.data.slice(s.start, s.end)) {
      if (skip > 0) {
        skip--;
        start += ch.length;
        end += ch.length;
      } else if (left > 0) {
        end += ch.length;
        left--;
      } else break;
    }
    if (end > start) {
      const r = s.node.ownerDocument!.createRange();
      r.setStart(s.node, start);
      r.setEnd(s.node, end);
      ranges.push(r);
    }
  }
  return ranges;
}

type RectLike = { left: number; right: number; top: number; bottom: number };

const inside = (r: RectLike | null, x: number, y: number) =>
  !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/**
 * Given a caret (between characters), pick the character whose glyph rect contains (x, y):
 * the one after the caret or the one before it, crossing text-node boundaries.
 * <rt>/<rp> text maps to the start of the ruby base. Non-text hits, misses and blank
 * (punctuation/whitespace) characters give null.
 */
export function pickCharacter(
  caretNode: any,
  caretOffset: number,
  rectOf: (node: Text, i: number) => RectLike | null,
  x: number,
  y: number
): { node: Text; offset: number } | null {
  if (!isText(caretNode)) return null;
  if (ancestorWithTag(caretNode, new Set(['RT', 'RP']))) {
    const ruby = ancestorWithTag(caretNode, new Set(['RUBY']));
    if (!ruby) return null;
    const first = flatten(ruby).find((i) => i !== BREAK) as Text | undefined;
    return first ? { node: first, offset: 0 } : null;
  }
  const chars = charsOf(runOf(blockOf(caretNode), caretNode));
  let at = chars.findIndex((c) => c.node === caretNode && c.i >= caretOffset);
  if (at < 0) {
    // caret at the very end of its node: the next char is in the following node (if any)
    const last = chars.map((c) => c.node).lastIndexOf(caretNode);
    at = last < 0 ? -1 : last + 1;
    if (at < 0) return null;
  }
  for (const c of [chars[at], chars[at - 1]]) {
    if (c && inside(rectOf(c.node, c.i), x, y)) {
      return isBlankChar(c.ch) ? null : { node: c.node, offset: c.i };
    }
  }
  return null;
}

export function textAtPoint(doc: Document, x: number, y: number, maxCodePoints = 16): TapText | null {
  let node: Node | null = null;
  let offset = 0;
  const d = doc as any;
  if (d.caretRangeFromPoint) {
    const r = d.caretRangeFromPoint(x, y);
    if (r) {
      node = r.startContainer;
      offset = r.startOffset;
    }
  } else if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    if (p) {
      node = p.offsetNode;
      offset = p.offset;
    }
  }
  const rectOf = (n: Text, i: number) => {
    const r = doc.createRange();
    r.setStart(n, i);
    r.setEnd(n, i + (String.fromCodePoint(n.data.codePointAt(i) ?? 0x20).length || 1));
    return r.getBoundingClientRect();
  };
  const hit = pickCharacter(node, offset, rectOf, x, y);
  if (!hit) return null;
  return tapTextAt(hit.node, hit.offset, maxCodePoints);
}

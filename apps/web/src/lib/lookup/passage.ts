// The sentence around a tap plus the book text before and after it, for Explain.
// Pure helpers over DOM-shaped objects (the same ones scan.ts walks), so they run on test fakes.
import { BLOCK_TAGS, BREAK_TAGS, SKIP_TAGS } from './scan.ts';
import { sentenceAround } from './sentence.ts';

export interface Passage {
  sentence: string;
  before: string;
  after: string;
}

export const MAX_BEFORE = 400;
export const MAX_AFTER = 150;

const WHITE = /\p{White_Space}/u;
const isJapanese = (ch: string | undefined): boolean => {
  const cp = ch?.codePointAt(0);
  if (cp === undefined) return false;
  return (
    (cp >= 0x3000 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef)
  );
};

/** Collapse whitespace runs: kept as '\n' when `keepNewlines` and the run has one; removed
 * between two Japanese characters; one space otherwise; dropped at either end. */
function collapse(s: string, keepNewlines: boolean): string {
  let out = '';
  let last: string | undefined;
  let run = '';
  for (const ch of s) {
    if (WHITE.test(ch)) {
      run += ch;
      continue;
    }
    if (run && out) {
      if (keepNewlines && run.includes('\n')) out += '\n';
      else if (!(isJapanese(last) && isJapanese(ch))) out += ' ';
    }
    run = '';
    out += ch;
    last = ch;
  }
  return out;
}

/** The server's `collapse_ws`, exactly: the sentence form that is sent, matched and hashed. */
export const collapseWhitespace = (s: string): string => collapse(s, false);

/** Like collapseWhitespace, but a run that contains a line break becomes one '\n'. */
export const collapseContext = (s: string): string => collapse(s, true);

const tagOf = (n: any): string => (n?.nodeType === 1 ? String(n.tagName).toUpperCase() : '');

/** The chapter container around `node`: the reader's book wrapper, a section, or the book content. */
export function chapterRoot(node: Node): Element | null {
  for (let n: any = node?.parentNode; n; n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const cls = typeof n.className === 'string' ? n.className : '';
    const id = typeof n.id === 'string' ? n.id : '';
    if (/\b(ttu-book-html-wrapper|book-content)\b/.test(cls) || id.startsWith('section-')) return n;
  }
  return null;
}

/** All base text under `root` (no furigana), with '\n' at block and line-break boundaries. */
function flatten(root: any, target: Text, offset: number): { text: string; tapPos: number } {
  let text = '';
  let tapPos = -1;
  const walk = (n: any) => {
    for (const c of Array.from(n.childNodes ?? []) as any[]) {
      if (c.nodeType === 3) {
        if (c === target) tapPos = text.length + offset;
        text += c.data;
      } else if (c.nodeType === 1) {
        const tag = tagOf(c);
        if (SKIP_TAGS.has(tag)) continue;
        if (BREAK_TAGS.has(tag)) text += '\n';
        else if (BLOCK_TAGS.has(tag)) {
          text += '\n';
          walk(c);
          text += '\n';
        } else walk(c);
      }
    }
  };
  walk(root);
  return { text, tapPos };
}

const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;

function lastCodePoints(s: string, n: number): string {
  let from = Math.max(0, s.length - 4 * n);
  if (from > 0 && isLow(s.charCodeAt(from))) from++;
  const cps = Array.from(collapseContext(s.slice(from)));
  return cps.slice(Math.max(0, cps.length - n)).join('');
}

function firstCodePoints(s: string, n: number): string {
  let to = Math.min(s.length, 4 * n);
  if (to < s.length && isHigh(s.charCodeAt(to - 1))) to--;
  return Array.from(collapseContext(s.slice(0, to))).slice(0, n).join('');
}

/** The sentence `sentenceAround` finds, plus up to 400 / 150 code points of chapter text around it. */
export function passageAround(block: Element, node: Text, offset: number): Passage {
  const raw = sentenceAround(block, node, offset);
  if (!raw) return { sentence: '', before: '', after: '' };
  const sentence = collapseWhitespace(raw);
  const { text, tapPos } = flatten(chapterRoot(node) ?? block, node, offset);
  const s = tapPos < 0 ? -1 : text.lastIndexOf(raw, tapPos);
  if (s < 0 || s + raw.length < tapPos) return { sentence, before: '', after: '' };
  return {
    sentence,
    before: lastCodePoints(text.slice(0, s), MAX_BEFORE),
    after: firstCodePoints(text.slice(s + raw.length), MAX_AFTER)
  };
}

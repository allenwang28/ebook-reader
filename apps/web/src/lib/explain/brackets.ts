// The bracketed sentence: each outline line's span (its chunk plus its descendants' chunks)
// in [ ], the core underlined. Positions are UTF-16 offsets into the sentence.
import type { OutlineLine } from './types.ts';

export type Token = { kind: 'text'; text: string; core: boolean } | { kind: 'open' | 'close'; colour: 1 | 2 };

const MAX_DEPTH = 4;

interface Span {
  start: number;
  end: number;
  depth: number;
}

const overlap = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
const nested = (a: Span, b: Span) =>
  (a.start <= b.start && b.end <= a.end) || (b.start <= a.start && a.end <= b.end);

/** Tokens for the bracketed sentence, or null when the outline can't be drawn (show it plain). */
export function bracketTokens(sentence: string, outline: OutlineLine[]): Token[] | null {
  if (outline.length === 0 || outline[0].depth !== 0) return null;
  for (let i = 0; i < outline.length; i++) {
    const d = outline[i].depth;
    if (!Number.isInteger(d) || d < 0 || d > MAX_DEPTH) return null;
    if (i > 0 && (d === 0 || d > outline[i - 1].depth + 1)) return null;
  }

  // 1. Locate chunks, left to right per depth.
  const cursor = new Map<number, number>();
  const chunks: Span[] = [];
  for (const line of outline) {
    let start = sentence.indexOf(line.text, cursor.get(line.depth) ?? 0);
    if (start < 0) start = sentence.indexOf(line.text);
    if (start < 0 || !line.text) return null;
    const end = start + line.text.length;
    cursor.set(line.depth, end);
    chunks.push({ start, end, depth: line.depth });
  }

  // 2. Hulls: a line with all its descendants (following lines deeper than it).
  const core = chunks[0];
  const hulls: Span[] = [];
  for (let i = 1; i < chunks.length; i++) {
    const hull = { ...chunks[i] };
    for (let j = i + 1; j < chunks.length && chunks[j].depth > chunks[i].depth; j++) {
      hull.start = Math.min(hull.start, chunks[j].start);
      hull.end = Math.max(hull.end, chunks[j].end);
    }
    hulls.push(hull);
  }

  // 3. Hulls nest or stay apart, and never touch the core chunk.
  for (let i = 0; i < hulls.length; i++) {
    if (overlap(hulls[i], core)) return null;
    for (let j = i + 1; j < hulls.length; j++) {
      if (overlap(hulls[i], hulls[j]) && !nested(hulls[i], hulls[j])) return null;
    }
  }

  // 4. Emit: closes before opens at each offset; outer opens first, inner closes first.
  const colour = (s: Span): 1 | 2 => (s.depth === 1 ? 1 : 2);
  const cuts = [...new Set([0, sentence.length, core.start, core.end, ...hulls.flatMap((h) => [h.start, h.end])])].sort(
    (a, b) => a - b
  );
  const tokens: Token[] = [];
  for (let k = 0; k < cuts.length; k++) {
    const at = cuts[k];
    hulls
      .filter((h) => h.end === at)
      .sort((a, b) => b.start - a.start || b.depth - a.depth)
      .forEach((h) => tokens.push({ kind: 'close', colour: colour(h) }));
    hulls
      .filter((h) => h.start === at)
      .sort((a, b) => b.end - a.end || a.depth - b.depth)
      .forEach((h) => tokens.push({ kind: 'open', colour: colour(h) }));
    const next = cuts[k + 1];
    if (next !== undefined && next > at) {
      tokens.push({ kind: 'text', text: sentence.slice(at, next), core: at >= core.start && next <= core.end });
    }
  }
  return tokens;
}

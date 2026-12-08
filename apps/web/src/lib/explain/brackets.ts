// The bracketed sentence: each outline line's span (its chunk plus its descendants' chunks)
// in [ ], the core underlined. Positions are UTF-16 offsets into the sentence.
//
// Model outlines are often imperfect (repeated chunks, a child that cuts across the core, a
// line not in the sentence). Lines that can't be drawn are dropped one at a time, so the rest
// of the sentence still gets its brackets.
import type { OutlineLine } from './types.ts';

export interface Span {
  start: number;
  end: number;
}

/** A drawn bracket. `colour` alternates with nesting level, so neighbours stay distinct. */
export interface Bracket extends Span {
  colour: 1 | 2;
}

export type Token =
  | { kind: 'text'; text: string; core: boolean; bracket: number | null }
  | { kind: 'open' | 'close'; colour: 1 | 2; bracket: number };

export interface Bracketed {
  tokens: Token[];
  brackets: Bracket[];
}

const overlap = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
const contains = (a: Span, b: Span) => a.start <= b.start && b.end <= a.end;
const compatible = (a: Span, b: Span) => !overlap(a, b) || contains(a, b) || contains(b, a);
const same = (a: Span, b: Span) => a.start === b.start && a.end === b.end;

/** Tokens and brackets for the sentence, or null when no outline chunk is found in it. */
export function bracketTokens(sentence: string, outline: OutlineLine[]): Bracketed | null {
  // 1. Locate chunks, left to right per depth. Lines not found in the sentence are dropped.
  const cursor = new Map<number, number>();
  const chunks: (Span & { depth: number })[] = [];
  for (const line of outline) {
    if (!line.text || !Number.isInteger(line.depth) || line.depth < 0) continue;
    let start = sentence.indexOf(line.text, cursor.get(line.depth) ?? 0);
    if (start < 0) start = sentence.indexOf(line.text);
    if (start < 0) continue;
    const end = start + line.text.length;
    cursor.set(line.depth, end);
    chunks.push({ start, end, depth: line.depth });
  }
  if (chunks.length === 0) return null;

  // 2. The core is the first line; every later line is a bracket candidate: its hull (with the
  //    following deeper lines) if that fits, else its own chunk, else nothing.
  const core = chunks[0].depth === 0 ? chunks[0] : null;
  const fits = (s: Span, taken: Span[]) =>
    (!core || compatible(s, core)) && taken.every((t) => compatible(s, t) && !same(s, t));
  const taken: Span[] = [];
  for (let i = core ? 1 : 0; i < chunks.length; i++) {
    const hull: Span = { start: chunks[i].start, end: chunks[i].end };
    for (let j = i + 1; j < chunks.length && chunks[j].depth > chunks[i].depth; j++) {
      hull.start = Math.min(hull.start, chunks[j].start);
      hull.end = Math.max(hull.end, chunks[j].end);
    }
    const own: Span = { start: chunks[i].start, end: chunks[i].end };
    const pick = [hull, own].find((s) => fits(s, taken));
    if (pick) taken.push(pick);
  }

  // 3. Order outer-first, left to right; colour by how many brackets enclose each one.
  taken.sort((a, b) => a.start - b.start || b.end - a.end);
  const brackets: Bracket[] = taken.map((s) => ({
    ...s,
    colour: taken.filter((t) => t !== s && contains(t, s)).length % 2 === 0 ? 1 : 2,
  }));

  // 4. Emit: closes before opens at each offset; outer opens first, inner closes first.
  const cuts = [
    ...new Set([0, sentence.length, ...(core ? [core.start, core.end] : []), ...brackets.flatMap((b) => [b.start, b.end])]),
  ].sort((a, b) => a - b);
  const innermost = (s: Span) => {
    let best: number | null = null;
    brackets.forEach((b, i) => {
      if (contains(b, s) && (best === null || contains(brackets[best], b))) best = i;
    });
    return best;
  };
  const tokens: Token[] = [];
  for (let k = 0; k < cuts.length; k++) {
    const at = cuts[k];
    brackets
      .map((b, i) => ({ b, i }))
      .filter(({ b }) => b.end === at)
      .sort((x, y) => y.b.start - x.b.start)
      .forEach(({ b, i }) => tokens.push({ kind: 'close', colour: b.colour, bracket: i }));
    brackets
      .map((b, i) => ({ b, i }))
      .filter(({ b }) => b.start === at)
      .sort((x, y) => y.b.end - x.b.end)
      .forEach(({ b, i }) => tokens.push({ kind: 'open', colour: b.colour, bracket: i }));
    const next = cuts[k + 1];
    if (next !== undefined && next > at) {
      const piece = { start: at, end: next };
      tokens.push({
        kind: 'text',
        text: sentence.slice(at, next),
        core: !!core && contains(core, piece),
        bracket: innermost(piece),
      });
    }
  }
  return { tokens, brackets };
}

/** Whether a grammar point's chunk occurs inside `focus` (any occurrence that overlaps it). */
export function inFocus(sentence: string, chunk: string, focus: Span): boolean {
  if (!chunk) return false;
  for (let at = sentence.indexOf(chunk); at >= 0; at = sentence.indexOf(chunk, at + 1)) {
    if (overlap({ start: at, end: at + chunk.length }, focus)) return true;
  }
  return false;
}

/** Grammar points with those inside `focus` first; otherwise the model's order. */
export function focusOrder<T extends { chunk: string }>(sentence: string, points: T[], focus: Span | null): T[] {
  if (!focus) return points;
  const hit = (p: T) => inFocus(sentence, p.chunk, focus);
  return [...points.filter(hit), ...points.filter((p) => !hit(p))];
}

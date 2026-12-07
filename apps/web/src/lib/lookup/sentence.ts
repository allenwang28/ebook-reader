import { runOf } from './scan.ts';

const TERMINATORS = new Set(['。', '！', '？', '!', '?']);
const CLOSERS = new Set(['」', '』', '）', '〕', '】', '”', '’', ')', '"']);

/**
 * The block text from the previous 。！？ (or block start) to the next one (or block end),
 * furigana removed, capped at `max` code points centred on the tapped character.
 */
export function sentenceAround(block: Element, node: Text, offset: number, max = 500): string {
  const run = runOf(block, node);
  let joined = '';
  let tapUnit = 0;
  for (const n of run) {
    if (n === node) tapUnit = joined.length + offset;
    joined += n.data;
  }
  const cps = Array.from(joined);
  const tap = Array.from(joined.slice(0, tapUnit)).length;

  let start = 0;
  for (let i = tap - 1; i >= 0; i--) {
    if (TERMINATORS.has(cps[i])) {
      start = i + 1;
      while (start < tap && CLOSERS.has(cps[start])) start++;
      break;
    }
  }
  let end = cps.length;
  for (let i = tap; i < cps.length; i++) {
    if (TERMINATORS.has(cps[i])) {
      end = i + 1;
      while (end < cps.length && CLOSERS.has(cps[end])) end++;
      break;
    }
  }
  let sentence = cps.slice(start, end);
  let rel = tap - start;
  if (sentence.length > max) {
    const from = Math.max(0, Math.min(rel - Math.floor(max / 2), sentence.length - max));
    sentence = sentence.slice(from, from + max);
  }
  return sentence.join('').trim();
}

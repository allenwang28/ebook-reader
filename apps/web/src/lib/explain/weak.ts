// Weak points: grammar ids the reader found unclear lately, sent with each Explain request
// so those points get the fuller treatment.
import { compareStamp } from '../sync/fold.ts';
import type { FoldedRecord, HistoryItem } from '../sync/types.ts';
import { pointKey } from './view.ts';

export const WEAK_WINDOW_MS = 90 * 86_400_000;
export const MAX_WEAK = 8;

/** Score per id: latest vote per (record, chunk, id) in the window, 👎 +2 / 👍 −1, plus +1 per
 * record whose follow-up questions mentioned it. Ids with a positive score, best first. */
export function weakPoints(rows: Map<string, FoldedRecord>, nowMs: number): string[] {
  const score = new Map<string, number>();
  const add = (id: string, n: number) => {
    if (!id.startsWith('new:')) score.set(id, (score.get(id) ?? 0) + n);
  };
  const recent = (item: HistoryItem) => nowMs - Date.parse(item.at) <= WEAK_WINDOW_MS;
  for (const record of rows.values()) {
    const votes = new Map<string, HistoryItem>();
    const asked = new Set<string>();
    for (const item of Object.values(record.history)) {
      const d = item.data;
      if (d.kind === 'vote' && typeof d.chunk === 'string' && typeof d.grammar_id === 'string') {
        const k = pointKey(d as { chunk: string; grammar_id: string });
        const prev = votes.get(k);
        if (!prev || compareStamp(prev, item) < 0) votes.set(k, item);
      } else if (d.kind === 'qa' && Array.isArray(d.grammar_ids) && recent(item)) {
        for (const id of d.grammar_ids) if (typeof id === 'string') asked.add(id);
      }
    }
    for (const item of votes.values()) {
      if (!recent(item)) continue;
      const { grammar_id, vote } = item.data as { grammar_id: string; vote: unknown };
      if (vote === -1) add(grammar_id, 2);
      else if (vote === 1) add(grammar_id, -1);
    }
    for (const id of asked) add(id, 1);
  }
  return [...score]
    .filter(([, s]) => s > 0)
    .sort(([a, sa], [b, sb]) => sb - sa || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_WEAK)
    .map(([id]) => id);
}

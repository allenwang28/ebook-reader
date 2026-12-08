// Explain's writes to the sync log: the explanation (set), then votes, follow-up answers and
// re-explanations (appends). Every entry is fitted under the log's 8 KB entry limit.
import {
  entryBytes,
  fitString,
  getDeviceId,
  MAX_ENTRY_BYTES,
  nextLocalTimestamp,
  write,
  type LogEntry
} from '../sync/index.ts';
import type { ExplainReply, GrammarPoint } from './types.ts';
import { EXPLAIN_TYPE } from './view.ts';

export const MAX_BOOK_BYTES = 300;
const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;

/** Trim free text (answers first, then explanations, glosses, the book title) until the entry fits. */
export function fitExplainEntry<T extends LogEntry>(entry: T): T {
  if (entryBytes(entry) <= MAX_ENTRY_BYTES) return entry;
  if (entry.op === 'delete') throw new RangeError('Explain entry too large');
  const data = JSON.parse(JSON.stringify(entry.data)) as Record<string, any>;
  const fits = () => entryBytes({ ...entry, data } as LogEntry) <= MAX_ENTRY_BYTES;
  const trim = (obj: Record<string, any>, key: string) => {
    if (fits() || typeof obj?.[key] !== 'string') return;
    obj[key] = fitString(obj[key], (candidate) => {
      obj[key] = candidate;
      return fits();
    });
  };
  const longestFirst = (items: unknown, key: string) =>
    (Array.isArray(items) ? items : [])
      .filter((x) => typeof x?.[key] === 'string')
      .sort((a, b) => bytes(b[key]) - bytes(a[key]));

  trim(data, 'a');
  trim(data, 'q');
  for (const g of longestFirst(data.grammar, 'explain')) trim(g, 'explain');
  trim(data, 'translation');
  for (const o of longestFirst(data.outline, 'gloss')) trim(o, 'gloss');
  trim(data, 'book');
  if (!fits()) throw new RangeError('Explain entry too large');
  return { ...entry, data };
}

async function writeEntry(key: string, op: 'set' | 'append', data: Record<string, unknown>) {
  const entry = {
    id: crypto.randomUUID(),
    at: nextLocalTimestamp(),
    device: await getDeviceId(),
    type: EXPLAIN_TYPE,
    key,
    op,
    data
  } as LogEntry;
  await write([fitExplainEntry(entry)]);
}

export function saveExplanation(key: string, book: string, sentence: string, reply: ExplainReply): Promise<void> {
  return writeEntry(key, 'set', {
    book: fitString(book, (s) => bytes(s) <= MAX_BOOK_BYTES),
    sentence,
    model: reply.model,
    outline: reply.outline,
    grammar: reply.grammar,
    translation: reply.translation
  });
}

export function recordVote(key: string, p: GrammarPoint, vote: 1 | -1): Promise<void> {
  return writeEntry(key, 'append', { kind: 'vote', chunk: p.chunk, grammar_id: p.grammar_id, vote });
}

export function recordQa(key: string, q: string, a: string, grammarIds: string[]): Promise<void> {
  return writeEntry(key, 'append', { kind: 'qa', q, a, grammar_ids: grammarIds });
}

export function recordDifferently(key: string, p: GrammarPoint, a: string): Promise<void> {
  return writeEntry(key, 'append', { kind: 'differently', chunk: p.chunk, grammar_id: p.grammar_id, a });
}

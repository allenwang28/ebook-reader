// What the Explain view shows for one `explain` record: the explanation, votes,
// re-explanations and follow-up questions, folded from the sync log.
import { sortedHistory } from '../sync/fold.ts';
import type { FoldedRecord } from '../sync/types.ts';
import { allOf, grammarPoint, outlineLine } from './api.ts';
import type { QaTurn, StoredExplanation } from './types.ts';

export const EXPLAIN_TYPE = 'explain';

export const pointKey = (p: { chunk: string; grammar_id: string }) => p.chunk + '\0' + p.grammar_id;

export interface ExplainState {
  explanation: StoredExplanation | null;
  votes: Map<string, 1 | -1>;
  differently: Map<string, string>;
  qa: QaTurn[];
}

const isStr = (v: unknown): v is string => typeof v === 'string';

function storedExplanation(record: FoldedRecord): StoredExplanation | null {
  const f = (name: string) => record.fields[name]?.value;
  const [rawOutline, rawGrammar, translation, sentence] = [f('outline'), f('grammar'), f('translation'), f('sentence')];
  if (!Array.isArray(rawOutline) || !Array.isArray(rawGrammar) || !isStr(translation) || !isStr(sentence)) return null;
  // Same checks as a fresh reply: the log may hold entries from another device or version.
  const outline = allOf(rawOutline, outlineLine);
  const grammar = allOf(rawGrammar, grammarPoint);
  if (!outline || !grammar) return null;
  return {
    book: isStr(f('book')) ? (f('book') as string) : '',
    sentence,
    model: isStr(f('model')) ? (f('model') as string) : '',
    outline,
    grammar,
    translation
  };
}

export function explainView(record: FoldedRecord | undefined): ExplainState {
  const state: ExplainState = { explanation: null, votes: new Map(), differently: new Map(), qa: [] };
  if (!record) return state;
  state.explanation = storedExplanation(record);
  for (const item of sortedHistory(record)) {
    const d = item.data;
    const point = isStr(d.chunk) && isStr(d.grammar_id) ? pointKey(d as { chunk: string; grammar_id: string }) : null;
    if (d.kind === 'vote' && point && (d.vote === 1 || d.vote === -1)) state.votes.set(point, d.vote);
    else if (d.kind === 'differently' && point && isStr(d.a)) state.differently.set(point, d.a);
    else if (d.kind === 'qa' && isStr(d.q) && isStr(d.a)) state.qa.push({ q: d.q, a: d.a });
  }
  return state;
}

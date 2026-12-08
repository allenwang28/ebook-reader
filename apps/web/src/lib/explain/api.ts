// Client for the host's Explain endpoints: POST /api/explain and POST /api/explain/ask.
import type { Passage } from '../lookup/passage.ts';
import type { ExplainReply, Explanation, GrammarPoint, OutlineLine, QaTurn } from './types.ts';

export const MAX_THREAD = 6;

export interface AskBody {
  sentence: string;
  before: string;
  after: string;
  explanation: Explanation;
  thread: QaTurn[];
  question: string;
}
export interface AskReply {
  answer: string;
  grammar_ids: string[];
}

/** A failed Explain call; status 0 means the network was unreachable. */
export class ExplainError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ExplainError';
    this.status = status;
  }
}

export const differentlyQuestion = (p: GrammarPoint) =>
  `Explain ${p.chunk} (${p.name}) a different way, building it up from its parts.`;

const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function outlineLine(v: unknown): OutlineLine | null {
  if (!isObj(v) || !Number.isInteger(v.depth) || !isStr(v.text) || !isStr(v.gloss)) return null;
  return { depth: v.depth as number, text: v.text, gloss: v.gloss };
}

export function grammarPoint(v: unknown): GrammarPoint | null {
  if (!isObj(v) || !isStr(v.chunk) || !isStr(v.grammar_id) || !isStr(v.name) || !isStr(v.explain)) return null;
  return { chunk: v.chunk, grammar_id: v.grammar_id, name: v.name, explain: v.explain };
}

/** Every item parsed, or null if any is malformed. */
export function allOf<T>(items: unknown[], parse: (v: unknown) => T | null): T[] | null {
  const out = items.map(parse);
  return out.some((x) => x === null) ? null : (out as T[]);
}

/** A well-formed reply, copied field by field, or null. */
export function parseExplainReply(v: unknown): ExplainReply | null {
  if (!isObj(v) || !isStr(v.model) || !isStr(v.translation) || !Array.isArray(v.outline) || !Array.isArray(v.grammar))
    return null;
  const outline = allOf(v.outline, outlineLine);
  const grammar = allOf(v.grammar, grammarPoint);
  if (!outline || !grammar) return null;
  return { model: v.model, outline, grammar, translation: v.translation };
}

async function post(path: string, body: unknown, signal: AbortSignal, fetchFn: typeof fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal
    });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ExplainError(0, '');
  }
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
  }
  if (!res.ok) {
    const message = isObj(payload) && isStr(payload.error) ? payload.error : '';
    throw new ExplainError(res.status, message);
  }
  return payload;
}

export async function requestExplain(
  p: Passage,
  weak: string[],
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch
): Promise<ExplainReply> {
  const body = { sentence: p.sentence, before: p.before, after: p.after, weak };
  const reply = parseExplainReply(await post('/api/explain', body, signal, fetchFn));
  if (!reply) throw new ExplainError(502, 'malformed reply');
  return reply;
}

export async function askQuestion(body: AskBody, signal: AbortSignal, fetchFn: typeof fetch = fetch): Promise<AskReply> {
  const { outline, grammar, translation } = body.explanation;
  const sent = {
    sentence: body.sentence,
    before: body.before,
    after: body.after,
    explanation: { outline, grammar, translation },
    thread: body.thread.slice(-MAX_THREAD).map(({ q, a }) => ({ q, a })),
    question: body.question
  };
  const v = await post('/api/explain/ask', sent, signal, fetchFn);
  if (!isObj(v) || !isStr(v.answer) || !Array.isArray(v.grammar_ids) || !v.grammar_ids.every(isStr))
    throw new ExplainError(502, 'malformed reply');
  return { answer: v.answer, grammar_ids: v.grammar_ids };
}

/** What to show for a failed request. */
export function errorText(e: unknown): string {
  const offline = (globalThis as any).navigator?.onLine === false;
  if (offline || (e instanceof ExplainError && e.status === 0)) return 'Explain needs a connection.';
  if (e instanceof ExplainError && (e.status === 429 || e.status === 503) && e.message) return e.message;
  return 'Explain failed. Try again.';
}

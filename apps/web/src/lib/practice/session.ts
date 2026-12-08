// One practice session: which card is current, progress, tally and one level of undo.
// Pure: callers write to the log, then pass the updated rows in.
import type { FoldedRecord } from '../sync/index.ts';
import { SESSION_SIZE } from './config.ts';
import type { Grade } from './fsrs.ts';
import { buildQueue, inPractice, replayed, type WordCard } from './queue.ts';

export interface LastAction {
	key: string;
	grade: Grade;
	reviewId: string;
	firstInSession: boolean;
}
export interface Session {
	readonly graded: readonly string[];
	readonly current: WordCard | null;
	readonly tally: Readonly<Record<Grade, number>>;
	readonly last: LastAction | null;
	readonly repeats: number;
}
type Rows = Map<string, FoldedRecord>;

const pending = (c: WordCard) => c.r.state === 'learning' || c.r.state === 'relearning';

/** The cards this session could serve now, in order. */
function servable(graded: readonly string[], rows: Rows, nowMs: number): WordCard[] {
	const q = buildQueue(rows, nowMs);
	const mine = new Set(graded);
	const canEnter = graded.length < SESSION_SIZE;
	const now = [...q.learning, ...q.review, ...q.fresh.slice(0, q.newLeft)];
	return [
		...now.filter((c) => mine.has(c.key) || canEnter),
		...q.learningAhead.filter((c) => mine.has(c.key))
	];
}

const pick = (graded: readonly string[], rows: Rows, nowMs: number): WordCard | null =>
	servable(graded, rows, nowMs)[0] ?? null;

function settle(s: Omit<Session, 'repeats'>, rows: Rows): Session {
	let repeats = 0;
	for (const key of s.graded) {
		const record = rows.get(key);
		if (record && inPractice(record) && pending({ key, record, r: replayed(record) })) repeats++;
	}
	return { ...s, repeats };
}

export function startSession(rows: Rows, nowMs: number): Session {
	return settle(
		{ graded: [], current: pick([], rows, nowMs), tally: { 1: 0, 2: 0, 3: 0, 4: 0 }, last: null },
		rows
	);
}

export const current = (s: Session) => s.current;
export const lastAction = (s: Session) => s.last;
export const tally = (s: Session) => ({ ...s.tally });

/** done = words graded this session; total also counts the current card. */
export function progress(s: Session) {
	const total = s.graded.length + Number(!!s.current && !s.graded.includes(s.current.key));
	return { done: s.graded.length, total, repeats: s.repeats };
}

export function afterGrade(
	s: Session,
	key: string,
	grade: Grade,
	rows: Rows,
	nowMs: number,
	reviewId = ''
): Session {
	const firstInSession = !s.graded.includes(key);
	const graded = firstInSession ? [...s.graded, key] : s.graded;
	return settle(
		{
			graded,
			current: pick(graded, rows, nowMs),
			tally: { ...s.tally, [grade]: s.tally[grade] + 1 },
			last: { key, grade, reviewId, firstInSession }
		},
		rows
	);
}

/** Takes back the last grade: rows must already hold the undo entry. */
export function afterUndo(s: Session, rows: Rows, nowMs: number): Session {
	const last = s.last;
	const record = last && rows.get(last.key);
	if (!last || !record) return s;
	const graded = last.firstInSession ? s.graded.filter((k) => k !== last.key) : s.graded;
	return settle(
		{
			graded,
			current: { key: last.key, record, r: replayed(record) },
			tally: { ...s.tally, [last.grade]: Math.max(0, s.tally[last.grade] - 1) },
			last: null
		},
		rows
	);
}

/** Drops a suspended word from the session and serves the next card. */
export function afterSuspend(s: Session, key: string, rows: Rows, nowMs: number): Session {
	const last = s.last?.key === key ? null : s.last;
	return settle({ ...s, current: pick(s.graded, rows, nowMs), last }, rows);
}

/**
 * Brings the session up to date after the log changed elsewhere (a sync). The current card
 * is refreshed if it can still be served; if another device reviewed, suspended or unsaved
 * it, the next card is served instead.
 */
export function syncSession(s: Session, rows: Rows, nowMs: number): Session {
	const cur = s.current;
	if (!cur || rows.get(cur.key) === cur.record) return s;
	const still = servable(s.graded, rows, nowMs).find((c) => c.key === cur.key);
	return settle({ ...s, current: still ?? pick(s.graded, rows, nowMs) }, rows);
}

// What is due now. The badge and the session builder both read this.
import { sortedHistory, type FoldedRecord } from '../sync/index.ts';
import { DAY_MS, LEARN_AHEAD_MS, NEW_CAP } from './config.ts';
import { nextDayStart, studyDayStart } from './day.ts';
import { retrievability } from './fsrs.ts';
import { dueAt, replayWord, type Replayed } from './replay.ts';

export interface WordCard {
	key: string;
	record: FoldedRecord;
	r: Replayed;
}
export interface Queue {
	learning: WordCard[];
	learningAhead: WordCard[];
	review: WordCard[];
	fresh: WordCard[];
	newLeft: number;
}

const memo = new WeakMap<FoldedRecord, Replayed>();
/** Replay, memoised per folded record (the fold makes a new object on every change). */
export function replayed(record: FoldedRecord): Replayed {
	let r = memo.get(record);
	if (!r) memo.set(record, (r = replayWord(record)));
	return r;
}

export const inPractice = (record: FoldedRecord) =>
	record.fields.saved?.value === true && record.fields.suspended?.value !== true;

export function savedAtMs(record: FoldedRecord): number {
	const item = sortedHistory(record).find((h) => h.data.kind === 'saved');
	return Date.parse(item?.at ?? record.fields.saved?.stamp.at ?? '') || 0;
}

const byKey = (a: WordCard, b: WordCard) => (a.key < b.key ? -1 : Number(a.key > b.key));

export function buildQueue(rows: Map<string, FoldedRecord>, nowMs: number): Queue {
	const dayStart = studyDayStart(nowMs);
	const dayEnd = nextDayStart(nowMs);
	const q: Queue = { learning: [], learningAhead: [], review: [], fresh: [], newLeft: 0 };
	let introduced = 0;
	for (const [key, record] of rows) {
		const r = replayed(record);
		const first = r.firstReviewAt;
		if (first !== null && first >= dayStart && first < dayEnd) introduced++;
		if (!inPractice(record)) continue;
		const card = { key, record, r };
		const due = dueAt(r);
		if (r.state === 'new') q.fresh.push(card);
		else if (r.state === 'review') {
			if (due !== null && due <= nowMs) q.review.push(card);
		} else if (due !== null && due <= nowMs) q.learning.push(card);
		else if (due !== null && due <= nowMs + LEARN_AHEAD_MS) q.learningAhead.push(card);
	}
	const byDue = (a: WordCard, b: WordCard) => dueAt(a.r)! - dueAt(b.r)! || byKey(a, b);
	const recall = (c: WordCard) =>
		retrievability(Math.max(0, (nowMs - c.r.lastReviewAt!) / DAY_MS), c.r.memory!.s);
	q.learning.sort(byDue);
	q.learningAhead.sort(byDue);
	q.review.sort((a, b) => recall(a) - recall(b) || byKey(a, b));
	q.fresh.sort((a, b) => savedAtMs(a.record) - savedAtMs(b.record) || byKey(a, b));
	q.newLeft = Math.max(0, NEW_CAP - introduced);
	return q;
}

/** What a session started now would serve: learn-ahead is not counted. */
export const dueCount = (q: Queue) =>
	q.learning.length + q.review.length + Math.min(q.fresh.length, q.newLeft);

/** The next time the due count can change without a log change. */
export function nextWakeAt(rows: Map<string, FoldedRecord>, nowMs: number): number {
	let wake = nextDayStart(nowMs);
	for (const record of rows.values()) {
		if (!inPractice(record)) continue;
		const due = dueAt(replayed(record));
		if (due !== null && due > nowMs && due < wake) wake = due;
	}
	return wake;
}

/**
 * When the next card comes up, for the done screen: the earliest future due time, or the
 * next 04:00 when new words are waiting on the daily cap. null when nothing is scheduled.
 */
export function nextCardAt(rows: Map<string, FoldedRecord>, nowMs: number): number | null {
	const q = buildQueue(rows, nowMs);
	let next = q.fresh.length > q.newLeft ? nextDayStart(nowMs) : null;
	for (const record of rows.values()) {
		if (!inPractice(record)) continue;
		const due = dueAt(replayed(record));
		if (due !== null && due > nowMs && (next === null || due < next)) next = due;
	}
	return next;
}

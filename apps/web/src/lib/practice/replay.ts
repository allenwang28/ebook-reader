// Replays a word's review history into its current schedule. Nothing here is stored: every
// device derives the same state from the same log.
import { sortedHistory, type FoldedRecord } from '../sync/index.ts';
import {
	DAY_MS,
	LEARN_STEPS_MS,
	LEECH_LAPSES,
	RELEARN_HARD_MS,
	RELEARN_STEP_MS
} from './config.ts';
import { addStudyDays, studyDayStart } from './day.ts';
import { initMemory, intervalDays, isGrade, nextMemory, type Grade, type Memory } from './fsrs.ts';

export type CardState = 'new' | 'learning' | 'relearning' | 'review';
export interface Replayed {
	state: CardState;
	/** Index into LEARN_STEPS_MS while learning; 0 otherwise. */
	step: number;
	memory: Memory | null;
	lastReviewAt: number | null;
	stepDueAt: number | null;
	intervalDays: number | null;
	lapses: number;
	reviewCount: number;
	firstReviewAt: number | null;
	lastFrontId: string | null;
	reviewIds: string[];
}

export const NEW_CARD: Readonly<Replayed> = Object.freeze({
	state: 'new',
	step: 0,
	memory: null,
	lastReviewAt: null,
	stepDueAt: null,
	intervalDays: null,
	lapses: 0,
	reviewCount: 0,
	firstReviewAt: null,
	lastFrontId: null,
	reviewIds: []
});

export function applyGrade(
	r: Replayed,
	g: Grade,
	atMs: number,
	front: string | null,
	id: string
): Replayed {
	let memory: Memory;
	if (r.memory && r.lastReviewAt !== null) {
		const elapsed = Math.max(0, (atMs - r.lastReviewAt) / DAY_MS);
		// Same-day steps use the short-term formula; a review-state card never does, even
		// when it comes due (04:00) less than 24 h after its last review.
		memory = nextMemory(r.memory, g, elapsed, r.state !== 'review' && elapsed < 1);
	} else memory = initMemory(g);
	const next: Replayed = {
		...r,
		memory,
		lastReviewAt: atMs,
		reviewCount: r.reviewCount + 1,
		firstReviewAt: r.firstReviewAt ?? atMs,
		lastFrontId: front,
		reviewIds: [...r.reviewIds, id]
	};
	const learn = (step: number, wait: number): Replayed => ({
		...next,
		state: 'learning',
		step,
		stepDueAt: atMs + wait,
		intervalDays: null
	});
	const relearn = (wait: number): Replayed => ({
		...next,
		state: 'relearning',
		step: 0,
		stepDueAt: atMs + wait,
		intervalDays: null
	});
	const graduate = (): Replayed => ({
		...next,
		state: 'review',
		step: 0,
		stepDueAt: null,
		intervalDays: intervalDays(memory.s)
	});
	const [first, second] = LEARN_STEPS_MS;
	switch (r.state) {
		case 'new':
		case 'learning':
			if (g === 1) return learn(0, first);
			if (g === 4) return graduate();
			if (r.step === 0) return g === 2 ? learn(0, (first + second) / 2) : learn(1, second);
			return g === 2 ? learn(1, second) : graduate();
		case 'relearning':
			if (g === 1) return relearn(RELEARN_STEP_MS);
			if (g === 2) return relearn(RELEARN_HARD_MS);
			return graduate();
		case 'review':
			if (g === 1) return { ...relearn(RELEARN_STEP_MS), lapses: r.lapses + 1 };
			return graduate();
	}
}

export function replayWord(record: FoldedRecord): Replayed {
	const items = sortedHistory(record);
	const undone = new Set<string>();
	for (const { data } of items)
		if (data.kind === 'undo' && typeof data.target === 'string') undone.add(data.target);
	let r: Replayed = NEW_CARD;
	for (const { id, at, data } of items) {
		if (data.kind !== 'review' || undone.has(id) || !isGrade(data.grade)) continue;
		const ms = Date.parse(at);
		if (!Number.isFinite(ms)) continue;
		r = applyGrade(r, data.grade, ms, typeof data.front === 'string' ? data.front : null, id);
	}
	return r;
}

export function dueAt(r: Replayed): number | null {
	if (r.state === 'learning' || r.state === 'relearning') return r.stepDueAt;
	if (r.state === 'review' && r.lastReviewAt !== null && r.intervalDays !== null)
		return addStudyDays(studyDayStart(r.lastReviewAt), r.intervalDays);
	return null;
}

export const isLeech = (r: Replayed) => r.lapses >= LEECH_LAPSES;

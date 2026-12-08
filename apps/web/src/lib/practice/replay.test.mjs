import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, MIN, T0, mkWord, review } from './test-records.mjs';
import { applyGrade, dueAt, isLeech, replayWord } from './replay.ts';
import { intervalDays, nextMemory } from './fsrs.ts';

const NEW = replayWord(mkWord('w'));

test('no reviews → new', () => {
	assert.equal(NEW.state, 'new');
	assert.equal(NEW.memory, null);
	assert.equal(NEW.reviewCount, 0);
	assert.equal(dueAt(NEW), null);
});

function at(grades) {
	let r = NEW;
	let t = T0;
	for (const g of grades) {
		r = applyGrade(r, g, t, null, 'id' + t);
		t += MIN;
	}
	return r;
}
const STEP0 = () => at([1]);
const STEP1 = () => at([3]);
const REVIEW = () => at([4]);
const RELEARN = () => applyGrade(REVIEW(), 1, T0 + 5 * DAY, null, 'x');

test('state table', () => {
	const cases = [
		// [from, grade, state, step, wait ms | null, graduates]
		['new', NEW, 1, 'learning', 0, MIN],
		['new', NEW, 2, 'learning', 0, 5.5 * MIN],
		['new', NEW, 3, 'learning', 1, 10 * MIN],
		['new', NEW, 4, 'review'],
		['step1', STEP1(), 1, 'learning', 0, MIN],
		['step1', STEP1(), 2, 'learning', 1, 10 * MIN],
		['step1', STEP1(), 3, 'review'],
		['step1', STEP1(), 4, 'review'],
		['relearn', RELEARN(), 1, 'relearning', 0, 10 * MIN],
		['relearn', RELEARN(), 2, 'relearning', 0, 15 * MIN],
		['relearn', RELEARN(), 3, 'review'],
		['relearn', RELEARN(), 4, 'review'],
		['review', REVIEW(), 1, 'relearning', 0, 10 * MIN],
		['review', REVIEW(), 2, 'review'],
		['review', REVIEW(), 3, 'review'],
		['review', REVIEW(), 4, 'review']
	];
	assert.equal(cases.length, 16);
	const t = T0 + 30 * DAY;
	for (const [name, from, g, state, step, wait] of cases) {
		const next = applyGrade(from, g, t, null, 'g');
		const label = `${name} grade ${g}`;
		assert.equal(next.state, state, label);
		assert.equal(next.lastReviewAt, t, label);
		assert.equal(next.reviewCount, from.reviewCount + 1, label);
		if (state === 'review') {
			assert.equal(next.stepDueAt, null, label);
			assert.equal(next.intervalDays, intervalDays(next.memory.s), label);
		} else {
			assert.equal(next.step, step, label);
			assert.equal(next.stepDueAt, t + wait, label);
			assert.equal(dueAt(next), t + wait, label);
		}
	}
	assert.equal(STEP0().step, 0);
	assert.equal(applyGrade(STEP0(), 3, T0 + 2 * MIN, null, 'g').step, 1);
	assert.equal(RELEARN().lapses, 1);
	assert.equal(applyGrade(RELEARN(), 1, T0 + 6 * DAY, null, 'g').lapses, 1);
});

test('every grade updates memory', () => {
	const a = at([3]);
	const b = at([3, 3]);
	assert.notDeepEqual(a.memory, b.memory);
});

test('undo removes its target even when ordered before it', () => {
	const rec = mkWord('w', [
		review(3, T0, { id: 'r1' }),
		{ kind: 'undo', target: 'r2', at: T0 + 30_000 },
		review(1, T0 + MIN, { id: 'r2' })
	]);
	const r = replayWord(rec);
	assert.equal(r.reviewCount, 1);
	assert.deepEqual(r.reviewIds, ['r1']);
	assert.equal(r.step, 1);
});

test('seen and saved items do not affect schedule', () => {
	const base = [review(3, T0, { id: 'r1' }), review(3, T0 + 10 * MIN, { id: 'r2' })];
	const plain = replayWord(mkWord('w', base));
	const noisy = replayWord(
		mkWord('w', [
			{ kind: 'saved', at: T0 - DAY, sentence: 'x' },
			...base,
			{ kind: 'seen', at: T0 + 5 * MIN, sentence: 'y' },
			{ kind: 'review', grade: 7, at: T0 + 6 * MIN },
			{ kind: 'mystery', at: T0 + 7 * MIN }
		])
	);
	assert.deepEqual(noisy, plain);
	assert.equal(plain.firstReviewAt, T0);
});

test('same result for any history order', () => {
	const items = [
		review(3, T0, { id: 'a1' }),
		review(3, T0 + 10 * MIN, { id: 'b1' }),
		review(3, T0 + 1 * DAY, { id: 'a2' }),
		review(1, T0 + 4 * DAY, { id: 'b2' }),
		review(3, T0 + 4 * DAY + 10 * MIN, { id: 'a3' }),
		review(4, T0 + 9 * DAY, { id: 'b3', front: 'h-x' })
	];
	const expected = replayWord(mkWord('w', items));
	assert.equal(expected.reviewCount, 6);
	assert.equal(expected.lapses, 1);
	assert.equal(expected.lastFrontId, 'h-x');
	for (let n = 0; n < 20; n++) {
		const shuffled = [...items].sort(() => Math.random() - 0.5);
		assert.deepEqual(replayWord(mkWord('w', shuffled)), expected);
	}
});

test('legacy record without saved history item', () => {
	const r = replayWord(mkWord('仮\0', [], { expression: '仮', reading: '' }));
	assert.equal(r.state, 'new');
	assert.equal(r.firstReviewAt, null);
});

test('lapses and leech', () => {
	let r = REVIEW();
	let t = T0 + DAY;
	for (let i = 0; i < 8; i++) {
		assert.equal(isLeech(r), false);
		r = applyGrade(r, 1, t, null, 'a' + i);
		r = applyGrade(r, 3, t + 10 * MIN, null, 'g' + i);
		t += 3 * DAY;
	}
	assert.equal(r.lapses, 8);
	assert.equal(isLeech(r), true);
});

test('a review-state card graded within a day of its last review uses the long-term formula', () => {
	// Learnt in the evening, graduated, then reviewed the next morning (10 h later).
	let r = NEW;
	r = applyGrade(r, 2, T0, null, 'a');
	r = applyGrade(r, 3, T0 + 6 * MIN, null, 'b');
	r = applyGrade(r, 3, T0 + 17 * MIN, null, 'c');
	assert.equal(r.state, 'review');
	const before = r.memory;
	const elapsed = (10 * 60 - 17) / (24 * 60);
	const next = applyGrade(r, 3, T0 + 10 * 60 * MIN, null, 'd');
	assert.deepEqual(next.memory, nextMemory(before, 3, elapsed, false));
	assert.notDeepEqual(next.memory, nextMemory(before, 3, elapsed, true));
	// A lapse the same way runs the forget formula, not the short-term one.
	const lapse = applyGrade(r, 1, T0 + 10 * 60 * MIN, null, 'e');
	assert.deepEqual(lapse.memory, nextMemory(before, 1, elapsed, false));
	assert.equal(lapse.state, 'relearning');
});

test('learning and relearning steps under a day use the short-term formula', () => {
	const a = applyGrade(NEW, 3, T0, null, 'a');
	const b = applyGrade(a, 3, T0 + 10 * MIN, null, 'b');
	assert.deepEqual(b.memory, nextMemory(a.memory, 3, 10 / (24 * 60), true));
	const relearn = RELEARN();
	const back = applyGrade(relearn, 3, T0 + 5 * DAY + 10 * MIN, null, 'c');
	assert.deepEqual(back.memory, nextMemory(relearn.memory, 3, 10 / (24 * 60), true));
});

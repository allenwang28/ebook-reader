import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, MIN, T0, mkWord, review, rowsOf, withItem } from './test-records.mjs';

process.env.TZ = 'America/Los_Angeles';
const { buildQueue, dueCount, nextWakeAt, savedAtMs } = await import('./queue.ts');
const { current, startSession, afterGrade } = await import('./session.ts');
const { studyDayStart, nextDayStart } = await import('./day.ts');

const NOW = T0 + 6 * 3_600_000; // 10:00 local
const keys = (cards) => cards.map((c) => c.key);
const saved = (at) => ({ kind: 'saved', at, sentence: 's' });
// graduated with Easy 10 days ago: due today. Later Easy reviews push it further out.
const dueReview = (key, extra = []) => mkWord(key, [review(4, NOW - 10 * DAY), ...extra]);

test('groups and their order', () => {
	const rows = rowsOf(
		mkWord('l2', [review(3, NOW - 5 * MIN)]), // step 1, due NOW+5m: ahead
		mkWord('l1', [review(1, NOW - 3 * MIN)]), // step 0 due NOW-2m
		mkWord('l0', [review(1, NOW - 4 * MIN)]), // due NOW-3m
		dueReview('ra'),
		mkWord('rb', [review(4, NOW - 30 * DAY)]), // more overdue → lower R → first
		mkWord('fb', [saved(NOW - 2 * DAY)]),
		mkWord('fa', [saved(NOW - DAY)]),
		mkWord('fc', [], {}), // legacy, saved stamp T0 - DAY
		mkWord('later', [review(4, NOW - 2 * 3_600_000)]) // reviewed today: not due
	);
	const q = buildQueue(rows, NOW);
	assert.deepEqual(keys(q.learning), ['l0', 'l1']);
	assert.deepEqual(keys(q.learningAhead), ['l2']);
	assert.deepEqual(keys(q.review), ['rb', 'ra']);
	assert.deepEqual(keys(q.fresh), ['fb', 'fc', 'fa']);
	assert.equal(savedAtMs(rows.get('fc')), T0 - DAY);
	// later, l0, l1, l2 were introduced today
	assert.equal(q.newLeft, 6);
	assert.equal(dueCount(q), 2 + 2 + 3);
});

test('suspended and unsaved words are excluded', () => {
	const rows = rowsOf(
		mkWord('s', [], { suspended: true }),
		mkWord('u', [], { saved: false }),
		mkWord('back', [], { suspended: false }),
		dueReview('rs', []),
		mkWord('rs2', [review(4, NOW - 10 * DAY)], { suspended: true })
	);
	const q = buildQueue(rows, NOW);
	assert.deepEqual(keys(q.fresh), ['back']);
	assert.deepEqual(keys(q.review), ['rs']);
});

test('newLeft counts suspended and unsaved words introduced today', () => {
	const rows = rowsOf(
		mkWord('a', [review(3, NOW - MIN)], { suspended: true }),
		mkWord('b', [review(3, NOW - MIN)], { saved: false }),
		mkWord('c', [review(3, NOW - MIN)])
	);
	assert.equal(buildQueue(rows, NOW).newLeft, 7);
});

test('an undone first review frees its slot', () => {
	let rows = rowsOf(mkWord('a', [review(3, NOW - MIN, { id: 'r1' })]));
	assert.equal(buildQueue(rows, NOW).newLeft, 9);
	rows = withItem(rows, 'a', { kind: 'undo', target: 'r1', at: NOW });
	const q = buildQueue(rows, NOW);
	assert.equal(q.newLeft, 10);
	assert.deepEqual(keys(q.fresh), ['a']);
});

test('a first review at 03:59 belongs to yesterday', () => {
	const dayStart = studyDayStart(NOW);
	const rows = rowsOf(
		mkWord('y', [review(4, dayStart - MIN)]),
		mkWord('t', [review(4, dayStart)])
	);
	assert.equal(buildQueue(rows, NOW).newLeft, 9);
});

function serveAll(rows, t, grade = 4) {
	let s = startSession(rows, t);
	const served = new Set();
	for (let card = current(s); card; card = current(s)) {
		served.add(card.key);
		t += 1000;
		rows = withItem(rows, card.key, review(grade, t));
		s = afterGrade(s, card.key, grade, rows, t);
	}
	return served;
}

test('badge equals what a session serves', () => {
	const words = [
		mkWord('l0', [review(1, NOW - 4 * MIN)]),
		mkWord('ahead', [review(3, NOW - 5 * MIN)]),
		dueReview('ra'),
		dueReview('rb'),
		mkWord('s', [], { suspended: true })
	];
	for (let i = 0; i < 12; i++) words.push(mkWord('f' + String(i).padStart(2, '0'), [saved(NOW - DAY + i)]));
	const rows = rowsOf(...words);
	const count = dueCount(buildQueue(rows, NOW));
	assert.equal(count, 1 + 2 + 8);
	assert.equal(serveAll(rows, NOW).size, count);
});

test('a word only due ahead gives a badge of 0', () => {
	const rows = rowsOf(mkWord('ahead', [review(3, NOW - 5 * MIN)]));
	const q = buildQueue(rows, NOW);
	assert.equal(q.learningAhead.length, 1);
	assert.equal(dueCount(q), 0);
});

test('nextWakeAt', () => {
	const pending = rowsOf(dueReview('r'), mkWord('ahead', [review(3, NOW - 5 * MIN)]));
	assert.equal(nextWakeAt(pending, NOW), NOW + 5 * MIN);
	const none = rowsOf(mkWord('x', [review(4, NOW - MIN)]), mkWord('f'));
	assert.equal(nextWakeAt(none, NOW), nextDayStart(NOW));
	assert.equal(nextWakeAt(new Map(), NOW), nextDayStart(NOW));
});

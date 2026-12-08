import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, MIN, T0, mkWord, review, rowsOf, withField, withItem } from './test-records.mjs';

process.env.TZ = 'America/Los_Angeles';
const {
	afterGrade,
	afterSuspend,
	afterUndo,
	current,
	lastAction,
	progress,
	startSession,
	syncSession,
	tally
} = await import('./session.ts');

const NOW = T0 + 6 * 3_600_000;
const dueReviews = (n) =>
	Array.from({ length: n }, (_, i) =>
		mkWord('r' + String(i).padStart(2, '0'), [review(4, NOW - 10 * DAY - i * 1000)])
	);

function grade(state, g, id = undefined) {
	const card = current(state.s);
	state.t += 1000;
	state.rows = withItem(state.rows, card.key, review(g, state.t, id ? { id } : {}));
	state.s = afterGrade(state.s, card.key, g, state.rows, state.t, id);
	return card.key;
}
const begin = (rows, t = NOW) => ({ rows, t, s: startSession(rows, t) });

test('25 due reviews → exactly 20 distinct words served', () => {
	const st = begin(rowsOf(...dueReviews(25)));
	const seen = new Set();
	while (current(st.s)) seen.add(grade(st, 4));
	assert.equal(seen.size, 20);
	assert.deepEqual(progress(st.s), { done: 20, total: 20, repeats: 0 });
	assert.deepEqual(tally(st.s), { 1: 0, 2: 0, 3: 0, 4: 20 });
});

test('learn-ahead serves a 10-minute step immediately when nothing else is due', () => {
	const st = begin(rowsOf(mkWord('n')));
	assert.equal(grade(st, 3), 'n'); // → step 1, due in 10 min
	assert.equal(current(st.s)?.key, 'n');
	assert.deepEqual(progress(st.s), { done: 1, total: 1, repeats: 1 });
	grade(st, 3);
	assert.equal(current(st.s), null);
	assert.deepEqual(progress(st.s), { done: 1, total: 1, repeats: 0 });
});

test('after 20 distinct words, pending re-shows are still served, then the session ends', () => {
	const st = begin(rowsOf(...dueReviews(25)));
	const first = grade(st, 1); // lapse → relearning, 10 min
	for (let i = 0; i < 19; i++) grade(st, 4);
	assert.equal(progress(st.s).done, 20);
	assert.equal(current(st.s)?.key, first);
	grade(st, 3);
	assert.equal(current(st.s), null);
});

test('undo restores the word as current and rolls back the tally', () => {
	const st = begin(rowsOf(mkWord('a', [], {}), mkWord('b', [], {})));
	const before = progress(st.s);
	const key = grade(st, 4, 'rev-a');
	assert.deepEqual(lastAction(st.s), {
		key: 'a',
		grade: 4,
		reviewId: 'rev-a',
		firstInSession: true
	});
	assert.equal(current(st.s)?.key, 'b');
	st.rows = withItem(st.rows, key, { kind: 'undo', target: 'rev-a', at: st.t + 1 });
	st.s = afterUndo(st.s, st.rows, st.t + 1);
	assert.equal(current(st.s)?.key, 'a');
	assert.equal(current(st.s)?.r.reviewCount, 0);
	assert.deepEqual(tally(st.s), { 1: 0, 2: 0, 3: 0, 4: 0 });
	assert.deepEqual(progress(st.s), before);
	assert.equal(lastAction(st.s), null);
});

test('undoing a repeat grade leaves done and total unchanged', () => {
	const st = begin(rowsOf(mkWord('a')));
	grade(st, 3); // step 1
	const before = progress(st.s);
	grade(st, 1, 'again'); // repeat → step 0
	assert.equal(lastAction(st.s).firstInSession, false);
	st.rows = withItem(st.rows, 'a', { kind: 'undo', target: 'again', at: st.t + 1 });
	st.s = afterUndo(st.s, st.rows, st.t + 1);
	assert.deepEqual(progress(st.s), before);
	assert.deepEqual(tally(st.s), { 1: 0, 2: 0, 3: 1, 4: 0 });
	assert.equal(current(st.s)?.r.step, 1);
});

test('afterSuspend drops the word and serves the next', () => {
	const st = begin(rowsOf(mkWord('a'), mkWord('b')));
	assert.equal(current(st.s)?.key, 'a');
	st.rows = withField(st.rows, 'a', 'suspended', true, st.t);
	st.s = afterSuspend(st.s, 'a', st.rows, st.t);
	assert.equal(current(st.s)?.key, 'b');
	assert.deepEqual(progress(st.s), { done: 0, total: 1, repeats: 0 });
});

test('a suspended word in learning no longer counts as a repeat', () => {
	const st = begin(rowsOf(mkWord('a')));
	grade(st, 3);
	assert.equal(progress(st.s).repeats, 1);
	st.rows = withField(st.rows, 'a', 'suspended', true, st.t);
	st.s = afterSuspend(st.s, 'a', st.rows, st.t);
	assert.equal(current(st.s), null);
	assert.deepEqual(progress(st.s), { done: 1, total: 1, repeats: 0 });
});

test('undoing the first review on the day’s last new slot gives the slot back and the word comes first', () => {
	const words = Array.from({ length: 12 }, (_, i) => mkWord('n' + String(i).padStart(2, '0')));
	const st = begin(rowsOf(...words));
	for (let i = 0; i < 9; i++) grade(st, 4);
	const last = grade(st, 4, 'tenth'); // the 10th new word of the day
	assert.equal(current(st.s), null, 'cap reached');
	st.rows = withItem(st.rows, last, { kind: 'undo', target: 'tenth', at: st.t + 1 });
	st.s = afterUndo(st.s, st.rows, st.t + 1);
	assert.equal(current(st.s)?.key, last);
	assert.equal(grade(st, 4), last);
	assert.equal(current(st.s), null);
});

test('syncSession refreshes the current card when it is still due', () => {
	const st = begin(rowsOf(...dueReviews(2)));
	const key = current(st.s).key;
	// another device saw the word again: still due, record changed
	const rows = withItem(st.rows, key, { kind: 'seen', at: st.t, sentence: 'new' });
	const next = syncSession(st.s, rows, st.t);
	assert.equal(current(next).key, key);
	assert.equal(current(next).record, rows.get(key));
	assert.equal(syncSession(next, rows, st.t), next, 'no change → same session');
});

test('syncSession advances when another device reviewed, suspended or unsaved the card', () => {
	for (const change of ['review', 'suspended', 'unsaved']) {
		const st = begin(rowsOf(...dueReviews(3)));
		const key = current(st.s).key;
		const rows =
			change === 'review'
				? withItem(st.rows, key, review(3, st.t))
				: withField(
						st.rows,
						key,
						change === 'suspended' ? 'suspended' : 'saved',
						change === 'suspended',
						st.t
					);
		const next = syncSession(st.s, rows, st.t + 1);
		assert.ok(current(next), change);
		assert.notEqual(current(next).key, key, change);
		assert.deepEqual(progress(next), { done: 0, total: 1, repeats: 0 }, change);
	}
});

test('syncSession keeps a graded word that came back in learn-ahead', () => {
	const st = begin(rowsOf(mkWord('n')));
	grade(st, 3); // step 1, due in 10 min, served ahead
	const rows = withItem(st.rows, 'n', { kind: 'seen', at: st.t, sentence: 'x' });
	assert.equal(current(syncSession(st.s, rows, st.t + 1)).key, 'n');
});

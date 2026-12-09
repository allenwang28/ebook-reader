import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, MIN, T0, mkWord, review } from './test-records.mjs';
import { applyGrade, replayWord } from './replay.ts';
import {
	formatInterval,
	lookedUpAgain,
	otherSentences,
	pickFront,
	previewMs,
	sourcesOf
} from './card.ts';

const item = (kind, at, sentence, surface = '', extra = {}) => ({
	kind,
	at,
	sentence,
	surface,
	book: '',
	app: 'reader',
	...extra
});
const withReviews = (record, n, lastFront = null) => {
	let r = replayWord(record);
	for (let i = 0; i < n; i++) r = applyGrade(r, 3, T0 + i * MIN, i === n - 1 ? lastFront : null, 'x' + i);
	return r;
};

test('front rotates over the sentences by review count', () => {
	const rec = mkWord('猫\0ねこ', [
		item('saved', T0, 'A猫。', '猫', { id: 's1' }),
		item('seen', T0 + 1, 'B猫。', '猫', { id: 's2' }),
		item('seen', T0 + 2, 'C猫。', '猫', { id: 's3' })
	]);
	const fronts = [0, 1, 2, 3].map((n) => pickFront(rec, withReviews(rec, n)).sentence);
	assert.deepEqual(fronts, ['A猫。', 'B猫。', 'C猫。', 'A猫。']);
	assert.equal(pickFront(rec, withReviews(rec, 0)).itemId, 's1');
});

test('duplicates collapse to the earliest and the repeat skip compares text', () => {
	const rec = mkWord('猫\0ねこ', [
		item('saved', T0, 'A猫。', '猫', { id: 's1' }),
		item('seen', T0 + 1, 'A猫。', '猫', { id: 's2' }),
		item('seen', T0 + 2, 'B猫。', '猫', { id: 's3' })
	]);
	assert.deepEqual(otherSentences(rec, pickFront(rec, withReviews(rec, 0))), ['B猫。']);
	// review 2 → index 0 ("A"), but the last front was s2 whose text is also "A" → skip to "B"
	const front = pickFront(rec, withReviews(rec, 2, 's2'));
	assert.equal(front.sentence, 'B猫。');
	assert.equal(front.itemId, 's3');
});

test('marking uses the surface, then the expression, else shows the word below', () => {
	const surface = mkWord('食べる\0たべる', [item('saved', T0, 'もう食べた。', '食べた')]);
	assert.deepEqual(pickFront(surface, replayWord(surface)).mark, [2, 5]);
	const viaExpr = mkWord('食べる\0たべる', [item('saved', T0, 'x食べるy', '食べちゃう')]);
	assert.deepEqual(pickFront(viaExpr, replayWord(viaExpr)).mark, [1, 4]);
	const below = mkWord('食べる\0たべる', [item('saved', T0, 'ご飯だ。', '食った')]);
	assert.deepEqual(
		{ ...pickFront(below, replayWord(below)), itemId: null },
		{ itemId: null, sentence: 'ご飯だ。', mark: null, wordBelow: true }
	);
});

test('an empty surface is ignored', () => {
	const rec = mkWord('犬\0いぬ', [item('saved', T0, '白い犬', '')]);
	assert.deepEqual(pickFront(rec, replayWord(rec)).mark, [2, 3]);
});

test('no sentence → the word alone', () => {
	const rec = mkWord('犬\0', [item('saved', T0, '')], { expression: '犬', reading: '' });
	assert.deepEqual(pickFront(rec, replayWord(rec)), {
		itemId: null,
		sentence: '犬',
		mark: [0, 1],
		wordBelow: false
	});
	const legacy = mkWord('鳥\0とり');
	assert.equal(pickFront(legacy, replayWord(legacy)).sentence, '鳥');
});

test('sources omit empty titles, most recent first; look-up count', () => {
	const rec = mkWord('犬\0いぬ', [
		item('saved', T0, 'a', '', { book: 'Book One' }),
		item('seen', T0 + DAY, 'b', '', { book: '' }),
		item('seen', T0 + 2 * DAY, 'c', '', { book: 'Clip', app: 'video' }),
		item('seen', T0 + 3 * DAY, 'd', '', { book: 'Book One' }),
		review(3, T0 + 4 * DAY)
	]);
	assert.deepEqual(sourcesOf(rec), [
		{ app: 'reader', title: 'Book One', lastAt: T0 + 3 * DAY },
		{ app: 'video', title: 'Clip', lastAt: T0 + 2 * DAY }
	]);
	assert.equal(lookedUpAgain(rec), 3);
	assert.deepEqual(sourcesOf(mkWord('x')), []);
});

test('sources keep vn separate from reader and video', () => {
	const rec = mkWord('犬\0いぬ', [
		item('saved', T0, 'a', '', { book: 'Story' }),
		item('seen', T0 + DAY, 'b', '', { book: 'Story', app: 'vn' }),
		item('seen', T0 + 2 * DAY, 'c', '', { book: 'Story', app: 'video' })
	]);
	assert.deepEqual(sourcesOf(rec), [
		{ app: 'video', title: 'Story', lastAt: T0 + 2 * DAY },
		{ app: 'vn', title: 'Story', lastAt: T0 + DAY },
		{ app: 'reader', title: 'Story', lastAt: T0 }
	]);
});

test('formatInterval', () => {
	const cases = [
		[60_000, '1m'],
		[330_000, '5.5m'],
		[600_000, '10m'],
		[900_000, '15m'],
		[3_600_000, '1h'],
		[3 * 3_600_000, '3h'],
		[5.5 * 3_600_000, '5.5h'],
		[86_400_000, '1d'],
		[4 * 86_400_000, '4d'],
		[90 * 86_400_000, '3mo'],
		[365 * 86_400_000, '1y']
	];
	for (const [ms, text] of cases) assert.equal(formatInterval(ms), text, String(ms));
});

test('previewMs of a review result is whole days, not time to 04:00', () => {
	const late = T0 + 11 * 3_600_000; // 23:00 UTC
	const next = applyGrade(replayWord(mkWord('x')), 4, late, null, 'p');
	assert.equal(previewMs(next, late), next.intervalDays * DAY);
	const step = applyGrade(replayWord(mkWord('x')), 3, late, null, 'p');
	assert.equal(previewMs(step, late), 10 * MIN);
});

test('dueText for the word list', async () => {
	const { dueText } = await import('./card.ts');
	const { addStudyDays, studyDayStart } = await import('./day.ts');
	const now = T0;
	const at = (r) => dueText(r, now);
	assert.equal(at(replayWord(mkWord('x'))), 'new');
	assert.equal(at(applyGrade(replayWord(mkWord('x')), 3, now, null, 'a')), 'learning');
	const graduated = applyGrade(replayWord(mkWord('x')), 4, now, null, 'a'); // 8 days
	assert.equal(at(graduated), `due in ${graduated.intervalDays} days`);
	const day = studyDayStart(now);
	const due = (days) => ({ ...graduated, lastReviewAt: addStudyDays(day, days - graduated.intervalDays) });
	assert.equal(at(due(1)), 'due tomorrow');
	assert.equal(at(due(0)), 'due today');
	assert.equal(at(due(-3)), 'due today');
});

test('nextCardText labels by local calendar date', async () => {
	const { nextCardText } = await import('./card.ts');
	const local = (d, h, m = 0) => new Date(2026, 0, d, h, m).getTime();
	const night = local(6, 2, 30);
	assert.match(nextCardText(local(6, 4), night), /^today, /);
	assert.match(nextCardText(local(6, 23), night), /^today, /);
	assert.match(nextCardText(local(7, 4), night), /^tomorrow, /);
	assert.match(nextCardText(local(7, 4), local(6, 22)), /^tomorrow, /);
	assert.doesNotMatch(nextCardText(local(14, 4), night), /^(today|tomorrow)/);
	assert.match(nextCardText(local(14, 4), night), /14/);
});

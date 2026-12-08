import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { writable } from 'svelte/store';
import { DAY, MIN, T0, mkWord, review, rowsOf } from './test-records.mjs';

process.env.TZ = 'America/Los_Angeles';
const { createDueCountStore } = await import('./due.ts');
const { nextDayStart } = await import('./day.ts');

test('the count follows the clock without any record change', () => {
	mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 + 6 * 3_600_000 });
	try {
		const start = Date.now();
		const words = writable(
			rowsOf(
				mkWord('step', [review(3, start - 5 * MIN)]), // learning: due at start + 5m
				mkWord('tomorrow', [review(4, start - 7 * DAY)]) // review: due tomorrow 04:00
			)
		);
		const store = createDueCountStore(words, () => Date.now());
		const seen = [];
		const stop = store.subscribe((n) => seen.push(n));
		assert.deepEqual(seen, [0]);
		mock.timers.tick(5 * MIN);
		assert.equal(seen.at(-1), 1);
		const fourAm = nextDayStart(start);
		mock.timers.tick(fourAm - Date.now() - 1);
		assert.equal(seen.at(-1), 1);
		mock.timers.tick(1);
		assert.equal(seen.at(-1), 2);
		// and when records change, it recounts immediately
		words.set(new Map());
		assert.equal(seen.at(-1), 0);
		stop();
	} finally {
		mock.timers.reset();
	}
});

test('it re-arms at the exact due time', () => {
	mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 + 6 * 3_600_000 });
	try {
		const start = Date.now();
		const words = writable(rowsOf(mkWord('step', [review(3, start - 5 * MIN)])));
		const seen = [];
		const stop = createDueCountStore(words, () => Date.now()).subscribe((n) => seen.push(n));
		mock.timers.tick(5 * MIN - 1);
		assert.deepEqual(seen.at(-1), 0);
		mock.timers.tick(1);
		assert.deepEqual(seen.at(-1), 1);
		stop();
	} finally {
		mock.timers.reset();
	}
});

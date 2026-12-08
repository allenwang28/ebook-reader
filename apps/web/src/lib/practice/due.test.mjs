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

test('it recounts when the page becomes visible', () => {
	mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 + 6 * 3_600_000 });
	const listeners = new Map();
	const doc = {
		visibilityState: 'hidden',
		addEventListener: (type, fn) => listeners.set(type, fn),
		removeEventListener: (type, fn) => listeners.get(type) === fn && listeners.delete(type)
	};
	globalThis.document = doc;
	try {
		const start = Date.now();
		const words = writable(rowsOf(mkWord('step', [review(3, start - 5 * MIN)])));
		let clock = start;
		const seen = [];
		const stop = createDueCountStore(words, () => clock).subscribe((n) => seen.push(n));
		assert.equal(seen.at(-1), 0);
		// Timers are frozen while the phone sleeps; the clock is not.
		clock = start + 6 * MIN;
		listeners.get('visibilitychange')();
		assert.equal(seen.at(-1), 0, 'hidden: no recount');
		doc.visibilityState = 'visible';
		listeners.get('visibilitychange')();
		assert.equal(seen.at(-1), 1);
		stop();
		assert.equal(listeners.has('visibilitychange'), false, 'listener removed');
	} finally {
		delete globalThis.document;
		mock.timers.reset();
	}
});

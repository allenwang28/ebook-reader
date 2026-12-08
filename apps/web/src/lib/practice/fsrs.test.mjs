import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { W, MAX_INTERVAL, RETENTION } from './config.ts';
import { initMemory, intervalDays, nextMemory, retrievability } from './fsrs.ts';

const golden = JSON.parse(readFileSync(new URL('./fsrs-vectors.json', import.meta.url), 'utf8'));
const close = (actual, expected, what) =>
	assert.ok(
		Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)),
		`${what}: ${actual} vs ${expected}`
	);

test('weights and settings match the vectors', () => {
	assert.deepEqual(W, golden.weights);
	assert.equal(RETENTION, golden.retention);
	assert.equal(MAX_INTERVAL, golden.maxInterval);
});

test('golden vectors', () => {
	for (const { sequence, steps } of golden.vectors) {
		let m = null;
		steps.forEach(({ grade, elapsedDays, s, d, intervalDays: ivl }, i) => {
			m = i === 0 ? initMemory(grade) : nextMemory(m, grade, elapsedDays, elapsedDays < 1);
			close(m.s, s, `${sequence} #${i} s`);
			close(m.d, d, `${sequence} #${i} d`);
			assert.equal(intervalDays(m.s), ivl, `${sequence} #${i} interval`);
		});
	}
});

test('retrievability is 1 right after a review', () => {
	assert.equal(retrievability(0, 3.7), 1);
	assert.ok(retrievability(10, 3.7) < 0.9);
});

test('interval is capped at the maximum', () => {
	assert.equal(intervalDays(1e6), 365);
	assert.equal(intervalDays(0.001), 1);
});

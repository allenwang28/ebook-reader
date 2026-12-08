import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextLocalTimestamp, normalizeAt } from './index.ts';

test('timestamps are canonical and strictly increasing', () => {
	let prev = '';
	for (let i = 0; i < 1000; i++) {
		const t = nextLocalTimestamp();
		assert.equal(normalizeAt(t), t);
		assert.ok(t > prev, `${t} > ${prev}`);
		prev = t;
	}
});

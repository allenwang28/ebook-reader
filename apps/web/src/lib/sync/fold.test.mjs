import test from 'node:test';
import assert from 'node:assert/strict';
import { foldEntries, sortedHistory, isLive } from './fold.ts';

const event = (id, at, op, data) => ({ type: 'item', key: 'one', device: 'd', id, at, op, data });
const fold = (events) => foldEntries(events).get('item').get('one');
test('fields, tombstones and history converge in any order including repeats', () => {
	const events = [
		event('a', '1', 'set', { a: 1, b: 2 }),
		event('b', '2', 'set', { b: null, c: 3 }),
		event('c', '3', 'delete'),
		event('d', '4', 'set', { a: 4 }),
		event('y', '1', 'append', {}),
		event('x', '3', 'append', {})
	];
	const expected = fold(events);
	assert.deepEqual(Object.keys(expected.fields), ['a']);
	assert.equal(expected.fields.a.value, 4);
	assert.deepEqual(
		sortedHistory(expected).map((e) => e.id),
		['y', 'x']
	);
	for (let i = 0; i < events.length; i++) {
		const perm = [...events.slice(i), ...events.slice(0, i)].reverse();
		assert.deepEqual(fold([...perm, ...perm]), expected);
	}
	assert.equal(isLive(fold([events[0], events[2], events[5]])), false);
});
test('ties compare by ASCII id, explicit null survives, and field names are opaque', () => {
	const a = event('a', '1', 'set', { x: 1 }),
		b = event('b', '1', 'set', JSON.parse('{"x":null,"__proto__":2}'));
	for (const order of [
		[a, b],
		[b, a]
	]) {
		const row = fold(order);
		assert.equal(row.fields.x.value, null);
		assert.equal(row.fields.__proto__.value, 2);
		assert.ok(isLive(row));
	}
});

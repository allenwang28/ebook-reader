import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { openDB, deleteDB } from 'idb';
import { get } from 'svelte/store';
import {
	configureSync,
	init,
	openSyncDb,
	entryBytes,
	sync,
	_resetStoreForTests,
	_resetSyncForTests
} from './index.ts';
import { savedWords, saveKey } from '../lookup/saves.ts';
const at = '2020-01-01T00:00:00Z';
beforeEach(async () => {
	await _resetSyncForTests();
	await _resetStoreForTests();
	await deleteDB('ttsu-sync');
	await deleteDB('ttsu-saves');
	configureSync({ migrateLegacy: true });
});
async function legacy(pending = []) {
	const old = await openDB('ttsu-saves', 1, {
		upgrade(db) {
			db.createObjectStore('saved', { keyPath: 'key' });
			db.createObjectStore('outbox', { autoIncrement: true });
		}
	});
	for (const expression of ['A', 'B'])
		await old.put('saved', { expression, reading: '', at, key: saveKey(expression, '') });
	for (const e of pending) await old.add('outbox', { reading: '', at, ...e });
	old.close();
}
test('absent legacy database stays absent', async () => {
	await init();
	assert.equal(await (await openSyncDb()).get('meta', 'legacyMigrated'), true);
	assert.ok(!(await indexedDB.databases()).some((d) => d.name === 'ttsu-saves'));
});
test('seed and convert pending actions atomically, fit envelope, tolerate replay', async () => {
	await legacy([
		{ id: 'c', expression: 'C', op: 'save', sentence: 'x'.repeat(8090) },
		{ id: 'b', expression: 'B', op: 'unsave' },
		{ id: 's', expression: 'A', op: 'seen' }
	]);
	const db = await openSyncDb();
	await db.add('outbox', {
		id: 's',
		at: '2020-01-01T00:00:00.000Z',
		op: 'append',
		device: 'd',
		type: 'word',
		key: 'A\0',
		data: { kind: 'seen' }
	});
	await init();
	assert.equal(get(savedWords).get(saveKey('A', '')).at, '2020-01-01T00:00:00.000Z');
	assert.equal(get(savedWords).has(saveKey('B', '')), false);
	assert.equal(get(savedWords).has(saveKey('C', '')), true);
	const entries = await db.getAll('outbox');
	assert.deepEqual(
		entries.map((e) => e.id),
		['s', 'c', 'c-h', 'b']
	);
	assert.ok(entries.every((e) => entryBytes(e) <= 8192));
	assert.equal(entries[2].data.app, 'reader');
	assert.equal(await db.get('meta', 'seeded'), true);
});
test('full pull removes stale offline seed', async () => {
	await legacy();
	await init();
	assert.equal(get(savedWords).size, 2);
	await sync({
		pull: true,
		fetch: async () => new Response('', { headers: { 'X-Log-Last': '0' } })
	});
	assert.equal(get(savedWords).size, 0);
	assert.equal(await (await openSyncDb()).get('meta', 'seeded'), false);
});
test('legacy rows omit undefined fields and corrupt rows are skipped', async () => {
	await legacy([
		{ id: 'bad1', expression: 'X', op: 'bogus' },
		{ expression: 'Y', op: 'save' },
		{ id: 'bad2', op: 'save' },
		{ id: 'ok', expression: 'C', op: 'save' }
	]);
	await init();
	const entries = await (await openSyncDb()).getAll('outbox');
	assert.deepEqual(
		entries.map((e) => e.id),
		['ok', 'ok-h']
	);
	assert.deepEqual(entries[0].data, { saved: true, expression: 'C', reading: '' });
	assert.ok(!('gloss' in entries[0].data) && !('dictionaries' in entries[0].data));
	assert.equal(get(savedWords).has(saveKey('C', '')), true);
});

import 'fake-indexeddb/auto';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { deleteDB } from 'idb';
import { get } from 'svelte/store';
import {
	init,
	getDeviceId,
	records,
	write,
	openSyncDb,
	_resetStoreForTests,
	_closeDbForTests
} from './store.ts';

beforeEach(async () => {
	await _resetStoreForTests();
	await deleteDB('ttsu-sync');
});
const entry = {
	id: 'a',
	at: '2020-01-01T00:00:00.000Z',
	type: 'word',
	key: 'x',
	op: 'set',
	device: 'd',
	data: { x: 1 }
};
test('atomic writes deduplicate ids, recover closed handles and reload live rows', async () => {
	const id = await getDeviceId();
	_closeDbForTests();
	await write([entry, { ...entry, id: 'b', op: 'append' }, entry]);
	await write([{ ...entry, key: 'gone', id: 'c', op: 'delete', data: undefined }]);
	assert.equal(await (await openSyncDb()).count('outbox'), 3);
	await _resetStoreForTests();
	assert.equal(await getDeviceId(), id);
	assert.deepEqual([...get(records('word')).keys()], ['x']);
	assert.equal(get(records('word')).get('x').history.b.id, 'b');
});
test('failed initialization can retry and double write failure cannot publish a row', async () => {
	const original = indexedDB.open;
	try {
		indexedDB.open = () => {
			throw new Error('open failed');
		};
		await assert.rejects(init());
		indexedDB.open = original;
		await init();
		_closeDbForTests();
		indexedDB.open = () => {
			throw new Error('open failed');
		};
		await assert.rejects(write([entry]));
		assert.equal(get(records('word')).size, 0);
	} finally {
		indexedDB.open = original;
	}
});

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { deleteDB } from 'idb';
import { get } from 'svelte/store';
import {
	_resetStoreForTests,
	_setAutoSyncForTests,
	normalizeAt,
	openSyncDb,
	records
} from '../sync/index.ts';
import { saveKey, setWordSaved } from '../lookup/saves.ts';
import { recordReview, recordUndo, setSuspended } from './actions.ts';
import { replayWord } from './replay.ts';

beforeEach(async () => {
	await _resetStoreForTests();
	await deleteDB('ttsu-sync');
	_setAutoSyncForTests(false);
});
const outbox = async () => (await openSyncDb()).getAll('outbox');
const head = (expression, reading) => ({
	expression,
	reading,
	reasons: [],
	exact: true,
	frequency: null,
	pitches: [],
	isName: false,
	collapsed: false,
	blocks: []
});

test('each action writes exactly one word entry of the right shape', async () => {
	const id = await recordReview('k', 3, 'h1');
	await recordUndo('k', id);
	await setSuspended('k', true);
	const [review, undo, suspend] = await outbox();
	assert.equal((await outbox()).length, 3);
	for (const e of [review, undo, suspend]) {
		assert.equal(e.type, 'word');
		assert.equal(e.key, 'k');
		assert.equal(normalizeAt(e.at), e.at);
		assert.ok(e.device);
	}
	assert.equal(review.id, id);
	assert.equal(review.op, 'append');
	assert.deepEqual(review.data, { kind: 'review', grade: 3, app: 'reader', front: 'h1' });
	assert.equal(undo.op, 'append');
	assert.deepEqual(undo.data, { kind: 'undo', target: id });
	assert.equal(suspend.op, 'set');
	assert.deepEqual(suspend.data, { suspended: true });
	assert.ok(review.at < undo.at && undo.at < suspend.at);
});

test('a review then its undo replays as no reviews', async () => {
	await setWordSaved(head('犬', 'いぬ'), true, { book: 'B', sentence: 'S', surface: '犬' });
	const key = saveKey('犬', 'いぬ');
	const id = await recordReview(key, 4, null);
	assert.equal(replayWord(get(records('word')).get(key)).reviewCount, 1);
	await recordUndo(key, id);
	assert.equal(replayWord(get(records('word')).get(key)).reviewCount, 0);
});

test('unsave and re-save clears suspension; a plain re-save is a no-op', async () => {
	const h = head('猫', 'ねこ');
	const key = saveKey('猫', 'ねこ');
	const ctx = { book: 'B', sentence: 'S', surface: '猫' };
	await setWordSaved(h, true, ctx);
	await setSuspended(key, true);
	assert.equal(get(records('word')).get(key).fields.suspended.value, true);
	const before = (await outbox()).length;
	await setWordSaved(h, true, ctx);
	assert.equal((await outbox()).length, before);
	await setWordSaved(h, false, ctx);
	await setWordSaved(h, true, ctx);
	assert.equal(get(records('word')).get(key).fields.suspended.value, false);
});

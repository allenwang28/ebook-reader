import 'fake-indexeddb/auto';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteDB } from 'idb';
import { get } from 'svelte/store';
import {
	sync,
	startSyncTriggers,
	_setDefaultFetchForTests,
	_resetSyncForTests,
	write,
	records,
	getDeviceId,
	openSyncDb,
	_setAutoSyncForTests,
	_closeDbForTests,
	_resetStoreForTests
} from './index.ts';

beforeEach(async () => {
	await _resetSyncForTests();
	await _resetStoreForTests();
	await deleteDB('ttsu-sync');
	_setAutoSyncForTests(false);
});
const entry = (id, device = 'other') => ({
	id,
	device,
	at: '2020-01-01T00:00:00.000Z',
	type: 'word',
	key: id,
	op: 'set',
	data: { saved: true }
});
const page = (rows, last) =>
	new Response(rows.map((e) => JSON.stringify(e)).join('\n'), {
		headers: { 'X-Log-Last': String(last) }
	});
function server(initial = [], size = 1000) {
	const rows = [],
		posts = [],
		gets = [];
	const add = (e) => {
		if (!rows.some((r) => r.id === e.id)) rows.push({ ...e, seq: rows.length + 1 });
	};
	initial.forEach(add);
	const fetch = async (url, opts) => {
		if (opts.method === 'POST') {
			assert.equal(opts.headers['Content-Type'], 'application/x-ndjson');
			const batch = opts.body
				.trimEnd()
				.split('\n')
				.map((s) => JSON.parse(s));
			assert.ok(batch.every((e) => !('seq' in e)));
			posts.push(batch.map((e) => e.id));
			batch.forEach(add);
			return Response.json({ last: rows.length });
		}
		const q = new URL(url, 'http://test').searchParams,
			after = Number(q.get('after'));
		gets.push([after, q.get('at')]);
		if (after > rows.length || (q.has('at') && rows[after - 1]?.id !== q.get('at')))
			return new Response('', { status: 409, headers: { 'X-Log-Last': String(rows.length) } });
		return page(rows.slice(after, after + size), rows.length);
	};
	return { fetch, rows, posts, gets };
}

test('push batches, keeps failed entries, retries closed handle on ack', async () => {
	await write(Array.from({ length: 205 }, (_, i) => entry(String(i))));
	await sync({ fetch: async () => new Response('', { status: 500 }) });
	assert.equal(await (await openSyncDb()).count('outbox'), 205);
	const s = server();
	await sync({
		fetch: (...args) => {
			_closeDbForTests();
			return s.fetch(...args);
		}
	});
	assert.deepEqual(
		s.posts.map((p) => p.length),
		[200, 5]
	);
	assert.equal(await (await openSyncDb()).count('outbox'), 0);
});
test('lost POST reply is acknowledged by first pull, paging cursor persists', async () => {
	const s = server([entry('a'), entry('b'), entry('c')], 2);
	await write([entry('d')]);
	await sync({
		fetch: async (...args) => {
			await s.fetch(...args);
			throw Error('disconnected');
		}
	});
	// First check page contains a and b. The pending entry will be resent unless it is on that page.
	s.rows.splice(0, 3);
	s.rows[0].seq = 1;
	await sync({ pull: true, fetch: s.fetch });
	assert.equal(s.posts.length, 1);
	assert.equal(await (await openSyncDb()).count('outbox'), 0);
	const t = server(
		['d', 'e', 'f', 'g'].map((id) => entry(id)),
		2
	);
	await sync({ pull: true, fetch: t.fetch });
	assert.deepEqual(t.gets, [
		[1, 'd'],
		[3, 'f'],
		[4, 'g']
	]);
	await _resetSyncForTests();
	await _resetStoreForTests();
	await sync({ pull: true, fetch: t.fetch });
	assert.deepEqual(t.gets.at(-1), [4, 'g']);
});
test('bad pages, timeouts and incomplete empty page preserve cursor and seeds', async () => {
	await getDeviceId();
	const db = await openSyncDb();
	await db.put('meta', true, 'seeded');
	for (const response of [
		new Response('', { status: 500 }),
		new Response(''),
		new Response('bad', { headers: { 'X-Log-Last': '1' } }),
		page(
			[
				{ ...entry('a'), seq: 1 },
				{ ...entry('b'), seq: 1 }
			],
			2
		),
		page([], 10),
		null
	]) {
		let calls = 0;
		await sync({
			pull: true,
			timeoutMs: 10,
			fetch: async () => {
				calls++;
				return response ?? new Promise(() => {});
			}
		});
		assert.equal(calls, 1);
		assert.equal(await db.count('log'), 0);
		assert.equal(await db.get('meta', 'seeded'), true);
	}
});
test('restore drops lost remote entries and replays local changes', async () => {
	const id = await getDeviceId(),
		s = server([entry('a', id), entry('b'), entry('c', id)]);
	await sync({ pull: true, fetch: s.fetch });
	await write([entry('c', id), entry('new', id)]);
	s.rows.splice(1);
	await sync({ pull: true, fetch: s.fetch });
	assert.deepEqual(new Set(s.rows.map((e) => e.id)), new Set(['a', 'c', 'new']));
	assert.deepEqual(new Set(get(records('word')).keys()), new Set(['a', 'c', 'new']));
});
test('restore between push acknowledgment and echo can recover an own entry', async () => {
	const s = server(),
		id = await getDeviceId();
	await write([entry('own', id)]);
	await sync({ fetch: s.fetch });
	s.rows.length = 0;
	await sync({ pull: true, fetch: s.fetch });
	assert.equal(s.rows[0]?.id, 'own');
});
test('concurrent local edit survives older page and coalesces into active pass', async () => {
	const s = server([entry('a')]);
	let release, started;
	const start = new Promise((r) => {
			started = r;
		}),
		gate = new Promise((r) => {
			release = r;
		});
	const fetch = async (...args) => {
		started();
		await gate;
		return s.fetch(...args);
	};
	_setDefaultFetchForTests(fetch);
	_setAutoSyncForTests(true);
	const pass = sync({ pull: true });
	await start;
	await write([{ ...entry('b'), key: 'a', at: '2020-01-02T00:00:00.000Z', data: { v: 2 } }]);
	assert.equal(s.posts.length, 0);
	release();
	await pass;
	assert.deepEqual(s.posts, [['b']]);
	assert.equal(get(records('word')).get('a').fields.v.value, 2);
});
test('startup, online and throttled visible triggers detach on cleanup', async () => {
	const s = server();
	globalThis.window = new EventTarget();
	globalThis.document = new EventTarget();
	document.visibilityState = 'visible';
	_setDefaultFetchForTests(s.fetch);
	const stop = startSyncTriggers();
	await sync();
	await write([entry('x')]);
	document.dispatchEvent(new Event('visibilitychange'));
	await sync();
	assert.equal(s.gets.length, 1);
	assert.equal(s.posts.length, 1);
	window.dispatchEvent(new Event('online'));
	await sync();
	const count = s.gets.length;
	assert.ok(count > 1);
	stop();
	window.dispatchEvent(new Event('online'));
	await sync();
	assert.equal(s.gets.length, count);
	await sync({ pull: 'throttled', fetch: s.fetch, now: () => Date.now() + 31000 });
	assert.ok(s.gets.length > count);
});

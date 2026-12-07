import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { openDB } from 'idb';
import { flushLookups, recordLookup } from './record.ts';

const ev = (n, extra = {}) => ({
	book: 'b',
	sentence: `s${n}`,
	surface: `w${n}`,
	expression: `w${n}`,
	reading: 'r',
	reasons: [],
	dictionaries: [{ id: 'jitendex-en', revision: '1', sequence: null }],
	frequency: null,
	...extra
});

async function outbox() {
	const db = await openDB('ttsu-lookups');
	const all = await db.getAll('outbox');
	db.close();
	return all;
}

async function clear() {
	const db = await openDB('ttsu-lookups', undefined, {
		upgrade: (d) => d.createObjectStore('outbox', { autoIncrement: true })
	});
	await db.clear('outbox');
	db.close();
}

function okFetch(log, status = 200) {
	return async (url, init) => {
		log.push({ url, init, lines: init.body.split('\n').filter(Boolean) });
		return { status };
	};
}

beforeEach(async () => {
	await recordLookup(ev(0));
	await clear();
});

test('record stores id and at; NDJSON body ends with newline', async () => {
	await recordLookup(ev(1));
	const [stored] = await outbox();
	assert.match(stored.id, /^[0-9a-f-]{36}$/);
	assert.ok(!Number.isNaN(Date.parse(stored.at)));
	const log = [];
	await flushLookups({ fetch: okFetch(log) });
	assert.equal(log.length, 1);
	assert.equal(log[0].url, '/api/lookups');
	assert.equal(log[0].init.method, 'POST');
	assert.equal(log[0].init.headers['Content-Type'], 'application/x-ndjson');
	assert.ok(log[0].init.body.endsWith('\n'));
	assert.equal(JSON.parse(log[0].lines[0]).id, stored.id);
	assert.equal((await outbox()).length, 0);
});

test('3 concurrent flushes make one request', async () => {
	await recordLookup(ev(1));
	const log = [];
	await Promise.all([1, 2, 3].map(() => flushLookups({ fetch: okFetch(log) })));
	assert.equal(log.length, 1);
	assert.equal((await outbox()).length, 0);
});

test('events added mid-flight survive and are re-run', async () => {
	await recordLookup(ev(1));
	const log = [];
	let first = true;
	const f = async (url, init) => {
		log.push(init.body.split('\n').filter(Boolean));
		if (first) {
			first = false;
			await recordLookup(ev(2));
		}
		return { status: 200 };
	};
	await flushLookups({ fetch: f });
	assert.equal(log.length, 2);
	assert.equal(JSON.parse(log[1][0]).surface, 'w2');
	assert.equal((await outbox()).length, 0);
});

test('450 events -> 200/200/50', async () => {
	for (let i = 0; i < 450; i++) await recordLookup(ev(i));
	const log = [];
	await flushLookups({ fetch: okFetch(log) });
	assert.deepEqual(log.map((l) => l.lines.length), [200, 200, 50]);
	assert.equal(JSON.parse(log[0].lines[0]).surface, 'w0');
});

test('batches are split under 512 KB (lines near the 8 KB cap)', async () => {
	const big = 'x'.repeat(7000);
	for (let i = 0; i < 300; i++) await recordLookup(ev(i, { sentence: big }));
	const log = [];
	await flushLookups({ fetch: okFetch(log) });
	assert.ok(log.length >= 4);
	for (const l of log) {
		assert.ok(new TextEncoder().encode(l.init.body).length <= 512 * 1024);
		assert.ok(l.lines.length <= 200);
	}
	assert.equal(log.reduce((n, l) => n + l.lines.length, 0), 300);
});

test('600 realistic events respect the 200-event cap', async () => {
	for (let i = 0; i < 600; i++) await recordLookup(ev(i, { sentence: 'あ'.repeat(400) }));
	const log = [];
	await flushLookups({ fetch: okFetch(log) });
	assert.deepEqual(log.map((l) => l.lines.length), [200, 200, 200]);
});

test('oversized sentence is truncated by code points to fit 8,192 bytes', async () => {
	await recordLookup(ev(1, { sentence: '😀'.repeat(5000) }));
	const [stored] = await outbox();
	const bytes = new TextEncoder().encode(JSON.stringify(stored) + '\n').length;
	assert.ok(bytes <= 8192 && bytes > 8000, String(bytes));
	assert.match(stored.sentence, /^(?:😀)+$/u);
});

test('event too big even without a sentence is dropped; outbox keeps flushing', async () => {
	await recordLookup(ev(1, { sentence: 'x', book: 'b'.repeat(9000) }));
	assert.equal((await outbox()).length, 0);
	await recordLookup(ev(2));
	const log = [];
	await flushLookups({ fetch: okFetch(log) });
	assert.equal(log.length, 1);
});

test('recordLookup swallows IndexedDB failures and recovers', async () => {
	await recordLookup(ev(1, { book: () => {} })); // DataCloneError inside the transaction
	assert.equal((await outbox()).length, 0);
	await recordLookup(ev(2));
	assert.equal((await outbox()).length, 1);
});

test('re-run flag: a flush requested after the outbox was found empty still sends new events', async () => {
	await recordLookup(ev(1));
	const log = [];
	let hooked = false;
	const onDrained = async () => {
		if (hooked) return;
		hooked = true;
		await recordLookup(ev(2));
		void flushLookups(); // arrives while `running` is still set
	};
	await flushLookups({ fetch: okFetch(log), onDrained });
	assert.equal(log.length, 2);
	assert.equal(JSON.parse(log[1].lines[0]).surface, 'w2');
	assert.equal((await outbox()).length, 0);
});

test('non-200 keeps everything and stops', async () => {
	await recordLookup(ev(1));
	await recordLookup(ev(2));
	const log = [];
	await flushLookups({ fetch: okFetch(log, 500) });
	assert.equal(log.length, 1);
	assert.equal((await outbox()).length, 2);
});

test('network error keeps everything and never throws', async () => {
	await recordLookup(ev(1));
	await flushLookups({ fetch: async () => { throw new TypeError('offline'); } });
	assert.equal((await outbox()).length, 1);
});

test('timeout keeps everything', async () => {
	await recordLookup(ev(1));
	const f = (url, init) =>
		new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
	await flushLookups({ fetch: f, timeoutMs: 20 });
	assert.equal((await outbox()).length, 1);
});

test('5,001st event drops the oldest', async () => {
	for (let i = 0; i < 5001; i++) await recordLookup(ev(i));
	const all = await outbox();
	assert.equal(all.length, 5000);
	assert.equal(all[0].surface, 'w1');
	assert.equal(all[4999].surface, 'w5000');
});

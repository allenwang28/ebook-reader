import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { deleteDB, openDB } from 'idb';
import { get } from 'svelte/store';
import {
	SEEN_CAP,
	_closeDbForTests,
	_resetForTests,
	_setAutoSyncForTests,
	_setDefaultFetchForTests,
	fitSaveLine,
	loadSaved,
	rebuildSaved,
	recordSeen,
	saveKey,
	savedWords,
	startSaveSyncTriggers,
	syncSaves,
	toggleSave
} from './saves.ts';

const encoder = new TextEncoder();
const lineBytes = (line) => encoder.encode(JSON.stringify(line) + '\n').length;

function makeHead(expression, reading, extra = {}) {
	return {
		expression,
		reading,
		reasons: [],
		exact: true,
		frequency: { value: 420, display: '420' },
		pitches: [],
		isName: false,
		collapsed: false,
		blocks: [
			{
				packId: 'reikai-ja',
				title: 'Reikai',
				revision: 'r1',
				tags: {},
				records: [[expression, reading, null, '', 0, ['meaning ja'], 101, '']]
			},
			{
				packId: 'jitendex-en',
				title: 'Jitendex',
				revision: 'r2',
				tags: {},
				records: [[expression, reading, null, '', 0, [{ type: 'text', text: 'meaning en' }], 202, '']]
			}
		],
		...extra
	};
}

const ctx = (extra = {}) => ({
	book: 'Sample Book',
	sentence: '例文です。',
	surface: '試した',
	...extra
});

async function readStores() {
	const d = await openDB('ttsu-saves');
	const outbox = await d.getAll('outbox');
	const saved = await d.getAll('saved');
	d.close();
	return { outbox, saved };
}

function stubOpenFail() {
	const origOpen = indexedDB.open.bind(indexedDB);
	indexedDB.open = () => {
		const req = new EventTarget();
		queueMicrotask(() => {
			req.error = new DOMException('open failed', 'UnknownError');
			req.dispatchEvent(new Event('error'));
		});
		return req;
	};
	return () => {
		indexedDB.open = origOpen;
	};
}

beforeEach(async () => {
	await _resetForTests();
	await deleteDB('ttsu-saves');
	_setAutoSyncForTests(false);
});

test('toggleSave writes save line and saved entry in one go', async () => {
	const h = makeHead('試す', 'ためす');
	const c = ctx();
	const key = saveKey('試す', 'ためす');

	assert.equal(await toggleSave(h, c), true);
	assert.ok(get(savedWords).has(key));
	assert.equal(get(savedWords).get(key).expression, '試す');
	assert.equal(get(savedWords).get(key).reading, 'ためす');

	let { outbox, saved } = await readStores();
	assert.equal(outbox.length, 1);
	assert.equal(saved.length, 1);
	const saveLine = outbox[0];
	assert.equal(saveLine.op, 'save');
	assert.match(saveLine.id, /^[0-9a-f-]{36}$/);
	assert.ok(!Number.isNaN(Date.parse(saveLine.at)));
	assert.equal(saveLine.expression, '試す');
	assert.equal(saveLine.reading, 'ためす');
	assert.equal(saveLine.sentence, c.sentence);
	assert.equal(saveLine.book, c.book);
	assert.equal(saveLine.surface, c.surface);
	assert.deepEqual(saveLine.dictionaries, [
		{ id: 'reikai-ja', revision: 'r1', sequence: 101 },
		{ id: 'jitendex-en', revision: 'r2', sequence: 202 }
	]);
	assert.deepEqual(saveLine.gloss, [
		{ dictionary: 'reikai-ja', text: 'meaning ja' },
		{ dictionary: 'jitendex-en', text: 'meaning en' }
	]);
	assert.equal(saveLine.frequency, 420);

	assert.equal(await toggleSave(h, c), false);
	assert.equal(get(savedWords).has(key), false);

	({ outbox, saved } = await readStores());
	assert.equal(outbox.length, 2);
	assert.equal(outbox[1].op, 'unsave');
	assert.equal(outbox[1].expression, '試す');
	assert.equal(outbox[1].reading, 'ためす');
	assert.equal(outbox[1].gloss, undefined);
	assert.equal(outbox[1].sentence, undefined);
	assert.equal(saved.length, 0);
});

test('double tap is serialized', async () => {
	const h = makeHead('諦める', 'あきらめる');
	const c = ctx();
	const results = await Promise.all([toggleSave(h, c), toggleSave(h, c)]);
	assert.deepEqual(results, [true, false]);
	assert.equal(get(savedWords).has(saveKey('諦める', 'あきらめる')), false);
	const { outbox, saved } = await readStores();
	assert.deepEqual(
		outbox.map((l) => l.op),
		['save', 'unsave']
	);
	assert.equal(saved.length, 0);
});

test('retries once after a closed connection', async () => {
	await loadSaved();
	_closeDbForTests();
	const h = makeHead('冷める', 'さめる');
	assert.equal(await toggleSave(h, ctx()), true);
	assert.ok(get(savedWords).has(saveKey('冷める', 'さめる')));
	const { outbox, saved } = await readStores();
	assert.equal(outbox.length, 1);
	assert.equal(outbox[0].op, 'save');
	assert.equal(saved.length, 1);
});

test('double failure leaves state unchanged', async () => {
	await loadSaved();
	_closeDbForTests();
	const restore = stubOpenFail();
	try {
		const h = makeHead('失敗', 'しっぱい');
		assert.equal(await toggleSave(h, ctx()), false);
		assert.equal(get(savedWords).has(saveKey('失敗', 'しっぱい')), false);
		assert.equal(get(savedWords).size, 0);
	} finally {
		restore();
	}
});

test('recordSeen only for saved heads', async () => {
	const A = makeHead('言葉A', 'ことばA');
	const B = makeHead('言葉B', 'ことばB');
	const c1 = ctx({ sentence: 's1', book: 'b1', surface: 'surf1' });

	// Neither saved -> adds none and doesn't call syncSaves.
	let fetchCalls = 0;
	_setDefaultFetchForTests(async () => {
		fetchCalls++;
		return new Response('{}', { status: 200 });
	});
	_setAutoSyncForTests(true);
	await recordSeen([A, B], c1);
	assert.equal(fetchCalls, 0);
	assert.equal((await readStores()).outbox.length, 0);
	_setAutoSyncForTests(false);

	// A saved, B not -> one seen line for A.
	await toggleSave(A, c1);
	// Outbox now has save A; calling recordSeen with only unsaved B must not trigger sync.
	_setAutoSyncForTests(true);
	await recordSeen([B], c1);
	await new Promise((r) => setTimeout(r, 0));
	assert.equal(fetchCalls, 0);
	_setAutoSyncForTests(false);
	_setDefaultFetchForTests(undefined);
	await recordSeen([A, B], ctx({ sentence: 's2', book: 'b2', surface: 'surf2' }));
	let { outbox } = await readStores();
	let seen = outbox.filter((l) => l.op === 'seen');
	assert.equal(seen.length, 1);
	assert.equal(seen[0].expression, '言葉A');
	assert.equal(seen[0].reading, 'ことばA');
	assert.equal(seen[0].sentence, 's2');
	assert.equal(seen[0].book, 'b2');
	assert.equal(seen[0].surface, 'surf2');
	assert.equal(seen[0].gloss, undefined);
	assert.equal(seen[0].dictionaries, undefined);
	assert.equal(seen[0].frequency, undefined);

	// B saved, A not -> one seen line for B.
	await toggleSave(A, c1);
	await toggleSave(B, c1);
	await recordSeen([A, B], ctx({ sentence: 's3', book: 'b3', surface: 'surf3' }));
	({ outbox } = await readStores());
	seen = outbox.filter((l) => l.op === 'seen');
	assert.equal(seen.length, 2);
	assert.equal(seen[1].expression, '言葉B');
	assert.equal(seen[1].sentence, 's3');

	// Both saved -> adds two seen lines.
	await toggleSave(A, c1);
	await recordSeen([A, B], ctx({ sentence: 's4', book: 'b4', surface: 'surf4' }));
	({ outbox } = await readStores());
	seen = outbox.filter((l) => l.op === 'seen');
	assert.equal(seen.length, 4);
	assert.deepEqual(
		seen.slice(2).map((l) => l.expression),
		['言葉A', '言葉B']
	);
});

test('recordSeen before loadSaved', async () => {
	const A = makeHead('読む', 'よむ');
	await toggleSave(A, ctx());
	await _resetForTests();

	await recordSeen([A], ctx({ sentence: 'second sentence' }));
	const { outbox } = await readStores();
	const seen = outbox.filter((l) => l.op === 'seen');
	assert.equal(seen.length, 1);
	assert.equal(seen[0].expression, '読む');
	assert.equal(seen[0].sentence, 'second sentence');
});

test('toggleSave before loadSaved', async () => {
	const A = makeHead('書く', 'かく');
	const B = makeHead('聞く', 'きく');
	await toggleSave(A, ctx());
	await toggleSave(B, ctx());
	await _resetForTests();

	assert.equal(await toggleSave(B, ctx()), false);
	assert.equal(get(savedWords).has(saveKey('書く', 'かく')), true);
	assert.equal(get(savedWords).has(saveKey('聞く', 'きく')), false);
});

test('fitSaveLine trims by UTF-8 bytes in order', () => {
	const base = {
		id: '00000000-0000-4000-8000-000000000001',
		at: '2026-12-07T00:00:00.000Z',
		op: 'save',
		expression: '諦める',
		reading: 'あきらめる',
		surface: '諦めた',
		sentence: 'う'.repeat(500),
		book: 'Book',
		dictionaries: [{ id: 'reikai-ja', revision: '1', sequence: 1 }],
		gloss: [
			{ dictionary: 'reikai-ja', text: 'あ'.repeat(3000) },
			{ dictionary: 'jitendex-en', text: 'い'.repeat(500) },
			{ dictionary: 'other', text: 'b'.repeat(100) }
		],
		frequency: 100
	};
	const fitted = fitSaveLine(base);
	assert.ok(lineBytes(fitted) <= 8192, `got ${lineBytes(fitted)} bytes`);
	assert.ok(fitted.gloss[0].text.length < 3000);
	assert.ok(fitted.gloss[0].text.length > 0);
	assert.equal(fitted.gloss[1].text, 'い'.repeat(500));
	assert.equal(fitted.gloss[2].text, 'b'.repeat(100));
	assert.equal(fitted.sentence, 'う'.repeat(500));

	// Surrogate pair: a sentence ending in '😀' never yields a lone surrogate.
	for (let pad = 0; pad < 4; pad++) {
		const emojiLine = {
			...base,
			gloss: [],
			sentence: 'a'.repeat(pad) + '😀'.repeat(2500)
		};
		const res = fitSaveLine(emojiLine);
		assert.ok(lineBytes(res) <= 8192);
		assert.ok(res.sentence.isWellFormed());
		assert.match(res.sentence, /^a*(?:😀)+$/u);
	}

	// Step 3: book alone is 20 KB -> fits with book trimmed.
	const bigBook = {
		...base,
		gloss: [{ dictionary: 'd', text: 'short' }],
		sentence: 'short',
		book: '本'.repeat(7000)
	};
	assert.ok(encoder.encode(bigBook.book).length > 20_000);
	const fittedBook = fitSaveLine(bigBook);
	assert.ok(lineBytes(fittedBook) <= 8192, `got ${lineBytes(fittedBook)} bytes`);
	assert.ok(fittedBook.book.length < bigBook.book.length);
	assert.ok(fittedBook.book.length > 0);
	assert.ok(fittedBook.book.isWellFormed());

	// Step 4: dictionaries alone exceed 8 KB -> drops gloss and dictionaries, keeps op/expression/reading/sentence.
	const bigDicts = {
		...base,
		sentence: '大切な例文です。',
		gloss: [{ dictionary: 'd', text: 'short gloss' }],
		dictionaries: Array.from({ length: 200 }, (_, i) => ({
			id: `dict-${i}`,
			revision: 'rev-1234567890-abcdef',
			sequence: i
		}))
	};
	assert.ok(encoder.encode(JSON.stringify(bigDicts.dictionaries)).length > 8192);
	const fittedDicts = fitSaveLine(bigDicts);
	assert.ok(lineBytes(fittedDicts) <= 8192, `got ${lineBytes(fittedDicts)} bytes`);
	assert.equal(fittedDicts.gloss, undefined);
	assert.equal(fittedDicts.dictionaries, undefined);
	assert.equal(fittedDicts.op, 'save');
	assert.equal(fittedDicts.expression, '諦める');
	assert.equal(fittedDicts.reading, 'あきらめる');
	assert.equal(fittedDicts.sentence, '大切な例文です。');
});

test('seen cap never evicts saves', async () => {
	assert.equal(SEEN_CAP, 2000);
	const h = makeHead('残る', 'のこる');
	await toggleSave(h, ctx({ sentence: 'save-sentence' }));

	const totalSeen = SEEN_CAP + 100;
	for (let i = 0; i < totalSeen; i++) {
		await recordSeen([h], ctx({ sentence: `seen-${i}` }));
	}

	const { outbox } = await readStores();
	const saves = outbox.filter((l) => l.op === 'save');
	const seens = outbox.filter((l) => l.op === 'seen');
	assert.equal(saves.length, 1);
	assert.equal(saves[0].sentence, 'save-sentence');
	assert.equal(seens.length, SEEN_CAP);
	assert.equal(seens[0].sentence, 'seen-100');
	assert.equal(seens[seens.length - 1].sentence, `seen-${totalSeen - 1}`);
});

test('loadSaved restores stars after module reload', async () => {
	const h1 = makeHead('星', 'ほし');
	const h2 = makeHead('かな', '');
	await toggleSave(h1, ctx());
	await toggleSave(h2, ctx());
	await _resetForTests();
	assert.equal(get(savedWords).size, 0);

	// Failure clears cached promise so a later call retries.
	const restore = stubOpenFail();
	try {
		await assert.rejects(() => loadSaved());
	} finally {
		restore();
	}

	await loadSaved();
	assert.equal(get(savedWords).has(saveKey('星', 'ほし')), true);
	assert.equal(get(savedWords).has(saveKey('かな', '')), true);
});

test('flush sends NDJSON batches and deletes acked lines', async () => {
	const A = makeHead('一', 'いち');
	const B = makeHead('二', 'に');
	const C = makeHead('三', 'さん');
	await toggleSave(A, ctx());
	await toggleSave(B, ctx());
	await toggleSave(C, ctx());

	// 500 leaves all 3 in outbox.
	const failLog = [];
	await syncSaves({
		fetch: async (url, init) => {
			failLog.push({ url, init });
			return new Response('err', { status: 500 });
		}
	});
	assert.equal(failLog.length, 1);
	assert.equal(failLog[0].url, '/api/saves');
	assert.equal(failLog[0].init.method, 'POST');
	assert.equal(failLog[0].init.headers['Content-Type'], 'application/x-ndjson');
	assert.equal(failLog[0].init.credentials, 'same-origin');
	assert.ok(failLog[0].init.body.endsWith('\n'));
	assert.equal(failLog[0].init.body.split('\n').filter(Boolean).length, 3);
	assert.equal((await readStores()).outbox.length, 3);

	// 200 deletes all 3 from outbox.
	const okLog = [];
	await syncSaves({
		fetch: async (url, init) => {
			okLog.push({ url, init, lines: init.body.split('\n').filter(Boolean) });
			return new Response('{}', { status: 200 });
		}
	});
	assert.equal(okLog.length, 1);
	assert.equal(okLog[0].url, '/api/saves');
	assert.equal(okLog[0].init.headers['Content-Type'], 'application/x-ndjson');
	assert.deepEqual(
		okLog[0].lines.map((l) => JSON.parse(l).expression),
		['一', '二', '三']
	);
	assert.equal((await readStores()).outbox.length, 0);
});

test('flush splits batches over 200 lines and keeps outbox on timeout', async () => {
	const A = makeHead('多い', 'おおい');
	await toggleSave(A, ctx());
	for (let i = 0; i < 204; i++) {
		await recordSeen([A], ctx({ sentence: `s${i}` }));
	}
	assert.equal((await readStores()).outbox.length, 205);

	// Timeout keeps all lines and never throws.
	const hangFetch = (_url, init) =>
		new Promise((_, reject) =>
			init.signal.addEventListener('abort', () => reject(new Error('aborted')))
		);
	await syncSaves({ fetch: hangFetch, timeoutMs: 20 });
	assert.equal((await readStores()).outbox.length, 205);

	// 205 lines -> 200 + 5.
	const batchSizes = [];
	await syncSaves({
		fetch: async (_url, init) => {
			batchSizes.push(init.body.split('\n').filter(Boolean).length);
			return new Response('{}', { status: 200 });
		}
	});
	assert.deepEqual(batchSizes, [200, 5]);
	assert.equal((await readStores()).outbox.length, 0);
});

test('rebuildSaved applies pending ops on top', async () => {
	// Setup (auto-sync off): local saved {A, D}; outbox holds a pending save C and unsave D.
	await loadSaved();
	const d = await openDB('ttsu-saves');
	const tx = d.transaction(['saved', 'outbox'], 'readwrite');
	await tx.objectStore('saved').put({
		key: saveKey('A', 'a'),
		expression: 'A',
		reading: 'a',
		at: '2026-12-07T00:00:01.000Z'
	});
	await tx.objectStore('saved').put({
		key: saveKey('D', 'd'),
		expression: 'D',
		reading: 'd',
		at: '2026-12-07T00:00:02.000Z'
	});
	await tx.objectStore('outbox').add({
		id: '00000000-0000-4000-8000-000000000001',
		at: '2026-12-07T00:00:03.000Z',
		op: 'save',
		expression: 'C',
		reading: 'c'
	});
	await tx.objectStore('outbox').add({
		id: '00000000-0000-4000-8000-000000000002',
		at: '2026-12-07T00:00:04.000Z',
		op: 'unsave',
		expression: 'D',
		reading: 'd'
	});
	await tx.objectStore('outbox').add({
		id: '00000000-0000-4000-8000-000000000003',
		at: '2026-12-07T00:00:05.000Z',
		op: 'seen',
		expression: 'A',
		reading: 'a'
	});
	await tx.done;
	d.close();

	await rebuildSaved([
		{ expression: 'B', reading: 'b', at: '2026-12-07T00:00:00.000Z' },
		{ expression: 'D', reading: 'd', at: '2026-12-07T00:00:02.000Z' }
	]);

	const expectedKeys = [saveKey('B', 'b'), saveKey('C', 'c')].sort();
	assert.deepEqual([...get(savedWords).keys()].sort(), expectedKeys);
	const { saved } = await readStores();
	assert.deepEqual(
		saved.map((r) => r.key).sort(),
		expectedKeys
	);
});

test('catch-up skipped when flush fails', async () => {
	await toggleSave(makeHead('失敗', 'しっぱい'), ctx());
	const methods = [];
	await syncSaves({
		catchUp: true,
		fetch: async (_url, init = {}) => {
			const method = init.method ?? 'GET';
			methods.push(method);
			return new Response('err', { status: 500 });
		}
	});
	assert.deepEqual(methods, ['POST']);
	assert.equal((await readStores()).outbox.length, 1);
});

test('catch-up ignores bad responses', async () => {
	const A = makeHead('守る', 'まもる');
	await toggleSave(A, ctx());
	// Drain outbox so catch-up runs directly.
	await syncSaves({ fetch: async () => new Response('{}', { status: 200 }) });
	const keyA = saveKey('守る', 'まもる');
	assert.deepEqual([...get(savedWords).keys()], [keyA]);

	const badFetches = [
		async () => new Response('err', { status: 500 }),
		async () => new Response('{not valid json', { status: 200 }),
		async () => new Response(JSON.stringify({ saved: {} }), { status: 200 }),
		async () =>
			new Response(
				JSON.stringify({ saved: [{ expression: 'B', at: '2026-12-07T00:00:00.000Z' }] }),
				{ status: 200 }
			),
		(_url, init) =>
			new Promise((_, reject) =>
				init.signal.addEventListener('abort', () => reject(new Error('aborted')))
			)
	];

	for (const badFetch of badFetches) {
		await syncSaves({ catchUp: true, fetch: badFetch, timeoutMs: 20 });
		assert.deepEqual([...get(savedWords).keys()], [keyA]);
		const { saved } = await readStores();
		assert.deepEqual(
			saved.map((r) => r.key),
			[keyA]
		);
	}
});

test('tap during catch-up survives rebuild', async () => {
	_setAutoSyncForTests(true);
	const calls = [];
	let resolveGet;
	let getStarted;
	const getStartedPromise = new Promise((r) => {
		getStarted = r;
	});
	const fake = async (url, init = {}) => {
		const method = init.method ?? 'GET';
		calls.push({ url, method, body: init.body });
		if (method === 'GET') {
			getStarted();
			return await new Promise((resolve) => {
				resolveGet = resolve;
			});
		}
		return new Response('{}', { status: 200 });
	};
	_setDefaultFetchForTests(fake);

	const syncPromise = syncSaves({ catchUp: true });
	await getStartedPromise;

	const A = makeHead('試す', 'ためす');
	assert.equal(await toggleSave(A, ctx()), true);
	// Give a (wrongly) concurrent flush time to read the outbox and issue its POST.
	await new Promise((r) => setTimeout(r, 50));
	// No POST while GET is still pending.
	assert.deepEqual(
		calls.map((c) => c.method),
		['GET']
	);

	resolveGet(new Response(JSON.stringify({ saved: [] }), { status: 200 }));
	await syncPromise;

	const keyA = saveKey('試す', 'ためす');
	assert.equal(get(savedWords).has(keyA), true);
	const { outbox, saved } = await readStores();
	assert.equal(saved.length, 1);
	assert.equal(saved[0].key, keyA);
	assert.equal(outbox.length, 0);

	assert.deepEqual(
		calls.map((c) => c.method),
		['GET', 'POST']
	);
	const posted = calls[1].body
		.split('\n')
		.filter(Boolean)
		.map((l) => JSON.parse(l));
	assert.equal(posted.length, 1);
	assert.equal(posted[0].op, 'save');
	assert.equal(posted[0].expression, '試す');
	assert.equal(posted[0].reading, 'ためす');
});

test('flush before catch-up', async () => {
	await toggleSave(makeHead('順序', 'じゅんじょ'), ctx());
	const calls = [];
	await syncSaves({
		catchUp: true,
		fetch: async (url, init = {}) => {
			const method = init.method ?? 'GET';
			calls.push({ url, method, init });
			if (method === 'GET') {
				return new Response(
					JSON.stringify({
						saved: [{ expression: '順序', reading: 'じゅんじょ', at: '2026-12-07T00:00:00.000Z' }]
					}),
					{ status: 200 }
				);
			}
			return new Response('{}', { status: 200 });
		}
	});
	assert.deepEqual(
		calls.map((c) => c.method),
		['POST', 'GET']
	);
	assert.equal(calls[1].url, '/api/saves');
	assert.equal(calls[1].init.credentials, 'same-origin');
	assert.equal(calls[1].init.cache, 'no-store');
});

test('throttled catch-up', async () => {
	let t = 1000;
	const now = () => t;
	const calls = [];
	const fake = async (url, init = {}) => {
		const method = init.method ?? 'GET';
		calls.push({ url, method });
		if (method === 'GET') {
			return new Response(JSON.stringify({ saved: [] }), { status: 200 });
		}
		return new Response('{}', { status: 200 });
	};

	await toggleSave(makeHead('一', 'いち'), ctx());
	await syncSaves({ catchUp: 'throttled', fetch: fake, now });
	assert.deepEqual(
		calls.map((c) => c.method),
		['POST', 'GET']
	);

	// 10 s later: flushes pending line, skips GET.
	t += 10_000;
	await toggleSave(makeHead('二', 'に'), ctx());
	await syncSaves({ catchUp: 'throttled', fetch: fake, now });
	assert.deepEqual(
		calls.map((c) => c.method),
		['POST', 'GET', 'POST']
	);

	// 31 s after the first catch-up: issues a second GET.
	t += 21_000;
	await syncSaves({ catchUp: 'throttled', fetch: fake, now });
	assert.deepEqual(
		calls.map((c) => c.method),
		['POST', 'GET', 'POST', 'GET']
	);
});

test('concurrent sync merges catchUp so strongest request wins', async () => {
	// Prime lastCatchUpAt at t=1000 so 'throttled' at t=5000 would skip GET.
	let t = 1000;
	const now = () => t;
	await syncSaves({
		catchUp: true,
		now,
		fetch: async () => new Response(JSON.stringify({ saved: [] }), { status: 200 })
	});

	t = 5000;
	await toggleSave(makeHead('競合', 'きょうごう'), ctx());
	const methods = [];
	let releasePost;
	let postStarted;
	const postStartedPromise = new Promise((r) => {
		postStarted = r;
	});
	const fake = async (_url, init = {}) => {
		const method = init.method ?? 'GET';
		methods.push(method);
		if (method === 'POST') {
			postStarted();
			await new Promise((r) => {
				releasePost = r;
			});
			return new Response('{}', { status: 200 });
		}
		return new Response(
			JSON.stringify({
				saved: [{ expression: '競合', reading: 'きょうごう', at: '2026-12-07T00:00:00.000Z' }]
			}),
			{ status: 200 }
		);
	};
	_setDefaultFetchForTests(fake);

	const p1 = syncSaves({ now });
	await postStartedPromise;
	// While flush-only sync is in flight, queue throttled and full catch-up; true must win over throttled.
	const p2 = syncSaves({ catchUp: 'throttled', now });
	const p3 = syncSaves({ catchUp: true, now });
	const p4 = syncSaves({ catchUp: 'throttled', now });
	assert.equal(p2, p1);
	assert.equal(p3, p1);
	assert.equal(p4, p1);

	releasePost();
	await p1;
	assert.deepEqual(methods, ['POST', 'GET']);
});

test('startSaveSyncTriggers runs startup, online, and throttled visible syncs', async () => {
	const origWindow = globalThis.window;
	const origDocument = globalThis.document;
	const fakeWindow = new EventTarget();
	const fakeDocument = new EventTarget();
	fakeDocument.visibilityState = 'hidden';
	globalThis.window = fakeWindow;
	globalThis.document = fakeDocument;

	const calls = [];
	const waiters = [];
	const fake = async (url, init = {}) => {
		const method = init.method ?? 'GET';
		calls.push({ url, method });
		waiters.shift()?.();
		return new Response(JSON.stringify({ saved: [] }), { status: 200 });
	};
	const nextCall = () => new Promise((r) => waiters.push(r));
	_setDefaultFetchForTests(fake);

	let stop;
	try {
		const startup = nextCall();
		stop = startSaveSyncTriggers();
		await startup;
		await syncSaves();
		assert.deepEqual(
			calls.map((c) => c.method),
			['GET']
		);

		// visibilitychange while hidden does nothing.
		fakeDocument.visibilityState = 'hidden';
		fakeDocument.dispatchEvent(new Event('visibilitychange'));
		await syncSaves();
		assert.equal(calls.length, 1);

		// visibilitychange to visible within 30 s flushes pending lines without a second GET.
		await toggleSave(makeHead('可視', 'かし'), ctx());
		const visPost = nextCall();
		fakeDocument.visibilityState = 'visible';
		fakeDocument.dispatchEvent(new Event('visibilitychange'));
		await visPost;
		await syncSaves();
		assert.deepEqual(
			calls.map((c) => c.method),
			['GET', 'POST']
		);

		// online triggers full catchUp: true even within 30 s.
		const onlineGet = nextCall();
		fakeWindow.dispatchEvent(new Event('online'));
		await onlineGet;
		await syncSaves();
		assert.deepEqual(
			calls.map((c) => c.method),
			['GET', 'POST', 'GET']
		);

		// After cleanup, events no longer trigger sync.
		stop();
		stop = undefined;
		fakeWindow.dispatchEvent(new Event('online'));
		await syncSaves();
		assert.equal(calls.length, 3);
	} finally {
		stop?.();
		globalThis.window = origWindow;
		globalThis.document = origDocument;
	}
});

test('syncSaves recovers when IDB handle was closed before sync', async () => {
	const A = makeHead('復帰', 'ふっき');
	await toggleSave(A, ctx());
	_closeDbForTests();

	const calls = [];
	const fake = async (url, init = {}) => {
		const method = init.method ?? 'GET';
		calls.push({ url, method, body: init.body });
		if (method === 'GET') {
			return new Response(
				JSON.stringify({
					saved: [
						{ expression: '復帰', reading: 'ふっき', at: '2026-12-07T00:00:00.000Z' },
						{ expression: '追加', reading: 'ついか', at: '2026-12-07T00:00:01.000Z' }
					]
				}),
				{ status: 200 }
			);
		}
		return new Response('{}', { status: 200 });
	};

	await syncSaves({ catchUp: true, fetch: fake });
	assert.deepEqual(
		calls.map((c) => c.method),
		['POST', 'GET']
	);
	const posted = calls[0].body
		.split('\n')
		.filter(Boolean)
		.map((l) => JSON.parse(l));
	assert.equal(posted.length, 1);
	assert.equal(posted[0].expression, '復帰');
	assert.equal((await readStores()).outbox.length, 0);
	assert.equal(get(savedWords).has(saveKey('復帰', 'ふっき')), true);
	assert.equal(get(savedWords).has(saveKey('追加', 'ついか')), true);
});

test('syncSaves deletes acked lines without double send if IDB closes during POST', async () => {
	const A = makeHead('送信', 'そうしん');
	await toggleSave(A, ctx());

	const posts = [];
	const fake = async (_url, init = {}) => {
		posts.push(
			init.body
				.split('\n')
				.filter(Boolean)
				.map((l) => JSON.parse(l).expression)
		);
		if (posts.length === 1) _closeDbForTests();
		return new Response('{}', { status: 200 });
	};

	await syncSaves({ fetch: fake });
	assert.deepEqual(posts, [['送信']]);
	assert.equal((await readStores()).outbox.length, 0);

	// Next sync must not re-send already acked lines.
	await syncSaves({ fetch: fake });
	assert.deepEqual(posts, [['送信']]);
});

test('syncSaves sends toggle made during POST after IDB closes mid-flight', async () => {
	const A = makeHead('最初', 'さいしょ');
	const B = makeHead('途中', 'とちゅう');
	await toggleSave(A, ctx());

	const posts = [];
	const fake = async (_url, init = {}) => {
		const exprs = init.body
			.split('\n')
			.filter(Boolean)
			.map((l) => JSON.parse(l).expression);
		posts.push(exprs);
		if (posts.length === 1) {
			_closeDbForTests();
			// Opens a fresh IDB handle and queues a re-run while the first POST is in flight.
			assert.equal(await toggleSave(B, ctx()), true);
		}
		return new Response('{}', { status: 200 });
	};
	_setDefaultFetchForTests(fake);
	_setAutoSyncForTests(true);

	await syncSaves();
	assert.deepEqual(posts, [['最初'], ['途中']]);
	const { outbox, saved } = await readStores();
	assert.equal(outbox.length, 0);
	assert.deepEqual(
		saved.map((r) => r.key).sort(),
		[saveKey('最初', 'さいしょ'), saveKey('途中', 'とちゅう')].sort()
	);

	// Next sync must not double-send either word.
	await syncSaves();
	assert.deepEqual(posts, [['最初'], ['途中']]);
});

test('syncSaves bail-out preserves queued catchUp for next trigger', async () => {
	const A = makeHead('保留', 'ほりゅう');
	await toggleSave(A, ctx());
	_closeDbForTests();

	const restore = stubOpenFail();
	try {
		const p1 = syncSaves();
		const p2 = syncSaves({ catchUp: true });
		assert.equal(p2, p1);
		await p1;
	} finally {
		restore();
	}

	const calls = [];
	const fake = async (_url, init = {}) => {
		const method = init.method ?? 'GET';
		calls.push(method);
		if (method === 'GET') {
			return new Response(
				JSON.stringify({
					saved: [
						{ expression: '保留', reading: 'ほりゅう', at: '2026-12-07T00:00:00.000Z' },
						{ expression: '回復', reading: 'かいふく', at: '2026-12-07T00:00:01.000Z' }
					]
				}),
				{ status: 200 }
			);
		}
		return new Response('{}', { status: 200 });
	};

	// Even a flush-only trigger honours the preserved catchUp from the bailed-out run.
	await syncSaves({ fetch: fake });
	assert.deepEqual(calls, ['POST', 'GET']);
	assert.equal((await readStores()).outbox.length, 0);
	assert.equal(get(savedWords).has(saveKey('回復', 'かいふく')), true);

	// Preserved catchUp was consumed and does not repeat on a later flush-only trigger.
	await syncSaves({ fetch: fake });
	assert.deepEqual(calls, ['POST', 'GET']);
});

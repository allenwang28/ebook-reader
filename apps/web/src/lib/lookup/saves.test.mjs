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
	_setSyncObserverForTests,
	fitSaveLine,
	loadSaved,
	recordSeen,
	saveKey,
	savedWords,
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
	_setSyncObserverForTests(undefined);
	await deleteDB('ttsu-saves');
	await _resetForTests();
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
	let syncCalls = 0;
	_setSyncObserverForTests(() => {
		syncCalls++;
	});
	_setAutoSyncForTests(true);
	await recordSeen([A, B], c1);
	assert.equal(syncCalls, 0);
	assert.equal((await readStores()).outbox.length, 0);
	_setAutoSyncForTests(false);
	_setSyncObserverForTests(undefined);

	// A saved, B not -> one seen line for A.
	await toggleSave(A, c1);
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

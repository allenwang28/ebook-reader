import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { deleteDB } from 'idb';
import { get } from 'svelte/store';
import {
	_resetStoreForTests,
	_setAutoSyncForTests,
	openSyncDb,
	entryBytes
} from '../sync/index.ts';
import { setWordSaved, recordSeen, saveKey, savedWords, fitWordEntry } from './saves.ts';
const encoder = new TextEncoder();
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
				records: [
					[expression, reading, null, '', 0, [{ type: 'text', text: 'meaning en' }], 202, '']
				]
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

beforeEach(async () => {
	await _resetStoreForTests();
	await deleteDB('ttsu-sync');
	_setAutoSyncForTests(false);
});
test('intent is serialized, saved and seen contexts distinguish apps', async () => {
	const h = makeHead('A', 'a'),
		other = makeHead('B', 'b');
	assert.deepEqual(
		await Promise.all([setWordSaved(h, true, ctx()), setWordSaved(h, true, ctx())]),
		[true, true]
	);
	await recordSeen([other, h], ctx({ app: 'video' }));
	await setWordSaved(h, false, ctx());
	await setWordSaved(h, false, ctx());
	const rows = await (await openSyncDb()).getAll('outbox');
	assert.equal(rows.length, 4);
	const [set, history, seen, unsave] = rows;
	assert.equal(set.key, saveKey('A', 'a'));
	assert.equal(set.data.frequency, 420);
	assert.equal(set.data.gloss.length, 2);
	assert.equal(history.id, set.id + '-h');
	assert.deepEqual(history.data, { kind: 'saved', ...ctx(), app: 'reader' });
	assert.deepEqual(seen.data, { kind: 'seen', ...ctx(), app: 'video' });
	assert.deepEqual(unsave.data, { saved: false });
	assert.equal(get(savedWords).size, 0);
});
test("app 'vn' with location lands in set, saved and seen entries", async () => {
	const h = makeHead('VN', 'vn');
	const vnCtx = ctx({ app: 'vn', location: 'mini:start_1' });
	await setWordSaved(h, true, vnCtx);
	await recordSeen([h], vnCtx);
	const rows = await (await openSyncDb()).getAll('outbox');
	const [set, history, seen] = rows;
	assert.equal(set.data.location, 'mini:start_1');
	assert.deepEqual(history.data, { kind: 'saved', ...vnCtx });
	assert.deepEqual(seen.data, { kind: 'seen', ...vnCtx });
});
test('intent before init loads persisted stars and preserves other words', async () => {
	const a = makeHead('A', ''),
		b = makeHead('B', '');
	await setWordSaved(a, true, ctx({ app: 'video' }));
	await setWordSaved(b, true, ctx());
	await _resetStoreForTests();
	_setAutoSyncForTests(false);
	assert.equal(await setWordSaved(b, false, ctx()), false);
	assert.deepEqual([...get(savedWords).keys()], [saveKey('A', '')]);
});
test('fitWordEntry trims the full envelope by code point in priority order', () => {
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
	const envelope = (data, op = 'set') => ({
		id: base.id,
		at: base.at,
		device: 'device',
		type: 'word',
		key: 'x',
		op,
		data
	});
	const fit = (data) => fitWordEntry(envelope(data)).data;
	const lineBytes = (data) => entryBytes(envelope(data));
	assert.ok(entryBytes(fitWordEntry(envelope({ sentence: '😀'.repeat(4000) }, 'append'))) <= 8192);
	const fitted = fit(base);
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
		const res = fit(emojiLine);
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
	const fittedBook = fit(bigBook);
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
	const fittedDicts = fit(bigDicts);
	assert.ok(lineBytes(fittedDicts) <= 8192, `got ${lineBytes(fittedDicts)} bytes`);
	assert.equal(fittedDicts.gloss, undefined);
	assert.equal(fittedDicts.dictionaries, undefined);
	assert.equal(fittedDicts.op, 'save');
	assert.equal(fittedDicts.expression, '諦める');
	assert.equal(fittedDicts.reading, 'あきらめる');
	assert.equal(fittedDicts.sentence, '大切な例文です。');
});
test('saving writes suspended:false so a re-save un-suspends', async () => {
	const h = makeHead('C', 'c');
	await setWordSaved(h, true, ctx());
	await setWordSaved(h, false, ctx());
	const [set, , unsave] = await (await openSyncDb()).getAll('outbox');
	assert.equal(set.data.suspended, false);
	assert.equal(Object.hasOwn(unsave.data, 'suspended'), false);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitionText, glossFor } from './gloss.ts';

const sc = (content) => [{ type: 'structured-content', content }];
const term = (expression, reading, defs, seq = 1) => [expression, reading, null, '', 0, defs, seq, ''];

test('plain strings join with newlines', () => {
	assert.equal(definitionText(['a', { type: 'text', text: 'b' }]), 'a\nb');
});

test('ruby keeps base text only', () => {
	const out = definitionText(
		sc([
			{
				tag: 'ruby',
				content: ['冷', { tag: 'rp', content: '(' }, { tag: 'rt', content: 'さ' }, { tag: 'rp', content: ')' }]
			},
			'める'
		])
	);
	assert.equal(out, '冷める');
});

test('block tags break lines', () => {
	const list = definitionText(
		sc({
			tag: 'ol',
			content: [
				{ tag: 'li', content: 'one' },
				{ tag: 'li', content: 'two' }
			]
		})
	);
	assert.equal(list, 'one\ntwo');

	const blocks = definitionText(
		sc([
			{ tag: 'div', content: 'alpha' },
			{ tag: 'p', content: 'beta' },
			{ tag: 'table', content: [{ tag: 'tr', content: [{ tag: 'td', content: 'gamma' }] }] },
			'delta',
			{ tag: 'br' },
			{ tag: 'br' },
			'epsilon'
		])
	);
	assert.equal(blocks, 'alpha\nbeta\ngamma\ndelta\nepsilon');

	const messy = definitionText([
		'\n\n',
		{ type: 'structured-content', content: [{ tag: 'div', content: '\n\nfirst\n\n\n' }, { tag: 'br' }, { tag: 'p', content: 'second\n\n' }] },
		'\n'
	]);
	assert.equal(messy, 'first\nsecond');
});

test('table cells are separated', () => {
	const out = definitionText(
		sc({
			tag: 'tr',
			content: [
				{ tag: 'td', content: 'x' },
				{ tag: 'td', content: 'y' }
			]
		})
	);
	assert.equal(out, 'x\ty');

	const header = definitionText(
		sc({
			tag: 'tr',
			content: [
				{ tag: 'th', content: 'k' },
				{ tag: 'td', content: 'v' }
			]
		})
	);
	assert.equal(header, 'k\tv');
});

test('images are skipped', () => {
	assert.equal(definitionText([{ type: 'image', path: 'x' }]), '');
	assert.equal(definitionText(sc({ tag: 'img', path: 'x.png' })), '');
	assert.equal(definitionText([{ type: 'image', path: 'x' }, 'kept', { type: 'structured-content', content: { tag: 'img' } }]), 'kept');
});

test('glossFor order and pack ids', () => {
	const headword = {
		expression: '試す',
		reading: 'ためす',
		reasons: [],
		exact: true,
		frequency: null,
		pitches: [],
		isName: false,
		collapsed: false,
		blocks: [
			{
				packId: 'reikai-ja',
				title: 'Reikai',
				revision: '1',
				tags: {},
				records: [term('試す', 'ためす', ['sense 1']), term('試す', 'ためす', ['sense 2'])]
			},
			{
				packId: 'empty-pack',
				title: 'Empty',
				revision: '1',
				tags: {},
				records: [term('試す', 'ためす', [{ type: 'image', path: 'only-img.png' }])]
			},
			{
				packId: 'jitendex-en',
				title: 'Jitendex',
				revision: '2',
				tags: {},
				records: [term('試す', 'ためす', [{ type: 'text', text: 'to try' }])]
			}
		]
	};
	assert.deepEqual(glossFor(headword), [
		{ dictionary: 'reikai-ja', text: 'sense 1\nsense 2' },
		{ dictionary: 'jitendex-en', text: 'to try' }
	]);
});

test('attribution lines are skipped', () => {
	const defs = sc([
		{ tag: 'div', content: 'a meaning' },
		{ tag: 'div', data: { content: 'attribution' }, content: 'Credits | Sources' }
	]);
	assert.equal(definitionText(defs), 'a meaning');
});

test('glossFor appends cross-ref targets after the cross-ref record', () => {
	const ref = term('ほげる', 'ほげる', ['⇨ ふがる'], 1);
	const target = term('ふがる', 'ふがる', ['the real meaning'], 2);
	const h = {
		expression: 'ほげる',
		reading: 'ほげる',
		reasons: [],
		exact: true,
		frequency: null,
		pitches: [],
		isName: false,
		collapsed: false,
		blocks: [
			{
				packId: 'mono',
				title: 'Mono',
				revision: '1',
				tags: {},
				records: [ref],
				crossRefs: [{ recordIndex: 0, target: 'ふがる', records: [target] }]
			}
		]
	};
	assert.deepEqual(glossFor(h), [{ dictionary: 'mono', text: '⇨ ふがる\nthe real meaning' }]);
});

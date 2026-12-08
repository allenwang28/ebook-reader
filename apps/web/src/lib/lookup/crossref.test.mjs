import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crossrefTarget } from './crossref.ts';
import { fullEntryWithSeeAlso, meaningWithArrow, plainEntry, pureCrossref } from './test-crossref.mjs';

test('a pure cross-ref gives its target word', () => {
	assert.equal(crossrefTarget(pureCrossref('ほげる', 'ふがる')), 'ふがる');
});

test('full entries and plain entries are not cross-refs', () => {
	assert.equal(crossrefTarget(fullEntryWithSeeAlso('ほげる', 'invented meaning', 'ふがる')), null);
	assert.equal(crossrefTarget(meaningWithArrow('ほげる', 'invented meaning', 'ふがる')), null);
	assert.equal(crossrefTarget(plainEntry('ほげる', 'invented meaning')), null);
	assert.equal(crossrefTarget(['just a string']), null);
	assert.equal(crossrefTarget([]), null);
});

test('data flags are tested by presence, not truthiness', () => {
	const defs = pureCrossref('ほげる', 'ふがる');
	const text = JSON.stringify(defs).replaceAll('"ref":""', '"other":""');
	assert.equal(crossrefTarget(JSON.parse(text)), null);
});

// node --experimental-strip-types --test src/lib/sync/fit.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitString } from './fit.ts';

test('fitString keeps the longest fitting code-point prefix', () => {
  assert.equal(fitString('a𠮷b', (s) => s.length <= 2), 'a');
  assert.equal(fitString('a𠮷b', (s) => s.length <= 3), 'a𠮷');
  assert.equal(fitString('abc', () => false), '');
});

test('fitString returns the input when it fits', () => {
  assert.equal(fitString('𠮷𠮷𠮷', () => true), '𠮷𠮷𠮷');
});

// node --experimental-strip-types --test src/lib/explain/key.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explainKey, fnv1a64hex } from './key.ts';

test('fnv1a64hex vectors', () => {
  assert.equal(fnv1a64hex(''), 'cbf29ce484222325');
  assert.equal(fnv1a64hex('a'), 'af63dc4c8601ec8c');
  assert.equal(fnv1a64hex('foobar'), '85944171f73967e8');
});

test('explainKey hashes book and collapsed sentence', () => {
  assert.equal(explainKey('テスト本', '猫が 寝ている。'), '2e6ef1f2ce890815');
  assert.equal(explainKey('テスト本', '猫が寝ている。'), '2e6ef1f2ce890815');
  assert.notEqual(explainKey('別の本', '猫が寝ている。'), '2e6ef1f2ce890815');
});

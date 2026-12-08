// node --experimental-strip-types --test src/lib/explain/weak.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEntry } from '../sync/fold.ts';
import { weakPoints } from './weak.ts';

const NOW = Date.UTC(2026, 5, 1);
const DAY = 86_400_000;
let seq = 0;
const at = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();
const vote = (key, chunk, id, v, daysAgo = 1) => ({
  type: 'explain', key, device: 'd', id: `e${++seq}`, at: at(daysAgo), op: 'append',
  data: { kind: 'vote', chunk, grammar_id: id, vote: v }
});
const qa = (key, ids, daysAgo = 1) => ({
  type: 'explain', key, device: 'd', id: `e${++seq}`, at: at(daysAgo), op: 'append',
  data: { kind: 'qa', q: 'q', a: 'a', grammar_ids: ids }
});
function rows(entries) {
  const m = new Map();
  for (const e of entries) m.set(e.key, applyEntry(m.get(e.key), e));
  return m;
}

test('a later 👍 cancels a 👎 on the same point', () => {
  assert.deepEqual(weakPoints(rows([vote('r1', 'c', 'passive', -1, 3), vote('r1', 'c', 'passive', 1, 2)]), NOW), []);
});

test('two records with 👎 add up', () => {
  const r = rows([vote('r1', 'c', 'passive', -1), vote('r2', 'd', 'passive', -1), vote('r2', 'e', 'nagara', 1)]);
  assert.deepEqual(weakPoints(r, NOW), ['passive']);
  const scored = rows([vote('r1', 'c', 'passive', -1), vote('r2', 'd', 'passive', -1), vote('r3', 'x', 'nagara', -1), qa('r3', ['nagara']), qa('r4', ['nagara']), qa('r5', ['nagara'])]);
  // passive 4, nagara 2 + 3 = 5
  assert.deepEqual(weakPoints(scored, NOW), ['nagara', 'passive']);
});

test('votes older than 90 days are ignored', () => {
  assert.deepEqual(weakPoints(rows([vote('r1', 'c', 'passive', -1, 91)]), NOW), []);
  assert.deepEqual(weakPoints(rows([vote('r1', 'c', 'passive', -1, 89)]), NOW), ['passive']);
});

test('qa counts once per record', () => {
  const one = rows([qa('r1', ['nagara', 'nagara']), qa('r1', ['nagara']), vote('r9', 'x', 'te_iru', -1)]);
  const two = rows([qa('r1', ['nagara']), qa('r2', ['nagara']), vote('r9', 'x', 'te_iru', -1)]);
  // one record: nagara 1 < te_iru 2; two records: a tie at 2, broken by id
  assert.deepEqual(weakPoints(one, NOW), ['te_iru', 'nagara']);
  assert.deepEqual(weakPoints(two, NOW), ['nagara', 'te_iru']);
  assert.deepEqual(weakPoints(rows([qa('r1', ['nagara'], 95)]), NOW), []);
});

test('new: ids are excluded', () => {
  assert.deepEqual(weakPoints(rows([vote('r1', 'c', 'new:x', -1), qa('r2', ['new:x'])]), NOW), []);
});

test('top 8 with ties broken by id', () => {
  const ids = ['j', 'i', 'h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'];
  const entries = ids.map((id) => vote(`r-${id}`, 'c', id, -1));
  entries.push(vote('r-x', 'c', 'j', -1));
  assert.deepEqual(weakPoints(rows(entries), NOW), ['j', 'a', 'b', 'c', 'd', 'e', 'f', 'g']);
});

test('a later malformed vote does not hide an earlier 👎', () => {
  const r = rows([vote('r1', 'c', 'passive', -1, 3), vote('r1', 'c', 'passive', 2, 2), vote('r1', 'c', 'passive', 'x', 1)]);
  assert.deepEqual(weakPoints(r, NOW), ['passive']);
});

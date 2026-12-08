// node --experimental-strip-types --test src/lib/explain/actions.test.mjs
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { deleteDB } from 'idb';
import { get } from 'svelte/store';
import {
  _resetStoreForTests,
  _setAutoSyncForTests,
  entryBytes,
  MAX_ENTRY_BYTES,
  openSyncDb,
  records
} from '../sync/index.ts';
import { fitExplainEntry, recordDifferently, recordQa, recordVote, saveExplanation } from './actions.ts';
import { explainView } from './view.ts';

const encoder = new TextEncoder();
const bytes = (s) => encoder.encode(s).length;
const POINT = { chunk: '寝ている', grammar_id: 'te_iru', name: 'ている', explain: 'ongoing' };
const REPLY = {
  model: 'test/model',
  outline: [{ depth: 0, text: '寝ている', gloss: 'is sleeping' }],
  grammar: [POINT],
  translation: 'The cat is sleeping.'
};
const outbox = async () => (await openSyncDb()).getAll('outbox');

beforeEach(async () => {
  await _resetStoreForTests();
  await deleteDB('ttsu-sync');
  _setAutoSyncForTests(false);
});

test('each action writes one entry of the right shape', async () => {
  await saveExplanation('k1', '本', '猫が寝ている。', REPLY);
  await recordVote('k1', POINT, -1);
  await recordQa('k1', 'Why?', 'Because.', ['te_iru']);
  await recordDifferently('k1', POINT, 'Another way.');
  const rows = await outbox();
  assert.equal(rows.length, 4);
  for (const r of rows) {
    assert.equal(r.type, 'explain');
    assert.equal(r.key, 'k1');
    assert.match(r.id, /^[0-9a-f-]{36}$/);
    assert.ok(r.device && r.at);
  }
  const [set, vote, qa, diff] = rows;
  assert.equal(set.op, 'set');
  assert.deepEqual(set.data, { book: '本', sentence: '猫が寝ている。', ...REPLY });
  assert.equal(vote.op, 'append');
  assert.deepEqual(vote.data, { kind: 'vote', chunk: '寝ている', grammar_id: 'te_iru', vote: -1 });
  assert.deepEqual(qa.data, { kind: 'qa', q: 'Why?', a: 'Because.', grammar_ids: ['te_iru'] });
  assert.deepEqual(diff.data, { kind: 'differently', chunk: '寝ている', grammar_id: 'te_iru', a: 'Another way.' });
  assert.ok(set.at < vote.at && vote.at < qa.at && qa.at < diff.at);
});

test('a long book title is cut to 300 bytes on a character boundary', async () => {
  await saveExplanation('k2', '𠮷'.repeat(100), '猫。', REPLY);
  const [set] = await outbox();
  assert.ok(bytes(set.data.book) <= 300);
  assert.equal(set.data.book, '𠮷'.repeat(75));
});

test('a 20 000-char answer is trimmed to fit', async () => {
  await recordQa('k3', 'Why?', 'あ'.repeat(20_000), []);
  const [qa] = await outbox();
  assert.ok(entryBytes(qa) <= MAX_ENTRY_BYTES);
  assert.ok(qa.data.a.length > 1000);
  assert.equal(qa.data.q, 'Why?');
});

test('an oversized set trims the longest explains first', () => {
  const lengths = [3000, 3100, 3200, 3300, 3400, 2900];
  const grammar = lengths.map((n, i) => ({ chunk: 'c', grammar_id: `g${i}`, name: 'n', explain: 'x'.repeat(n) }));
  const entry = {
    id: 'i', at: '2026-01-01T00:00:00.000Z', device: 'd', type: 'explain', key: 'k', op: 'set',
    data: { book: 'b', sentence: 's', model: 'm', outline: REPLY.outline, grammar, translation: 't' }
  };
  const fitted = fitExplainEntry(entry);
  assert.ok(entryBytes(fitted) <= MAX_ENTRY_BYTES);
  assert.equal(fitted.data.grammar[5].explain, 'x'.repeat(2900));
  assert.equal(fitted.data.translation, 't');
  assert.equal(entry.data.grammar[4].explain.length, 3400, 'input not mutated');
  assert.equal(fitExplainEntry(fitted), fitted, 'a fitting entry is returned as is');
});

test('an entry that cannot fit throws', () => {
  const entry = {
    id: 'i', at: '2026-01-01T00:00:00.000Z', device: 'd', type: 'explain', key: 'k'.repeat(9000), op: 'append',
    data: { kind: 'vote', chunk: 'c', grammar_id: 'g', vote: 1 }
  };
  assert.throws(() => fitExplainEntry(entry), RangeError);
});

test('vote, qa and differently show in the view', async () => {
  await saveExplanation('k4', '本', '猫が寝ている。', REPLY);
  await recordVote('k4', POINT, 1);
  await recordVote('k4', POINT, -1);
  await recordQa('k4', 'Why?', 'Because.', []);
  await recordDifferently('k4', POINT, 'Another way.');
  const v = explainView(get(records('explain')).get('k4'));
  assert.equal(v.explanation.translation, 'The cat is sleeping.');
  assert.equal(v.votes.get('寝ている\0te_iru'), -1);
  assert.deepEqual(v.qa, [{ q: 'Why?', a: 'Because.' }]);
  assert.equal(v.differently.get('寝ている\0te_iru'), 'Another way.');
});

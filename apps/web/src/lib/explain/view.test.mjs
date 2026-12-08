// node --experimental-strip-types --test src/lib/explain/view.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEntry } from '../sync/fold.ts';
import { explainView, pointKey } from './view.ts';

const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
const entry = (id, n, op, data) => ({ type: 'explain', key: 'k', device: 'd', id, at: at(n), op, data });
const fold = (entries) => entries.reduce((r, e) => applyEntry(r, e), undefined);
const SET = entry('s', 0, 'set', {
  book: '本',
  sentence: '猫が寝ている。',
  model: 'm',
  outline: [{ depth: 0, text: '寝ている', gloss: 'is sleeping' }],
  grammar: [{ chunk: '寝ている', grammar_id: 'te_iru', name: 'ている', explain: 'ongoing' }],
  translation: 'The cat is sleeping.'
});
const P = { chunk: '寝ている', grammar_id: 'te_iru' };

test('explanation from fields', () => {
  const v = explainView(fold([SET]));
  assert.equal(v.explanation.sentence, '猫が寝ている。');
  assert.equal(v.explanation.translation, 'The cat is sleeping.');
  assert.equal(v.explanation.outline.length, 1);
  assert.equal(explainView(undefined).explanation, null);
});

test('latest vote wins regardless of history insertion order', () => {
  const up = entry('v1', 2, 'append', { kind: 'vote', ...P, vote: 1 });
  const down = entry('v2', 5, 'append', { kind: 'vote', ...P, vote: -1 });
  for (const order of [[SET, up, down], [down, SET, up]]) {
    assert.equal(explainView(fold(order)).votes.get(pointKey(P)), -1);
  }
});

test('qa stays in (at, id) order', () => {
  const q2 = entry('b', 3, 'append', { kind: 'qa', q: 'second', a: 'A2', grammar_ids: [] });
  const q1 = entry('z', 1, 'append', { kind: 'qa', q: 'first', a: 'A1', grammar_ids: ['te_iru'] });
  const q3 = entry('a', 3, 'append', { kind: 'qa', q: 'third?', a: 'A3', grammar_ids: [] });
  assert.deepEqual(
    explainView(fold([SET, q2, q3, q1])).qa,
    [
      { q: 'first', a: 'A1' },
      { q: 'third?', a: 'A3' },
      { q: 'second', a: 'A2' }
    ]
  );
});

test('differently is keyed by (chunk, grammar_id)', () => {
  const a = entry('d1', 1, 'append', { kind: 'differently', chunk: '寝ている', grammar_id: 'te_iru', a: 'one' });
  const b = entry('d2', 2, 'append', { kind: 'differently', chunk: '寝ている', grammar_id: 'te_ita', a: 'two' });
  const c = entry('d3', 3, 'append', { kind: 'differently', chunk: '寝ている', grammar_id: 'te_iru', a: 'three' });
  const v = explainView(fold([SET, c, b, a]));
  assert.equal(v.differently.get(pointKey(P)), 'three');
  assert.equal(v.differently.get(pointKey({ chunk: '寝ている', grammar_id: 'te_ita' })), 'two');
});

test('malformed records and items are ignored', () => {
  const bad = entry('s', 0, 'set', { ...SET.data, outline: 'nope' });
  assert.equal(explainView(fold([bad])).explanation, null);
  const junk = [
    entry('j1', 1, 'append', { kind: 'vote', ...P, vote: 2 }),
    entry('j2', 2, 'append', { kind: 'qa', q: 1, a: 'x' }),
    entry('j3', 3, 'append', { kind: 'mystery' }),
    entry('j4', 4, 'append', { kind: 'differently', chunk: '寝ている' })
  ];
  const v = explainView(fold([SET, ...junk]));
  assert.equal(v.votes.size, 0);
  assert.equal(v.qa.length, 0);
  assert.equal(v.differently.size, 0);
});

test('a stored explanation with a corrupt outline line or grammar point is ignored', () => {
  const corrupt = [
    { outline: [{ depth: 0, text: '寝ている' }] },
    { outline: [{ depth: 0.5, text: '寝ている', gloss: 'g' }] },
    { outline: [null] },
    { grammar: [{ chunk: '寝ている', grammar_id: 'te_iru', name: 'ている' }] },
    { grammar: [{ chunk: 1, grammar_id: 'te_iru', name: 'ている', explain: 'e' }] },
    { grammar: ['te_iru'] }
  ];
  for (const patch of corrupt) {
    assert.equal(explainView(fold([entry('s', 0, 'set', { ...SET.data, ...patch })])).explanation, null, JSON.stringify(patch));
  }
});

test('stored items are copied field by field', () => {
  const extra = entry('s', 0, 'set', {
    ...SET.data,
    outline: [{ depth: 0, text: '寝ている', gloss: 'is sleeping', junk: 1 }],
    grammar: [{ ...SET.data.grammar[0], junk: 2 }]
  });
  const e = explainView(fold([extra])).explanation;
  assert.deepEqual(e.outline, SET.data.outline);
  assert.deepEqual(e.grammar, SET.data.grammar);
});

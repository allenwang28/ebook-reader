// node --experimental-strip-types --test src/lib/explain/brackets.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bracketTokens as raw, focusOrder } from './brackets.ts';

const bracketTokens = (s, o) => raw(s, o)?.tokens ?? null;

const S = '子どもの頃に母に起こされていたせいか、今でも早く目が覚める。';
const line = (depth, text) => ({ depth, text, gloss: 'g' });
const show = (tokens) => tokens.map((t) => (t.kind === 'text' ? t.text : t.kind === 'open' ? '[' : ']')).join('');
const colours = (tokens) => tokens.filter((t) => t.kind !== 'text').map((t) => t.colour);
const core = (tokens) => tokens.filter((t) => t.kind === 'text' && t.core).map((t) => t.text).join('');

const NESTED = [line(0, '目が覚める'), line(1, '今でも早く'), line(1, 'せいか'), line(2, '子どもの頃に母に起こされていた')];

test('nested brackets and core', () => {
  const tokens = bracketTokens(S, NESTED);
  assert.equal(show(tokens), '[[子どもの頃に母に起こされていた]せいか]、[今でも早く]目が覚める。');
  assert.equal(core(tokens), '目が覚める');
  assert.deepEqual(colours(tokens), [1, 2, 2, 1, 1, 1]);
});

test('out-of-order depth-1 lines still bracket', () => {
  const reordered = [line(0, '目が覚める'), line(1, 'せいか'), line(2, '子どもの頃に母に起こされていた'), line(1, '今でも早く')];
  assert.deepEqual(bracketTokens(S, reordered), bracketTokens(S, NESTED));
});

test('repeated substring resolves left to right', () => {
  const tokens = bracketTokens('犬が来て、犬が鳴いた。', [line(0, '鳴いた'), line(1, '犬が'), line(1, '犬が')]);
  assert.equal(show(tokens), '[犬が]来て、[犬が]鳴いた。');
});

test('touching spans are disjoint', () => {
  const tokens = bracketTokens('雨が降って寒い。', [line(0, '寒い'), line(1, '雨が'), line(1, '降って')]);
  assert.equal(show(tokens), '[雨が][降って]寒い。');
});

test('crossing hulls: the later one falls back to its own chunk', () => {
  const tokens = bracketTokens(S, [line(0, '目が覚める'), line(1, '子どもの頃に母に'), line(1, '母に起こされていた')]);
  assert.equal(show(tokens), '[子どもの頃に母に]起こされていたせいか、今でも早く目が覚める。');
});

test('chunk missing: that line is dropped', () => {
  assert.equal(show(bracketTokens(S, [line(0, '目が覚める'), line(1, '昨日'), line(1, '今でも早く')])), '子どもの頃に母に起こされていたせいか、[今でも早く]目が覚める。');
});

test('line cutting across the core is dropped', () => {
  assert.equal(show(bracketTokens(S, [line(0, '目が覚める'), line(1, '早く目が')])), S);
});

test('messy real outline: repeats and core overlaps still draw the rest', () => {
  const s = '僕はウェイターを呼んでメニューを見せてもらった。';
  const out = [line(0, '見せてもらった'), line(1, '僕は'), line(1, 'ウェイターを呼んで'), line(2, 'ウェイターを呼んで'), line(1, 'メニューを見せてもらった'), line(2, 'メニューを見せて')];
  const tokens = bracketTokens(s, out);
  assert.equal(show(tokens), '[僕は][ウェイターを呼んで][メニューを見せてもらった]。');
  assert.equal(core(tokens), '見せてもらった');
});

test('nothing found → null', () => {
  assert.equal(bracketTokens(S, []), null);
  assert.equal(bracketTokens(S, [line(0, '昨日')]), null);
});

test('text tokens point at their innermost bracket', () => {
  const r = raw(S, NESTED);
  const t = r.tokens.find((x) => x.kind === 'text' && x.text.startsWith('子ども'));
  assert.deepEqual(r.brackets[t.bracket], { start: 0, end: 15, colour: 2 });
});

test('focusOrder moves points inside the focus first, stable otherwise', () => {
  const pts = [{ chunk: '目が覚める' }, { chunk: '起こされていた' }, { chunk: 'せいか' }];
  assert.deepEqual(focusOrder(S, pts, { start: 0, end: 18 }).map((p) => p.chunk), ['起こされていた', 'せいか', '目が覚める']);
  assert.equal(focusOrder(S, pts, null), pts);
});

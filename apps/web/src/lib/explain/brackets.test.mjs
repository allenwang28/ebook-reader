// node --experimental-strip-types --test src/lib/explain/brackets.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bracketTokens } from './brackets.ts';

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

test('crossing hulls → null', () => {
  assert.equal(bracketTokens(S, [line(0, '目が覚める'), line(1, '子どもの頃に母に'), line(1, '母に起こされていた')]), null);
});

test('chunk missing → null', () => {
  assert.equal(bracketTokens(S, [line(0, '目が覚める'), line(1, '昨日')]), null);
});

test('hull overlapping core → null', () => {
  assert.equal(bracketTokens(S, [line(0, '目が覚める'), line(1, '早く目が')]), null);
});

test('invalid structure → null', () => {
  assert.equal(bracketTokens(S, []), null);
  assert.equal(bracketTokens(S, [line(1, 'せいか')]), null);
  assert.equal(bracketTokens(S, [line(0, '目が覚める'), line(0, 'せいか')]), null);
  assert.equal(bracketTokens(S, [line(0, '目が覚める'), line(2, 'せいか')]), null);
  const deep = [line(0, '目が覚める'), line(1, '子ども'), line(2, 'の'), line(3, '頃'), line(4, 'に'), line(5, '母')];
  assert.equal(bracketTokens(S, deep), null);
});

// node --experimental-strip-types --test src/lib/lookup/sentence.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { el, fakeDoc, txt } from './fakedom.mjs';
import { sentenceAround } from './sentence.ts';

test('sentence between 。！？ around the tap', () => {
  const t = txt('彼は来た。私は食べる！ほんとう？はい。');
  const p = el('P', t);
  fakeDoc(p);
  assert.equal(sentenceAround(p, t, t.data.indexOf('食')), '私は食べる！');
  assert.equal(sentenceAround(p, t, 0), '彼は来た。');
  assert.equal(sentenceAround(p, t, t.data.indexOf('ほ')), 'ほんとう？');
});

test('closing quotes stay with their sentence', () => {
  const t = txt('「行く。」彼は言った。');
  const p = el('P', t);
  fakeDoc(p);
  assert.equal(sentenceAround(p, t, t.data.indexOf('彼')), '彼は言った。');
  assert.equal(sentenceAround(p, t, 1), '「行く。」');
});

test('furigana removed, across inline nodes', () => {
  const a = txt('今日は');
  const base = txt('天気');
  const c = txt('がいい。次');
  const p = el('P', a, el('RUBY', base, el('RP', txt('(')), el('RT', txt('てんき')), el('RP', txt(')'))), c);
  fakeDoc(p);
  assert.equal(sentenceAround(p, base, 1), '今日は天気がいい。');
  assert.equal(sentenceAround(p, c, 5), '次');
});

test('does not cross block boundaries', () => {
  const a = txt('はじめ');
  const b = txt('つづき');
  const root = el('DIV', el('P', a), el('P', b));
  fakeDoc(root);
  assert.equal(sentenceAround(root.childNodes[0], a, 1), 'はじめ');
});

test('500 cap is centred on the tapped word in code points', () => {
  const body = 'あ'.repeat(600) + 'X' + 'い'.repeat(600);
  const t = txt(body);
  const p = el('P', t);
  fakeDoc(p);
  const s = sentenceAround(p, t, 600);
  const cps = [...s];
  assert.equal(cps.length, 500);
  assert.equal(cps.indexOf('X'), 250);
  const near = sentenceAround(p, t, 3);
  assert.equal([...near].length, 500);
  assert.equal(near.startsWith('ああ'), true);
});

test('short and cap-exact sentences untouched; max param respected', () => {
  const t = txt('あいうえお');
  const p = el('P', t);
  fakeDoc(p);
  assert.equal(sentenceAround(p, t, 2), 'あいうえお');
  assert.equal(sentenceAround(p, t, 2, 3), 'いうえ');
});

// node --experimental-strip-types --test src/lib/lookup/pitch.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { morae, pitchHighs } from './pitch.ts';

test('small kana join the previous mora, っ is its own', () => {
  assert.deepEqual(morae('きゃっきゃ'), ['きゃ', 'っ', 'きゃ']);
});

test('long vowel mark is its own mora (katakana)', () => {
  assert.deepEqual(morae('アーカイブ'), ['ア', 'ー', 'カ', 'イ', 'ブ']);
});

test('katakana small kana join', () => {
  assert.deepEqual(morae('パーティー'), ['パ', 'ー', 'ティ', 'ー']);
});

test('empty and plain kana', () => {
  assert.deepEqual(morae(''), []);
  assert.deepEqual(morae('さめる'), ['さ', 'め', 'る']);
});

test('pitchHighs: n = morae 2..n high', () => {
  assert.deepEqual(pitchHighs('さめる', 2), [false, true, false]);
  assert.deepEqual(pitchHighs('さめる', 3), [false, true, true]);
});

test('pitchHighs: 0 is first low, rest high', () => {
  assert.deepEqual(pitchHighs('さめる', 0), [false, true, true]);
});

test('pitchHighs: 1 is first high, rest low', () => {
  assert.deepEqual(pitchHighs('さめる', 1), [true, false, false]);
});

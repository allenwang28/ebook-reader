// node --experimental-strip-types --test src/lib/lookup/scan.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { el, fakeDoc, txt } from './fakedom.mjs';
import { isBlankChar, pickCharacter, rangesFor, tapTextAt, withLookback } from './scan.ts';

const rect = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b });

test('caret after the char picks the previous char when its rect holds the point', () => {
  const t = txt('食べる');
  const p = el('P', t);
  fakeDoc(p);
  const rects = { 0: rect(0, 0, 10, 10), 1: rect(10, 0, 20, 10), 2: rect(20, 0, 30, 10) };
  const rectOf = (_n, i) => rects[i] ?? null;
  assert.deepEqual(pickCharacter(t, 1, rectOf, 5, 5), { node: t, offset: 0 });
  assert.deepEqual(pickCharacter(t, 1, rectOf, 15, 5), { node: t, offset: 1 });
});

test('neither rect contains the point -> null', () => {
  const t = txt('食べる');
  fakeDoc(el('P', t));
  const rectOf = (_n, i) => rect(i * 10, 0, i * 10 + 10, 10);
  assert.equal(pickCharacter(t, 1, rectOf, 95, 95), null);
});

test('caret at a text node boundary considers the neighbouring node', () => {
  const a = txt('あ');
  const b = txt('い');
  const p = el('P', a, el('SPAN', b));
  fakeDoc(p);
  const rectOf = (n, i) => (n === b && i === 0 ? rect(10, 0, 20, 10) : n === a ? rect(0, 0, 10, 10) : null);
  assert.deepEqual(pickCharacter(a, 1, rectOf, 15, 5), { node: b, offset: 0 });
  assert.deepEqual(pickCharacter(b, 0, rectOf, 5, 5), { node: a, offset: 0 });
});

test('surrogate pair is one character', () => {
  const t = txt('𠮟る');
  fakeDoc(el('P', t));
  const rectOf = (_n, i) => (i === 0 ? rect(0, 0, 10, 10) : i === 2 ? rect(10, 0, 20, 10) : null);
  assert.deepEqual(pickCharacter(t, 2, rectOf, 5, 5), { node: t, offset: 0 });
  assert.deepEqual(pickCharacter(t, 2, rectOf, 15, 5), { node: t, offset: 2 });
  const tt = tapTextAt(t, 0, 16);
  assert.equal(tt.text, '𠮟る');
  assert.deepEqual([...tt.text].length, 2);
});

test('rt text maps to the ruby base', () => {
  const base = txt('漢字');
  const rt = txt('かんじ');
  const ruby = el('RUBY', base, el('RT', rt));
  fakeDoc(el('P', ruby));
  const rectOf = () => {
    throw new Error('no rect needed');
  };
  assert.deepEqual(pickCharacter(rt, 1, rectOf, 0, 0), { node: base, offset: 0 });
});

test('non-text hit is blank', () => {
  const rectOf = () => null;
  assert.equal(pickCharacter(null, 0, rectOf, 0, 0), null);
  assert.equal(pickCharacter(el('IMG'), 0, rectOf, 0, 0), null);
  assert.equal(pickCharacter(el('svg'), 0, rectOf, 0, 0), null);
  assert.equal(pickCharacter(undefined, 0, rectOf, 0, 0), null);
});

test('punctuation and whitespace are blank', () => {
  for (const c of ['。', '「', '」', '、', ' ', '　', '\n', '！', '・']) {
    assert.equal(isBlankChar(c), true, JSON.stringify(c));
  }
  for (const c of ['食', 'あ', 'ア', 'ー', '𠮟', 'a']) assert.equal(isBlankChar(c), false, c);
  assert.equal(isBlankChar(''), true);
});

test('pickCharacter: tapping punctuation is a blank tap', () => {
  const t = txt('。あ');
  fakeDoc(el('P', t));
  const rectOf = (_n, i) => rect(i * 10, 0, i * 10 + 10, 10);
  assert.equal(pickCharacter(t, 1, rectOf, 5, 5), null);
});

test('furigana skipped collecting forward text', () => {
  const p = el(
    'P',
    txt('私は'),
    el('RUBY', txt('漢字'), el('RP', txt('(')), el('RT', txt('かんじ')), el('RP', txt(')'))),
    txt('です')
  );
  fakeDoc(p);
  const first = p.childNodes[0];
  const t = tapTextAt(first, 0, 16);
  assert.equal(t.text, '私は漢字です');
  assert.equal(t.tapIndex, 0);
  assert.equal(t.block, p);
  assert.equal(t.slices.length, 3);
  assert.deepEqual(t.slices[1], { node: p.childNodes[1].childNodes[0], start: 0, end: 2 });
});

test('scan caps at 16 code points', () => {
  const t = txt('あ'.repeat(30));
  fakeDoc(el('P', t));
  const r = tapTextAt(t, 2, 16);
  assert.equal([...r.text].length, 16);
  assert.deepEqual(r.slices, [{ node: t, start: 2, end: 18 }]);
});

test('scan stops at block end', () => {
  const t1 = txt('おわり');
  const t2 = txt('つぎ');
  const root = el('DIV', el('P', t1), el('P', t2));
  fakeDoc(root);
  assert.equal(tapTextAt(t1, 1, 16).text, 'わり');
  // a block shorter than 16, last character
  assert.equal(tapTextAt(t1, 2, 16).text, 'り');
});

test('scan stops at a nested block, <br> and images inside the block', () => {
  const a = txt('あい');
  const b = txt('う');
  const c = txt('え');
  const d = txt('お');
  const root = el('DIV', a, el('P', b), c, el('BR'), d);
  fakeDoc(root);
  assert.equal(tapTextAt(a, 0, 16).text, 'あい');
  assert.equal(tapTextAt(c, 0, 16).text, 'え');
  assert.equal(tapTextAt(d, 0, 16).text, 'お');
  assert.equal(tapTextAt(b, 0, 16).block.tagName, 'P');
});

test('furigana-only block yields no scan text via pickCharacter', () => {
  const rt = txt('かん');
  const root = el('P', el('RUBY', el('RT', rt)));
  fakeDoc(root);
  assert.equal(pickCharacter(rt, 0, () => null, 0, 0), null);
});

test('withLookback starts earlier inside the block, tapIndex adjusted', () => {
  const a = txt('あい');
  const b = txt('うえお');
  const p = el('P', a, el('SPAN', b));
  fakeDoc(p);
  const t = tapTextAt(b, 1, 16); // えお
  const lb = withLookback(t, 2);
  assert.equal(lb.text, 'いうえお');
  assert.equal(lb.tapIndex, 2);
  const lb2 = withLookback(tapTextAt(b, 0, 16), 2);
  assert.equal(lb2.text, 'あいうえお');
  assert.equal(lb2.tapIndex, 2);
  assert.deepEqual(lb2.slices, [
    { node: a, start: 0, end: 2 },
    { node: b, start: 0, end: 3 }
  ]);
});

test('withLookback null when not enough chars in the block, or blank, or across blocks', () => {
  const a = txt('あ');
  const b = txt('い');
  const root = el('DIV', el('P', a), el('P', b));
  fakeDoc(root);
  assert.equal(withLookback(tapTextAt(b, 0, 16), 1), null);
  assert.equal(withLookback(tapTextAt(a, 0, 16), 1), null);
  const c = txt('「あい');
  fakeDoc(el('P', c));
  assert.equal(withLookback(tapTextAt(c, 2, 16), 2), null);
  assert.equal(withLookback(tapTextAt(c, 2, 16), 1).text, 'あい');
});

test('withLookback counts surrogate pairs as one', () => {
  const c = txt('𠮟る');
  fakeDoc(el('P', c));
  const lb = withLookback(tapTextAt(c, 2, 16), 1);
  assert.equal(lb.text, '𠮟る');
  assert.equal(lb.tapIndex, 1);
});

test('rangesFor: one Range per base-text slice, never rt, starting at tapIndex', () => {
  const p = el(
    'P',
    txt('私は'),
    el('RUBY', txt('漢字'), el('RT', txt('かんじ'))),
    txt('です')
  );
  fakeDoc(p);
  const t = tapTextAt(p.childNodes[0], 0, 16);
  const rs = rangesFor(t, 5);
  assert.equal(rs.length, 3);
  assert.deepEqual(rs[0].start, [p.childNodes[0], 0]);
  assert.deepEqual(rs[0].end, [p.childNodes[0], 2]);
  assert.deepEqual(rs[1].start, [p.childNodes[1].childNodes[0], 0]);
  assert.deepEqual(rs[1].end, [p.childNodes[1].childNodes[0], 2]);
  assert.deepEqual(rs[2].end, [p.childNodes[2], 1]);
  const partial = rangesFor(t, 3);
  assert.equal(partial.length, 2);
  assert.deepEqual(partial[1].end, [p.childNodes[1].childNodes[0], 1]);
  // via lookback: tapIndex skipped
  const lb = withLookback(tapTextAt(p.childNodes[2], 0, 16), 2);
  const r2 = rangesFor(lb, 2);
  assert.equal(r2.length, 1);
  assert.deepEqual(r2[0].start, [p.childNodes[2], 0]);
});

test('rangesFor handles surrogate pairs in utf16 units', () => {
  const c = txt('𠮟るよ');
  fakeDoc(el('P', c));
  const rs = rangesFor(tapTextAt(c, 0, 16), 2);
  assert.deepEqual(rs[0].end, [c, 3]);
  assert.deepEqual(rangesFor(tapTextAt(c, 0, 16), 0), []);
});

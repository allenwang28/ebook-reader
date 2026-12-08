// node --experimental-strip-types --test src/lib/lookup/passage.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { el, fakeDoc, txt } from './fakedom.mjs';
import { collapseContext, collapseWhitespace, passageAround } from './passage.ts';

const wrapper = (...children) => Object.assign(el('DIV', ...children), { className: 'ttu-book-html-wrapper' });
const cps = (s) => Array.from(s).length;

test('collapseWhitespace table', () => {
  const table = [
    ['これは テスト です。', 'これはテストです。'],
    ['Hello  world は英語。', 'Hello world は英語。'],
    [' 先頭と末尾 ', '先頭と末尾'],
    ['改行\nを\n消す', '改行を消す'],
    ['日本　語', '日本語'],
    ['abc　def', 'abc def']
  ];
  for (const [input, want] of table) assert.equal(collapseWhitespace(input), want, input);
});

test('collapseContext keeps one newline per line break', () => {
  assert.equal(collapseContext('\n\n一つ目。\n \n二つ目 です。 \n'), '一つ目。\n二つ目です。');
  assert.equal(collapseContext('a  b\tc'), 'a b c');
});

test('before and after across paragraphs', () => {
  const t = txt('二つ目の文。三つ目の文。');
  const p = el('P', t);
  const root = wrapper(el('P', txt('一つ目の文。')), p, el('P', txt('四つ目。')));
  fakeDoc(root);
  assert.deepEqual(passageAround(p, t, t.data.indexOf('三')), {
    sentence: '三つ目の文。',
    before: '一つ目の文。\n二つ目の文。',
    after: '四つ目。'
  });
});

test('furigana skipped in context', () => {
  const t = txt('次の文。');
  const p = el('P', t);
  const root = wrapper(el('P', el('RUBY', txt('漢'), el('RT', txt('かん'))), txt('字。')), p);
  fakeDoc(root);
  assert.equal(passageAround(p, t, 0).before, '漢字。');
});

test('br is a newline', () => {
  const a = txt('一行目');
  const b = txt('二行目。');
  const p = el('P', a, el('BR'), b);
  const root = wrapper(p);
  fakeDoc(root);
  assert.deepEqual(passageAround(p, b, 1), { sentence: '二行目。', before: '一行目', after: '' });
});

test('caps count code points', () => {
  const t = txt('真ん中の文。');
  const p = el('P', t);
  const root = wrapper(el('P', txt('𠮷'.repeat(450))), p, el('P', txt('𠮷'.repeat(200))));
  fakeDoc(root);
  const r = passageAround(p, t, 1);
  assert.equal(cps(r.before), 400);
  assert.equal(cps(r.after), 150);
  assert.equal(r.before, '𠮷'.repeat(400));
  assert.equal(r.after, '𠮷'.repeat(150));
});

test('bounded to chapter', () => {
  for (const mark of [{ className: 'ttu-book-html-wrapper' }, { id: 'section-2' }]) {
    const first = Object.assign(el('DIV', el('P', txt('前の章。'))), mark.id ? { id: 'section-1' } : mark);
    const t = txt('今の章。');
    const p = el('P', t);
    const second = Object.assign(el('DIV', el('P', txt('同じ章。')), p), mark);
    const root = el('DIV', first, second);
    fakeDoc(root);
    assert.equal(passageAround(p, t, 0).before, '同じ章。', JSON.stringify(mark));
  }
});

test('sentence whitespace collapsed', () => {
  const t = txt('これは テスト です。');
  const p = el('P', t);
  fakeDoc(wrapper(p));
  assert.equal(passageAround(p, t, 1).sentence, 'これはテストです。');
});

test('same sentence from any tapped word', () => {
  const t = txt('前文。猫が 寝ている。後文。');
  const p = el('P', t);
  fakeDoc(wrapper(p));
  const a = passageAround(p, t, t.data.indexOf('猫'));
  const b = passageAround(p, t, t.data.indexOf('寝'));
  assert.deepEqual(a, b);
  assert.deepEqual(a, { sentence: '猫が寝ている。', before: '前文。', after: '後文。' });
});

test('no sentence gives an empty passage', () => {
  const t = txt('   ');
  const p = el('P', t);
  fakeDoc(wrapper(p));
  assert.deepEqual(passageAround(p, t, 1), { sentence: '', before: '', after: '' });
});

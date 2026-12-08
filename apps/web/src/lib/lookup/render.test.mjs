import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderDefinitions, renderTags } from './render.ts';

class FEl {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  appendChild(c) {
    this.children.push(c);
    return c;
  }
}
const doc = {
  createElement: (t) => new FEl(t),
  createTextNode: (text) => ({ text })
};
// innerHTML must never be touched: make it a trap.
Object.defineProperty(FEl.prototype, 'innerHTML', {
  set() {
    throw new Error('innerHTML used');
  }
});
const sc = (content) => [{ type: 'structured-content', content }];
const render = (content) => renderDefinitions(sc(content), doc);
const textOf = (n) => (n.text !== undefined ? n.text : n.children.map(textOf).join(''));

test('strings and text items become text nodes', () => {
  const out = renderDefinitions(['to eat', { type: 'text', text: 'plain' }], doc);
  assert.deepEqual(out, [{ text: 'to eat' }, { text: 'plain' }]);
});

test('non-structured arrays and junk are ignored', () => {
  assert.deepEqual(renderDefinitions([['a', 'b'], 3, null, { type: 'image' }], doc), []);
});

test('allowed tags are kept', () => {
  for (const t of 'div span ol ul li ruby rt rp table thead tbody tfoot tr td th br details summary'.split(' ')) {
    const [n] = render({ tag: t, content: 'x' });
    assert.equal(n.tag, t);
  }
});

test('a becomes span without href', () => {
  const [n] = render({ tag: 'a', href: '?query=x', content: 'ref' });
  assert.equal(n.tag, 'span');
  assert.equal(n.attrs.href, undefined);
  assert.equal(textOf(n), 'ref');
});

test('img dropped; unknown tag renders children', () => {
  assert.deepEqual(render({ tag: 'img', path: 'x.png' }), []);
  const out = render({ tag: 'script', content: ['hi', { tag: 'b', content: 'there' }] });
  assert.deepEqual(out, [{ text: 'hi' }, { text: 'there' }]);
});

test('attributes: lang, title, integer colSpan/rowSpan on td/th only', () => {
  const [td] = render({ tag: 'td', lang: 'ja', title: 'T', colSpan: 2, rowSpan: 3, onclick: 'x', content: 'c' });
  assert.deepEqual(td.attrs, { lang: 'ja', title: 'T', colspan: '2', rowspan: '3' });
  const [span] = render({ tag: 'span', colSpan: 2, content: 'c' });
  assert.equal(span.attrs.colspan, undefined);
  const [bad] = render({ tag: 'td', colSpan: 2.5, rowSpan: '3', content: 'c' });
  assert.deepEqual(bad.attrs, {});
});

test('data becomes data-sc-*; invalid names skipped, 使い分け kept', () => {
  const [n] = render({
    tag: 'div',
    data: { content: 'glossary', 使い分け: '', 'bad key': 'x', 'a"b': 'x', 'a=b': 'x', '': 'x', num: 5 },
    content: 'x'
  });
  assert.deepEqual(n.attrs, {
    'data-sc-content': 'glossary',
    'data-sc-使い分け': '',
    'data-sc-num': '5'
  });
});

test('style whitelist and units', () => {
  const [n] = render({
    tag: 'span',
    style: {
      fontWeight: 'bold',
      fontStyle: 'italic',
      fontSize: '120%',
      textDecorationLine: 'underline',
      verticalAlign: 'super',
      listStyleType: '"①"',
      marginLeft: '1em',
      paddingLeft: '2em',
      color: 'red',
      position: 'fixed',
      background: 'url(x)'
    },
    content: 'x'
  });
  assert.equal(
    n.attrs.style,
    'font-weight:bold;font-style:italic;font-size:120%;text-decoration-line:underline;vertical-align:super;list-style-type:"①";margin-left:1em;padding-left:2em'
  );
  const [m] = render({
    tag: 'span',
    style: { fontSize: '12px', marginLeft: '10px', paddingLeft: '1%', fontWeight: 'bold;color:red', listStyleType: 'url(x)' },
    content: 'x'
  });
  assert.equal(m.attrs.style, undefined);
});

test('nested arrays and strings inside structured content', () => {
  const out = render(['a', ['b', { tag: 'li', content: 'c' }], 7, null]);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { text: 'a' });
  assert.equal(out[2].tag, 'li');
});

test('deeply nested content does not overflow', () => {
  let c = 'x';
  for (let i = 0; i < 5000; i++) c = { tag: 'div', content: c };
  assert.doesNotThrow(() => render(c));
});

test('renderTags splits on ASCII space only and adds notes as title', () => {
  const notes = { 'old kanji form': ['x', 'old kanji form note'] };
  const out = renderTags('old kanji form ★', notes, doc);
  assert.equal(out.length, 2);
  assert.equal(out[0].tag, 'span');
  assert.equal(out[0].attrs.class, 'lookup-tag');
  assert.equal(out[0].attrs.title, 'old kanji form note');
  assert.equal(textOf(out[0]), 'old kanji form');
  assert.equal(out[1].attrs.title, undefined);
  assert.equal(renderTags('a  b', {}, doc).length, 2);
  assert.deepEqual(renderTags(null, {}, doc), []);
  assert.deepEqual(renderTags('', {}, doc), []);
});

test('unsafe quoted listStyleType and oversized numbers are rejected', () => {
  for (const bad of ['"ab\\"', '"a\nb"', '"\\75rl(x"', '"a;b"', '"a\u0000b"']) {
    const [n] = render({ tag: 'ul', style: { listStyleType: bad }, content: 'x' });
    assert.equal(n.attrs.style, undefined, JSON.stringify(bad));
  }
  const [m] = render({ tag: 'span', style: { fontSize: '1000em', marginLeft: '9999em' }, content: 'x' });
  assert.equal(m.attrs.style, undefined);
  const [k] = render({ tag: 'span', style: { fontSize: '999%', marginLeft: '1.5em' }, content: 'x' });
  assert.equal(k.attrs.style, 'font-size:999%;margin-left:1.5em');
});

test('attribution lines are skipped', () => {
  const out = render([
    { tag: 'div', content: 'a meaning' },
    { tag: 'div', data: { content: 'attribution' }, content: 'Credits | Sources' }
  ]);
  assert.equal(out.map(textOf).join(''), 'a meaning');
});

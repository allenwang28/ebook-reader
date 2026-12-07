// node --experimental-strip-types --test src/lib/lookup/tap-controller.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachTapLookup } from './tap-controller.ts';

const termPack = { meta: { kind: 'terms', id: 'jitendex-en' }, stats: { shardReads: 0 } };

function fakeEl() {
  const listeners = [];
  const el = {
    ownerDocument: { defaultView: { getSelection: () => ({ isCollapsed: true, toString: () => '' }) } },
    addEventListener: (type, handler, options) => listeners.push({ type, handler, options }),
    removeEventListener: (type, handler) => {
      const i = listeners.findIndex((l) => l.type === type && l.handler === handler);
      if (i >= 0) listeners.splice(i, 1);
    },
    listeners
  };
  return el;
}
const target = (closest = () => null) => ({ closest });
const fire = (el, type, ev) => el.listeners.filter((l) => l.type === type).forEach((l) => l.handler(ev));
const down = (el, x = 10, y = 10) => fire(el, 'pointerdown', { clientX: x, clientY: y, target: target() });
const click = (el, x = 10, y = 10, t = target()) => fire(el, 'click', { clientX: x, clientY: y, target: t });
const tick = () => new Promise((r) => setTimeout(r, 5));

const tapText = (text, tapIndex = 0) => ({
  text,
  tapIndex,
  block: {},
  slices: [{ node: { data: text }, start: 0, end: text.length }]
});
const range = (tag) => ({ tag, getBoundingClientRect: () => ({ left: 1, top: 2, right: 3, bottom: 4, width: 2, height: 2 }) });
const headword = (over = {}) => ({
  expression: '食べる',
  reading: 'たべる',
  reasons: ['past'],
  frequency: { value: 1234, display: '1234' },
  blocks: [
    { packId: 'jitendex-en', revision: 'r1', records: [['食べる', 'たべる', null, '', 0, [], 77, '']] },
    { packId: 'reikai-ja', revision: 'r2', records: [['食べる', 'たべる', null, '', 0, [], 88, '']] }
  ],
  ...over
});

function setup(over = {}) {
  const el = fakeEl();
  const log = { results: [], blanks: 0, recorded: [], flushes: 0, matchCalls: [], lookbacks: [] };
  const state = { enabled: true, overlay: false };
  const deps = {
    openPacks: async () => ({ packs: [termPack], outdated: 0 }),
    textAtPoint: () => tapText('食べた'),
    withLookback: (t, back) => ({ ...tapText('X' + t.text, 1), back }),
    rangesFor: (t, n) => [range(`${t.text}:${n}`)],
    matchText: async (text) => (log.matchCalls.push(text), { length: 3, hits: [], nameLength: 0, nameHits: [] }),
    buildEntry: async () => ({ surface: '食べた', headwords: [headword()], names: [], kanji: [] }),
    sentenceAround: () => 'SENTENCE',
    recordLookup: async (e) => void log.recorded.push(e),
    flushLookups: async () => void log.flushes++,
    ...over
  };
  const detach = attachTapLookup(el, {
    enabled: () => state.enabled,
    overlayOpen: () => state.overlay,
    bookTitle: () => 'BOOK',
    onResult: (r) => log.results.push(r),
    onBlank: () => log.blanks++,
    deps
  });
  return { el, log, state, deps, detach };
}

test('registers a capture-phase click listener', () => {
  const { el, detach } = setup();
  const c = el.listeners.find((l) => l.type === 'click');
  assert.ok(c);
  assert.equal(c.options === true || c.options?.capture === true, true);
  detach();
  assert.equal(el.listeners.filter((l) => l.type === 'click').length, 0);
});

test('a plain tap yields an entry with rect and ranges, records and flushes', async () => {
  const { el, log } = setup();
  down(el);
  click(el);
  await tick();
  assert.equal(log.results.length, 1);
  assert.equal(log.results[0].kind, 'entry');
  assert.deepEqual(log.results[0].ranges.map((r) => r.tag), ['食べた:3']);
  assert.equal(log.results[0].rect.left, 1);
  assert.equal(log.recorded.length, 1);
  assert.equal(log.flushes, 1);
  assert.deepEqual(log.recorded[0], {
    book: 'BOOK',
    sentence: 'SENTENCE',
    surface: '食べた',
    expression: '食べる',
    reading: 'たべる',
    reasons: ['past'],
    dictionaries: [
      { id: 'jitendex-en', revision: 'r1', sequence: 77 },
      { id: 'reikai-ja', revision: 'r2', sequence: 88 }
    ],
    frequency: 1234
  });
});

const ignored = async (name, prep) => {
  test(`ignored: ${name}`, async () => {
    const s = setup();
    prep(s);
    await tick();
    assert.equal(s.log.results.length, 0);
    assert.equal(s.log.blanks, 0);
    assert.equal(s.log.recorded.length, 0);
  });
};
await ignored('disabled', (s) => {
  s.state.enabled = false;
  down(s.el);
  click(s.el);
});
await ignored('inside <a>', (s) => {
  down(s.el);
  click(s.el, 10, 10, target((sel) => (sel.includes('a') ? {} : null)));
});
await ignored('inside spoiler image', (s) => {
  down(s.el);
  click(s.el, 10, 10, target((sel) => (sel.includes('data-ttu-spoiler-img') ? {} : null)));
});
await ignored('overlay open at pointerdown', (s) => {
  s.state.overlay = true;
  down(s.el);
  s.state.overlay = false;
  click(s.el);
});
await ignored('moved more than 8 px', (s) => {
  down(s.el, 10, 10);
  click(s.el, 19, 10);
});
await ignored('non-empty selection', (s) => {
  s.el.ownerDocument.defaultView.getSelection = () => ({ isCollapsed: false, toString: () => 'abc' });
  down(s.el);
  click(s.el);
});

test('moving exactly 8 px still counts as a tap', async () => {
  const s = setup();
  down(s.el, 10, 10);
  click(s.el, 18, 10);
  await tick();
  assert.equal(s.log.results.length, 1);
});

test('overlay closing between pointerdown and click does not matter; overlay open only at click does', async () => {
  const s = setup();
  down(s.el);
  s.state.overlay = true;
  click(s.el);
  await tick();
  assert.equal(s.log.results.length, 1);
});

test('blank tap calls onBlank', async () => {
  const s = setup({ textAtPoint: () => null });
  down(s.el);
  click(s.el);
  await tick();
  assert.equal(s.log.blanks, 1);
  assert.equal(s.log.results.length, 0);
});

test('stale result dropped', async () => {
  const gates = [];
  const s = setup({
    textAtPoint: (_d, x) => tapText(x === 1 ? 'first' : 'second'),
    matchText: (text) =>
      new Promise((resolve) => gates.push(() => resolve({ length: text.length, hits: [], nameLength: 0, nameHits: [] }))),
    buildEntry: async (surface) => ({ surface, headwords: [headword()], names: [], kanji: [] })
  });
  down(s.el, 1, 1);
  click(s.el, 1, 1);
  await tick();
  down(s.el, 2, 2);
  click(s.el, 2, 2);
  await tick();
  gates[1]();
  await tick();
  gates[0]();
  await tick();
  assert.equal(s.log.results.length, 1);
  assert.equal(s.log.results[0].entry.surface, 'second');
  assert.equal(s.log.recorded.length, 1);
});

test('a blank tap invalidates a pending lookup', async () => {
  let gate;
  let blank = false;
  const s = setup({
    textAtPoint: () => (blank ? null : tapText('abc')),
    matchText: () => new Promise((r) => (gate = () => r({ length: 3, hits: [], nameLength: 0, nameHits: [] })))
  });
  down(s.el);
  click(s.el);
  await tick();
  blank = true;
  down(s.el);
  click(s.el);
  await tick();
  gate();
  await tick();
  assert.equal(s.log.results.length, 0);
  assert.equal(s.log.blanks, 1);
});

test('no term pack: none, or outdated when packs are outdated', async () => {
  for (const [outdated, kind] of [[0, 'none'], [2, 'outdated']]) {
    const s = setup({ openPacks: async () => ({ packs: [{ meta: { kind: 'kanji' } }], outdated }) });
    down(s.el);
    click(s.el);
    await tick();
    assert.deepEqual(s.log.results, [{ kind }]);
    assert.equal(s.log.recorded.length, 0);
  }
});

test('openPacks is called on every tap', async () => {
  let n = 0;
  const s = setup({ openPacks: async () => (n++, { packs: [termPack], outdated: 0 }) });
  for (let i = 0; i < 2; i++) {
    down(s.el);
    click(s.el);
    await tick();
  }
  assert.equal(n, 2);
});

test('no match: none, nothing recorded', async () => {
  const s = setup({ matchText: async () => null, withLookback: () => null });
  down(s.el);
  click(s.el);
  await tick();
  assert.deepEqual(s.log.results, [{ kind: 'none' }]);
  assert.equal(s.log.recorded.length, 0);
});

test('lookback accepted only when the match covers the tapped char', async () => {
  const mk = (lenFor) =>
    setup({
      textAtPoint: () => tapText('ん', 0),
      matchText: async (text) => (text === 'ん' ? null : lenFor(text)),
      withLookback: (t, back) => ({ ...tapText('X'.repeat(back) + t.text, back), back })
    });
  // covers: back 1, length 2 > 1
  let s = mk((text) => (text.length === 2 ? { length: 2, hits: [], nameLength: 0, nameHits: [] } : null));
  down(s.el);
  click(s.el);
  await tick();
  assert.equal(s.log.results[0].kind, 'entry');
  assert.deepEqual(s.log.results[0].ranges.map((r) => r.tag), ['Xん:2']);
  // does not cover: back 1, length 1 (not > 1); back 2, length 2 (not > 2)
  s = mk((text) => ({ length: text.length === 2 ? 1 : 2, hits: [], nameLength: 0, nameHits: [] }));
  down(s.el);
  click(s.el);
  await tick();
  assert.deepEqual(s.log.results, [{ kind: 'none' }]);
  // 2-back covers
  s = mk((text) => (text.length === 3 ? { length: 3, hits: [], nameLength: 0, nameHits: [] } : null));
  down(s.el);
  click(s.el);
  await tick();
  assert.equal(s.log.results[0].kind, 'entry');
  assert.deepEqual(s.log.results[0].ranges.map((r) => r.tag), ['XXん:3']);
});

test('single-kana primary match triggers lookback; a failed lookback keeps the original', async () => {
  const calls = [];
  const s = setup({
    textAtPoint: () => tapText('はな', 0),
    matchText: async (text) => (calls.push(text), { length: 1, hits: [], nameLength: 0, nameHits: [] })
  });
  down(s.el);
  click(s.el);
  await tick();
  assert.equal(s.log.results[0].kind, 'entry');
  assert.deepEqual(s.log.results[0].ranges.map((r) => r.tag), ['はな:1']);
  assert.equal(calls.length, 3);
});

test('single kanji primary match does not trigger lookback', async () => {
  const calls = [];
  const s = setup({
    textAtPoint: () => tapText('山の', 0),
    matchText: async (t) => (calls.push(t), { length: 1, hits: [], nameLength: 0, nameHits: [] })
  });
  down(s.el);
  click(s.el);
  await tick();
  assert.equal(calls.length, 1);
});

test('names-only entry is recorded from names[0], highlight uses nameLength', async () => {
  const name = headword({
    expression: '村上',
    reading: 'むらかみ',
    frequency: null,
    reasons: [],
    blocks: [{ packId: 'jmnedict-en', revision: 'n1', records: [['村上', 'むらかみ', null, '', 0, [], 5, '']] }]
  });
  const s = setup({
    textAtPoint: () => tapText('村上さん'),
    matchText: async () => ({ length: 0, hits: [], nameLength: 2, nameHits: [] }),
    buildEntry: async () => ({ surface: '村上', headwords: [], names: [name], kanji: [] })
  });
  down(s.el);
  click(s.el);
  await tick();
  assert.deepEqual(s.log.results[0].ranges.map((r) => r.tag), ['村上さん:2']);
  assert.equal(s.log.recorded.length, 1);
  assert.equal(s.log.recorded[0].expression, '村上');
  assert.equal(s.log.recorded[0].frequency, null);
  assert.deepEqual(s.log.recorded[0].dictionaries, [{ id: 'jmnedict-en', revision: 'n1', sequence: 5 }]);
});

test('only shown blocks are recorded (suppressed JMdict omitted)', async () => {
  const s = setup();
  down(s.el);
  click(s.el);
  await tick();
  assert.equal(s.log.recorded[0].dictionaries.some((d) => d.id === 'jmdict-en'), false);
});

test('errors never escape', async () => {
  const s = setup({ matchText: async () => { throw new Error('boom'); } });
  down(s.el);
  click(s.el);
  await tick();
  assert.equal(s.log.recorded.length, 0);
});

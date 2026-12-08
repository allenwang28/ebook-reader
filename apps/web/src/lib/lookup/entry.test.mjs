// node --experimental-strip-types --test src/lib/lookup/entry.test.mjs
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ShardCache, createPackReader } from './pack.ts';
import { buildEntry, canonicalReading, primaryHeadword } from './entry.ts';
import { makeLookupZip, sha256Of } from './test-packs.mjs';

async function open(opts) {
  const blob = await makeLookupZip(opts);
  return createPackReader(blob, await sha256Of(blob), async () => undefined, new ShardCache());
}

// [expression, reading, definitionTags, rules, score, definitions, sequence, termTags]
const rec = (expression, reading, definitions, { rules = '', score = 0, seq = 1 } = {}) => [
  expression,
  reading,
  null,
  rules,
  score,
  definitions,
  seq,
  ''
];
const hit = (packId, record, matched = record[0], { exact = true, reasons = [] } = {}) => ({
  packId,
  record,
  matched,
  reasons,
  exact
});
const freq = (term, data) => [term, 'freq', data];
const pitch = (term, reading, positions) => [term, 'pitch', { reading, pitches: positions.map((position) => ({ position })) }];

test('canonicalReading', () => {
  assert.equal(canonicalReading(rec('食べる', 'たべる', ['a'])), 'たべる');
  assert.equal(canonicalReading(rec('ねこ', '', ['a'])), 'ねこ');
  assert.equal(canonicalReading(rec('ネコー', '', ['a'])), 'ネコー');
  assert.equal(canonicalReading(rec('猫', '', ['a'])), '');
});

test('groups by (expression, canonical reading); reading-less kana groups with (x, x)', async () => {
  const a = rec('ねこ', '', ['cat A']);
  const b = rec('ねこ', 'ねこ', ['cat B']);
  const c = rec('猫', 'ねこ', ['cat C']);
  const entry = await buildEntry('ねこ', [hit('p1', a), hit('p2', b), hit('p1', c)], [], []);
  assert.equal(entry.headwords.length, 2);
  const kana = entry.headwords.find((h) => h.expression === 'ねこ');
  assert.equal(kana.reading, 'ねこ');
  assert.deepEqual(kana.blocks.map((x) => x.packId), ['p1', 'p2']);
  assert.ok(entry.headwords.find((h) => h.expression === '猫'));
});

test('identical bodies within a pack are shown once; distinct bodies stay', async () => {
  const entry = await buildEntry(
    '犬',
    [hit('p', rec('犬', 'いぬ', ['dog'])), hit('p', rec('犬', 'いぬ', ['dog'])), hit('p', rec('犬', 'いぬ', ['hound']))],
    [],
    []
  );
  assert.equal(entry.headwords.length, 1);
  assert.equal(entry.headwords[0].blocks[0].records.length, 2);
});

test('identical group goes under the expression equal to the matched text', async () => {
  const body = ['same body'];
  const hits = [rec('甲', 'こう', body), rec('乙', 'こう', body)].map((r) => hit('p', r, '乙'));
  const entry = await buildEntry('乙', hits, [], []);
  assert.deepEqual(entry.headwords.map((h) => h.expression), ['乙']);
});

test('identical group goes under the expression other packs use', async () => {
  const body = ['same body'];
  const hits = [
    hit('reikai-ja', rec('甲', 'こう', body), 'こう'),
    hit('reikai-ja', rec('乙', 'こう', body), 'こう'),
    hit('jitendex-en', rec('乙', 'こう', ['other']), 'こう')
  ];
  const entry = await buildEntry('こう', hits, [], []);
  assert.deepEqual(entry.headwords.map((h) => h.expression), ['乙']);
  assert.equal(entry.headwords[0].blocks.length, 2);
});

test('identical group without other anchors takes the first expression', async () => {
  const body = ['same body'];
  const hits = [rec('甲', 'こう', body), rec('乙', 'こう', body)].map((r) => hit('p', r, 'こう'));
  const entry = await buildEntry('こう', hits, [], []);
  assert.deepEqual(entry.headwords.map((h) => h.expression), ['甲']);
});

test('いい rule: identical 良い/好い/善い join (いい, いい); the noun stays separate', async () => {
  const body = ['good A'];
  const hits = [
    hit('reikai-ja', rec('良い', 'いい', body, { rules: 'adj-i' }), 'いい'),
    hit('reikai-ja', rec('好い', 'いい', body, { rules: 'adj-i' }), 'いい'),
    hit('reikai-ja', rec('善い', 'いい', body, { rules: 'adj-i' }), 'いい'),
    hit('reikai-ja', rec('飯', 'いい', ['cooked rice'], { rules: '' }), 'いい'),
    hit('jitendex-en', rec('いい', '', ['good B'], { rules: 'adj-i' }), 'いい')
  ];
  const entry = await buildEntry('いい', hits, [], []);
  const keys = entry.headwords.map((h) => `${h.expression}/${h.reading}`).sort();
  assert.deepEqual(keys, ['いい/いい', '飯/いい']);
  const ii = entry.headwords.find((h) => h.expression === 'いい');
  assert.deepEqual(ii.blocks.map((b) => [b.packId, b.records.length]), [['reikai-ja', 1], ['jitendex-en', 1]]);
});

test('いい rule does not apply when another pack has one of the expressions at that reading', async () => {
  const body = ['good A'];
  const hits = [
    hit('reikai-ja', rec('良い', 'いい', body, { rules: 'adj-i' }), 'いい'),
    hit('reikai-ja', rec('好い', 'いい', body, { rules: 'adj-i' }), 'いい'),
    hit('jitendex-en', rec('いい', '', ['good B'], { rules: 'adj-i' }), 'いい'),
    hit('jitendex-en', rec('良い', 'いい', ['good C'], { rules: 'adj-i' }), 'いい')
  ];
  const entry = await buildEntry('いい', hits, [], []);
  assert.deepEqual(entry.headwords.map((h) => h.expression).sort(), ['いい', '良い']);
});

test('いい rule needs a shared rules type', async () => {
  const body = ['good A'];
  const hits = [
    hit('reikai-ja', rec('良い', 'いい', body, { rules: 'adj-i' }), 'いい'),
    hit('reikai-ja', rec('好い', 'いい', body, { rules: 'adj-i' }), 'いい'),
    hit('jitendex-en', rec('いい', '', ['interj'], { rules: '' }), 'いい')
  ];
  const entry = await buildEntry('いい', hits, [], []);
  assert.deepEqual(entry.headwords.map((h) => h.expression).sort(), ['いい', '良い']);
});

test('JPDB: reading-matched and reading-less shapes, non-㋕ preferred, display from displayValue', async () => {
  const jpdb = await open({
    id: 'jpdb-freq',
    kind: 'meta',
    entries: {
      食べる: {
        e: [
          freq('食べる', { reading: 'たべる', frequency: { value: 900, displayValue: '900㋕' } }),
          freq('食べる', { reading: 'たべる', frequency: { value: 1200, displayValue: '1200' } }),
          freq('食べる', { reading: 'ちがう', frequency: { value: 1, displayValue: '1' } })
        ]
      },
      する: { e: [freq('する', { value: 33, displayValue: '33㋕' })] },
      のみ: { e: [freq('のみ', { value: 50, displayValue: '50㋕' }), freq('のみ', { reading: 'のみ', frequency: { value: 70, displayValue: '70' } })] }
    }
  });
  const e1 = await buildEntry('食べる', [hit('p', rec('食べる', 'たべる', ['x']))], [], [jpdb]);
  assert.deepEqual(e1.headwords[0].frequency, { value: 1200, display: '1200' });
  const e2 = await buildEntry('する', [hit('p', rec('する', '', ['x']))], [], [jpdb]);
  assert.deepEqual(e2.headwords[0].frequency, { value: 33, display: '33㋕' });
  const e3 = await buildEntry('のみ', [hit('p', rec('のみ', '', ['x']))], [], [jpdb]);
  assert.deepEqual(e3.headwords[0].frequency, { value: 70, display: '70' });
  const e4 = await buildEntry('猫', [hit('p', rec('猫', 'ねこ', ['x']))], [], [jpdb]);
  assert.equal(e4.headwords[0].frequency, null);
});

test('NHK: distinct positions of matching reading, katakana readings match', async () => {
  const nhk = await open({
    id: 'nhk-pitch',
    kind: 'meta',
    entries: {
      橋: { e: [pitch('橋', 'はし', [2]), pitch('橋', 'はし', [2, 0]), pitch('橋', 'ハシ', [0]), pitch('橋', 'ばし', [5])] }
    }
  });
  const entry = await buildEntry('橋', [hit('p', rec('橋', 'はし', ['bridge']))], [], [nhk]);
  assert.deepEqual(entry.headwords[0].pitches, [2, 0]);
});

test('blocks: order, JMdict suppression/showing, revision and tags', async () => {
  const mk = (id, revision, tags) => open({ id, title: `T-${id}`, revision, tags, entries: {} });
  const packs = [
    await mk('zz-other', 'r5', {}),
    await mk('jmdict-en', 'r3', { n: ['partOfSpeech', 'noun'] }),
    await mk('jitendex-en', 'r1', { v1: ['partOfSpeech', 'ichidan'] }),
    await mk('reikai-ja', 'r2', {}),
    await mk('aa-other', 'r4', {})
  ];
  const hits = ['zz-other', 'jmdict-en', 'jitendex-en', 'reikai-ja', 'aa-other'].map((id) => hit(id, rec('猫', 'ねこ', [id])));
  const entry = await buildEntry('猫', hits, [], packs);
  const blocks = entry.headwords[0].blocks;
  assert.deepEqual(blocks.map((b) => b.packId), ['reikai-ja', 'jitendex-en', 'aa-other', 'zz-other']);
  assert.equal(blocks[1].revision, 'r1');
  assert.equal(blocks[1].title, 'T-jitendex-en');
  assert.deepEqual(blocks[1].tags, { v1: ['partOfSpeech', 'ichidan'] });

  const shown = await buildEntry('猫', hits.filter((h) => h.packId !== 'jitendex-en'), [], packs);
  assert.deepEqual(shown.headwords[0].blocks.map((b) => b.packId), ['reikai-ja', 'jmdict-en', 'aa-other', 'zz-other']);
});

test('records within a block are in score order', async () => {
  const hits = [rec('猫', 'ねこ', ['low'], { score: 1 }), rec('猫', 'ねこ', ['high'], { score: 9 })].map((r) => hit('p', r));
  const entry = await buildEntry('猫', hits, [], []);
  assert.deepEqual(entry.headwords[0].blocks[0].records.map((r) => r[5][0]), ['high', 'low']);
});

test('ordering: exact, then frequency, then pack rank (scores only within a pack)', async () => {
  const jpdb = await open({
    id: 'jpdb-freq',
    kind: 'meta',
    entries: {
      甲: { e: [freq('甲', { reading: 'こう', frequency: { value: 100, displayValue: '100' } })] },
      乙: { e: [freq('乙', { reading: 'おつ', frequency: { value: 100, displayValue: '100' } })] },
      丙: { e: [freq('丙', { reading: 'へい', frequency: { value: 5, displayValue: '5' } })] }
    }
  });
  const hits = [
    hit('jmdict-en', rec('乙', 'おつ', ['b'], { score: 1999800 })),
    hit('jitendex-en', rec('甲', 'こう', ['a'], { score: 200 })),
    hit('jitendex-en', rec('丙', 'へい', ['c']), '丙', { exact: false, reasons: ['past'] }),
    hit('jitendex-en', rec('丁', 'てい', ['d'])),
    hit('jitendex-en', rec('戊', 'ぼ', ['e'], { score: 50 })),
    hit('jitendex-en', rec('己', 'き', ['f'], { score: 300 }))
  ];
  const entry = await buildEntry('x', hits, [], [jpdb]);
  // exact first: frequency known (甲=乙=100) before unknown; tie 甲 before 乙 by pack rank; unknowns by score within pack; then deinflected.
  assert.deepEqual(entry.headwords.map((h) => h.expression), ['甲', '乙', '己', '戊', '丁', '丙']);
  assert.equal(entry.headwords[5].exact, false);
  assert.deepEqual(entry.headwords[5].reasons, ['past']);
});

test('names last; collapsed only when another headword exists', async () => {
  const name = rec('村上', 'むらかみ', ['surname'], { seq: 5 });
  const mixed = await buildEntry('村上', [hit('p', rec('村', 'むら', ['village']))], [hit('jmnedict-en', name)], []);
  assert.deepEqual(mixed.headwords.map((h) => h.expression), ['村']);
  assert.equal(mixed.names.length, 1);
  assert.equal(mixed.names[0].isName, true);
  assert.equal(mixed.names[0].collapsed, true);
  assert.equal(mixed.headwords[0].isName, false);
  assert.equal(mixed.headwords[0].collapsed, false);
  assert.equal(primaryHeadword(mixed).expression, '村');

  const only = await buildEntry('村上', [], [hit('jmnedict-en', name)], []);
  assert.equal(only.headwords.length, 0);
  assert.equal(only.names[0].collapsed, false);
  assert.equal(primaryHeadword(only).expression, '村上');
  assert.equal(primaryHeadword({ surface: '', headwords: [], names: [], kanji: [] }), undefined);
});

test('nameSurface is the matched name text, empty without names', async () => {
  const name = rec('村上', 'むらかみ', ['surname']);
  const e = await buildEntry('村', [hit('p', rec('村', 'むら', ['village']))], [hit('jmnedict-en', name, '村上')], []);
  assert.equal(e.nameSurface, '村上');
  const none = await buildEntry('村', [hit('p', rec('村', 'むら', ['village']))], [], []);
  assert.equal(none.nameSurface, '');
});

test('records without a reading never merge across expressions', async () => {
  const a = rec('猫', '', ['same']);
  const b = rec('犬', '', ['same']);
  const entry = await buildEntry('猫', [hit('p', a), hit('p', b, '猫')], [], []);
  assert.deepEqual(entry.headwords.map((h) => h.expression).sort(), ['犬', '猫']);
});

test('kanji from kanjidic-en for distinct CJK characters of the primary headword', async () => {
  const k = (c) => [c, 'オン', 'くん', '', ['meaning ' + c], { strokes: '5' }];
  const kd = await open({ id: 'kanjidic-en', kind: 'kanji', entries: { 猫: { e: [k('猫')] }, 犬: { e: [k('犬')] } } });
  const entry = await buildEntry('猫猫犬る', [hit('p', rec('猫猫犬る', 'ねこねこいぬる', ['x']))], [], [kd]);
  assert.deepEqual(entry.kanji.map((r) => r[0]), ['猫', '犬']);
  const none = await buildEntry('ねこ', [hit('p', rec('ねこ', '', ['x']))], [], [kd]);
  assert.deepEqual(none.kanji, []);
});

// --- lookupExact ---------------------------------------------------------------------------
import { lookupExact } from './entry.ts';
import { pureCrossref } from './test-crossref.mjs';

async function exactPacks() {
  return [
    await open({
      id: 'reikai-ja',
      entries: {
        // only reachable through its reading: the kana headword
        'ぴよる': { e: [rec('ぴよる', '', ['kana mono'])] },
        '鳩': { e: [rec('鳩', 'はと', ['bird mono']), rec('鳩', 'きゅう', ['other reading mono'])] },
        '逝鳩': { e: [rec('逝鳩', 'ゆきばと', pureCrossref('逝鳩', 'はと'), { seq: 7 })] },
        'はと': { r: ['鳩'] }
      }
    }),
    await open({
      id: 'jitendex-en',
      entries: {
        '鴨鳩': { e: [rec('鴨鳩', 'ぴよる', ['kanji en'])] },
        'ぴよる': { r: ['鴨鳩', '雛'] },
        '雛': { e: [rec('雛', 'ぴよる', ['homophone en'])] },
        '鳩': { e: [rec('鳩', 'はと', ['pigeon']), rec('鳩', 'はと', ['pigeon'])] },
        'ねこ': { e: [rec('ねこ', '', ['cat kana'])] }
      }
    }),
    await open({ id: 'jmdict-en', entries: { '鳩': { e: [rec('鳩', 'はと', ['pigeon jmdict'])] } } }),
    await open({ id: 'jmnedict-en', entries: { '鳩': { e: [rec('鳩', 'はと', ['a name'])] } } }),
    await open({ id: 'nhk-pitch', kind: 'meta', entries: { '鳩': { e: [pitch('鳩', 'ハト', [1])] } } })
  ];
}
const defsOf = (h) => Object.fromEntries(h.blocks.map((b) => [b.packId, b.records.map((r) => r[5][0])]));

test('lookupExact keeps only the exact (expression, reading)', async () => {
  const h = await lookupExact('鳩', 'はと', await exactPacks());
  assert.equal(h.expression, '鳩');
  assert.equal(h.reading, 'はと');
  assert.deepEqual(defsOf(h), { 'reikai-ja': ['bird mono'], 'jitendex-en': ['pigeon'] });
  assert.deepEqual(h.pitches, [1]);
  assert.equal(h.isName, false);
});

test('lookupExact finds a record only reachable through the reading, never homophones', async () => {
  const h = await lookupExact('鴨鳩', 'ぴよる', await exactPacks());
  assert.equal(h.expression, '鴨鳩');
  assert.deepEqual(defsOf(h), { 'reikai-ja': ['kana mono'], 'jitendex-en': ['kanji en'] });
});

test('lookupExact with an empty reading on a kana-only word', async () => {
  const h = await lookupExact('ねこ', '', await exactPacks());
  assert.equal(h.expression, 'ねこ');
  assert.deepEqual(defsOf(h), { 'jitendex-en': ['cat kana'] });
  assert.equal(await lookupExact('無い', '', await exactPacks()), null);
});

test('lookupExact follows a cross-ref one hop', async () => {
  const h = await lookupExact('逝鳩', 'ゆきばと', await exactPacks());
  const [block] = h.blocks;
  assert.equal(block.packId, 'reikai-ja');
  assert.equal(block.crossRefs.length, 1);
  const [ref] = block.crossRefs;
  assert.equal(ref.recordIndex, 0);
  assert.equal(ref.target, 'はと');
  assert.deepEqual(ref.records.map((r) => r[5][0]), ['bird mono']);
});

test('buildEntry resolves cross-refs too', async () => {
  const packs = await exactPacks();
  const r = rec('逝鳩', 'ゆきばと', pureCrossref('逝鳩', 'はと'));
  const entry = await buildEntry('逝鳩', [hit('reikai-ja', r)], [], packs);
  assert.equal(entry.headwords[0].blocks[0].crossRefs[0].target, 'はと');
});

async function kanaSavedPacks() {
  return [
    await open({
      id: 'reikai-ja',
      entries: {
        // the word is keyed under kanji here; a homophone shares the reading but not the rules
        '歩宵': { e: [rec('歩宵', 'ぽよい', ['kanji adj mono'], { rules: 'adj-i' })] },
        // another spelling of the same word: same text, shown once
        '保宵': { e: [rec('保宵', 'ぽよい', ['kanji adj mono'], { rules: 'adj-i' })] },
        '帆代': { e: [rec('帆代', 'ぽよい', ['homophone noun mono'], { rules: 'n' })] },
        'ぽよい': { r: ['歩宵', '保宵', '帆代'] }
      }
    }),
    await open({
      id: 'jitendex-en',
      entries: { 'ぽよい': { e: [rec('ぽよい', '', ['kana adj en'], { rules: 'adj-i' })] } }
    })
  ];
}

test('lookupExact keeps the kanji-keyed 例解 record of a kana-saved word, not homophones', async () => {
  const h = await lookupExact('ぽよい', 'ぽよい', await kanaSavedPacks());
  assert.equal(h.expression, 'ぽよい');
  assert.deepEqual(defsOf(h), { 'reikai-ja': ['kanji adj mono'], 'jitendex-en': ['kana adj en'] });
});

test('lookupExact on a katakana-saved word matches hiragana readings', async () => {
  const h = await lookupExact('ポヨイ', 'ポヨイ', await kanaSavedPacks());
  assert.deepEqual(defsOf(h), { 'reikai-ja': ['kanji adj mono'], 'jitendex-en': ['kana adj en'] });
});

test('a kanji-keyed record needs a rule-sharing match in another pack', async () => {
  const [reikai] = await kanaSavedPacks();
  assert.equal(await lookupExact('ぽよい', 'ぽよい', [reikai]), null);
});

// node --experimental-strip-types --test src/lib/lookup/match.test.mjs
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { DB_NAME } from '../dictionaries/storage.ts';
import { __resetPacksForTests, openPacks } from './pack.ts';
import { matchText } from './match.ts';
import { savePackFromZip } from './test-packs.mjs';

beforeEach(async () => {
  __resetPacksForTests();
  await new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = resolve;
    r.onerror = reject;
  });
});

const rec = (expr, reading, rules = '', seq = 1, defs = ['d']) => [expr, reading, null, rules, 0, defs, seq, ''];

const MAIN = {
  食べる: { e: [rec('食べる', 'たべる', 'v1', 1)] },
  食べ: { e: [rec('食べ', 'たべ', '', 2)] },
  冷める: { e: [rec('冷める', 'さめる', 'v1', 3)] },
  さめる: { r: ['冷める'] },
  行く: { e: [rec('行く', 'いく', 'v5', 4)] },
  良い: { e: [rec('良い', 'よい', 'adj-i', 5), rec('良い', 'えい', '', 6)] },
  よい: { r: ['良い'] },
  悪どい: { e: [rec('悪どい', 'あくどい', 'adj-i', 7)] },
  惡どい: { x: ['悪どい'] },
  幽霊: { e: [rec('幽霊', 'ゆうれい', '', 8)] },
  宵: { e: [rec('宵', 'よい', '', 9)] },
  飯: { e: [rec('飯', 'めし', '', 10)] },
  ダングリング: { r: ['存在しない'] },
  面倒臭い: { e: [rec('面倒臭い', 'めんどくさい', 'adj-i', 11)] },
  めんどくさい: { r: ['面倒臭い'] },
  村: { e: [rec('村', 'むら', '', 12)] },
  山: { e: [rec('山', 'やま', '', 13)] },
  の: { e: [rec('の', 'の', '', 14)] }
};
const NAMES = {
  山の上: { e: [rec('山の上', 'やまのうえ', 'place', 20)] },
  村上: { e: [rec('村上', 'むらかみ', 'surname', 21)] },
  鈴木: { e: [rec('鈴木', 'すずき', 'surname', 22)] }
};

async function setup(main = MAIN, names = NAMES) {
  await savePackFromZip({ id: 'jitendex-en', entries: main });
  if (names) await savePackFromZip({ id: 'jmnedict-en', entries: names });
  return (await openPacks()).packs;
}

test('longest match wins', async () => {
  const packs = await setup();
  const m = await matchText('食べるのが', packs);
  assert.equal(m.length, 3);
  assert.equal(m.hits[0].record[0], '食べる');
});

test('deinflected candidate matches only records with the rule type', async () => {
  const packs = await setup();
  const m = await matchText('食べた', packs);
  assert.equal(m.length, 3);
  assert.deepEqual(m.hits.map((h) => h.record[0]), ['食べる']);
  assert.deepEqual(m.hits[0].reasons, ['past']);
  assert.equal(m.hits[0].matched, '食べる');
  assert.equal(m.hits[0].exact, false);
  // 行った deinflects to 行く (v5); a record lacking v5 would not match
  const g = await matchText('行った', packs);
  assert.equal(g.hits[0].record[0], '行く');
});

test('original text matches records of any rule set', async () => {
  const packs = await setup();
  const m = await matchText('食べ', packs);
  assert.equal(m.hits[0].record[0], '食べ');
  assert.equal(m.hits[0].exact, true);
});

test('r alias keeps only records with that reading', async () => {
  const packs = await setup();
  const a = await matchText('さめる', packs);
  assert.deepEqual(a.hits.map((h) => h.record[0]), ['冷める']);
  const b = await matchText('よい', packs);
  assert.deepEqual(b.hits.map((h) => [h.record[0], h.record[1]]), [['良い', 'よい']]);
});

test('x alias adds all records of the target', async () => {
  const packs = await setup();
  const m = await matchText('惡どい', packs);
  assert.deepEqual(m.hits.map((h) => h.record[0]), ['悪どい']);
});

test('dangling alias ignored', async () => {
  const packs = await setup();
  assert.equal(await matchText('ダングリング', packs), null);
  assert.equal(await matchText('ダングリングです', packs), null);
});

test('よかった matches 良い but not 宵 or 飯', async () => {
  const packs = await setup({ ...MAIN, よい: { r: ['良い', '宵'] } });
  const m = await matchText('よかった', packs);
  const exprs = m.hits.map((h) => h.record[0]);
  assert.ok(exprs.includes('良い'));
  assert.ok(!exprs.includes('宵'));
  assert.ok(!exprs.includes('飯'));
});

test('names do not hijack the primary match yet stay reachable', async () => {
  const packs = await setup();
  const a = await matchText('山の上に', packs);
  assert.equal(a.length, 1);
  assert.equal(a.hits[0].record[0], '山');
  assert.equal(a.nameLength, 3);
  assert.equal(a.nameHits[0].record[0], '山の上');
  const b = await matchText('村上さん', packs);
  assert.equal(b.length, 1);
  assert.equal(b.hits[0].record[0], '村');
  assert.equal(b.nameLength, 2);
  assert.equal(b.nameHits[0].record[0], '村上');
});

test('names-only text has length 0', async () => {
  const packs = await setup();
  const m = await matchText('鈴木さん', packs);
  assert.equal(m.length, 0);
  assert.deepEqual(m.hits, []);
  assert.equal(m.nameLength, 2);
  assert.equal(m.nameHits[0].record[0], '鈴木');
});

test('no names pack: nameLength 0; nothing matched: null', async () => {
  const packs = await setup(MAIN, null);
  const m = await matchText('山の', packs);
  assert.equal(m.nameLength, 0);
  assert.deepEqual(m.nameHits, []);
  assert.equal(await matchText('ぬぬぬ', packs), null);
  assert.equal(await matchText('', packs), null);
});

test('katakana fallback with r alias', async () => {
  const packs = await setup();
  const m = await matchText('メンドクサイ', packs);
  assert.equal(m.length, 6);
  assert.deepEqual(m.hits.map((h) => h.record[0]), ['面倒臭い']);
  assert.equal(m.hits[0].matched, 'めんどくさい');
});

test('length counts code points', async () => {
  const packs = await setup({ '𠮷野': { e: [rec('𠮷野', 'よしの')] } }, null);
  const m = await matchText('𠮷野家', packs);
  assert.equal(m.length, 2);
});

test('only terms packs are matched', async () => {
  await savePackFromZip({ id: 'jpdb-freq', kind: 'meta', entries: { 食べる: { e: [['食べる', 'freq', 5]] } } });
  const packs = (await openPacks()).packs;
  assert.equal(await matchText('食べる', packs), null);
});

test('few shard reads for a two-character word in 16 characters', async () => {
  const entries = {};
  for (let i = 0; i < 400; i++) entries[`語${i}`] = { e: [rec(`語${i}`, 'ご')] };
  entries['幽霊'] = MAIN['幽霊'];
  const packs = await setup(entries, NAMES);
  const m = await matchText('幽霊がいるのですよね。', packs);
  assert.equal(m.length, 2);
  assert.ok(packs.reduce((n, p) => n + p.stats.shardReads, 0) <= 12);
});

test('conjugated text longer than any key still matches', async () => {
  const packs = await setup({ 食べる: MAIN['食べる'] }, null);
  const m = await matchText('食べさせられなかった', packs);
  assert.equal(m.length, 10);
  assert.equal(m.hits[0].record[0], '食べる');
});

function counting(packs) {
  const calls = [];
  for (const p of packs) {
    const get = p.get.bind(p);
    p.get = (key) => {
      calls.push(`${p.meta.id}:${key}`);
      return get(key);
    };
  }
  return calls;
}

const reads = (packs) => packs.reduce((n, p) => n + p.stats.shardReads, 0);

test('stops at the first blank character', async () => {
  const entries = { ...MAIN, 'る。': { e: [rec('る。', 'る')] }, る: { e: [rec('る', 'る')] } };
  const packs = await setup(entries, NAMES);
  const calls = counting(packs);
  const plain = await matchText('る', packs);
  const plainReads = reads(packs);
  const plainCalls = calls.length;
  calls.length = 0;
  for (const p of packs) p.stats.shardReads = 0;
  // Fresh cache is not available here, so compare key lookups, which the blank cut shrinks to the same set.
  const cut = await matchText('る。です…', packs);
  assert.deepEqual(cut?.hits.map((h) => h.record[0]), plain?.hits.map((h) => h.record[0]));
  assert.equal(calls.length, plainCalls);
  assert.ok(calls.every((c) => !/[。…]/.test(c)));
  assert.equal(reads(packs) <= plainReads, true);
  assert.equal(await matchText('。る', packs), null);
});

test('a key is looked up once per pack within one call', async () => {
  const packs = await setup(MAIN, NAMES);
  const calls = counting(packs);
  await matchText('食べさせられなかった', packs);
  await matchText('さめるのが', packs);
  assert.equal(new Set(calls).size > 0, true);
  const dup = calls.filter((c, i) => calls.indexOf(c) !== i);
  // Two matchText calls: nothing repeats inside either one; the second shares no keys with the first.
  assert.deepEqual(dup, []);
});

test('an alias target reached by several candidates is read once', async () => {
  const packs = await setup(MAIN, null);
  const calls = counting(packs);
  await matchText('さめる', packs);
  const target = calls.filter((c) => c === 'jitendex-en:冷める');
  assert.equal(target.length, 1);
});

// node --experimental-strip-types --test src/lib/lookup/pack.test.mjs
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { DB_NAME } from '../dictionaries/storage.ts';
import { ShardCache, __resetPacksForTests, createPackReader, openPacks } from './pack.ts';
import { shardName, shardOf } from './hash.ts';
import { makeLookupZip, savePackFromZip, sha256Of } from './test-packs.mjs';

beforeEach(async () => {
  __resetPacksForTests();
  await new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = resolve;
    r.onerror = reject;
  });
});

const ENTRIES = {
  食べる: { e: [['食べる', 'たべる', null, 'v1', 0, ['to eat'], 1, '']], r: ['x'], x: ['y'] },
  猫: { e: [['猫', 'ねこ', null, '', 0, ['cat'], 2, '']] },
  犬: { e: [['犬', 'いぬ', null, '', 0, ['dog'], 3, '']] }
};

async function open(opts, reopen = async () => undefined, cache = new ShardCache()) {
  const blob = await makeLookupZip(opts);
  return createPackReader(blob, await sha256Of(blob), reopen, cache);
}

test('get returns e/r/x', async () => {
  const pack = await open({ id: 'p', entries: ENTRIES, tags: { v1: ['partOfSpeech', 'ichidan'] } });
  assert.deepEqual(await pack.get('食べる'), ENTRIES['食べる']);
  assert.deepEqual(await pack.get('猫'), ENTRIES['猫']);
  assert.deepEqual(pack.tags, { v1: ['partOfSpeech', 'ichidan'] });
  assert.equal(pack.meta.id, 'p');
});

test('missing tags.json gives {}', async () => {
  const pack = await open({ id: 'p', entries: ENTRIES, tags: null });
  assert.deepEqual(pack.tags, {});
});

test('key failing Bloom does no shard read', async () => {
  const pack = await open({ id: 'p', entries: ENTRIES });
  assert.equal(await pack.get('鳥'), undefined);
  assert.equal(pack.stats.shardReads, 0);
});

test('false positive returns undefined', async () => {
  const pack = await open({ id: 'p', entries: ENTRIES, bloom: 'all' });
  assert.equal(await pack.get('鳥'), undefined);
  assert.equal(pack.stats.shardReads, 1);
});

test('key longer than maxKeyLength skipped', async () => {
  const pack = await open({ id: 'p', entries: ENTRIES, bloom: 'all' });
  assert.equal(pack.meta.maxKeyLength, 3);
  assert.equal(await pack.get('猫猫猫猫'), undefined);
  assert.equal(pack.stats.shardReads, 0);
});

test('cache hit does not count a read', async () => {
  const pack = await open({ id: 'p', entries: ENTRIES });
  await pack.get('猫');
  await pack.get('猫');
  assert.equal(pack.stats.shardReads, 1);
});

test('LRU evicts by bytes per pack and in total', async () => {
  // Each key in its own shard (many shards); each shard JSON is ~ 40+ chars.
  const entries = { 猫: { r: ['a'.repeat(100)] }, 犬: { r: ['b'.repeat(100)] } };
  const shards = 1 << 14;
  const cache = new ShardCache(150, 10_000); // room for one shard per pack
  const pack = await open({ id: 'p', entries, shards }, async () => undefined, cache);
  await pack.get('猫');
  await pack.get('犬');
  assert.equal(pack.stats.shardReads, 2);
  await pack.get('犬'); // still cached
  assert.equal(pack.stats.shardReads, 2);
  await pack.get('猫'); // evicted by per-pack limit
  assert.equal(pack.stats.shardReads, 3);

  const total = new ShardCache(10_000, 150); // total limit across packs
  const a = await open({ id: 'a', entries, shards }, async () => undefined, total);
  const b = await open({ id: 'b', entries, shards }, async () => undefined, total);
  await a.get('猫');
  await b.get('猫'); // evicts a's shard
  await a.get('猫');
  assert.equal(a.stats.shardReads, 2);
  assert.equal(b.stats.shardReads, 1);
});

function flaky(blob) {
  const state = { fail: false };
  const realSlice = blob.slice.bind(blob);
  blob.slice = (...args) => {
    if (state.fail) throw new Error('blob handle invalidated');
    return realSlice(...args);
  };
  return state;
}

test('Blob read failure reopens once then succeeds', async () => {
  const blob = await makeLookupZip({ id: 'p', entries: ENTRIES });
  const state = flaky(blob);
  let reopens = 0;
  const good = await makeLookupZip({ id: 'p', entries: ENTRIES });
  const pack = await createPackReader(blob, await sha256Of(blob), async () => {
    reopens += 1;
    return good;
  }, new ShardCache());
  state.fail = true;
  assert.deepEqual(await pack.get('猫'), ENTRIES['猫']);
  assert.equal(reopens, 1);
  assert.equal(pack.stats.shardReads, 1);
  assert.deepEqual(await pack.get('犬'), ENTRIES['犬']);
  assert.equal(reopens, 1); // later reads use the new zip without reopening again
  assert.equal(pack.stats.shardReads, 2);
});

test('second failure returns undefined without throwing', async () => {
  const blob = await makeLookupZip({ id: 'p', entries: ENTRIES });
  const state = flaky(blob);
  const bad = await makeLookupZip({ id: 'p', entries: ENTRIES });
  flaky(bad).fail = true;
  const pack = await createPackReader(blob, await sha256Of(blob), async () => bad, new ShardCache());
  state.fail = true;
  assert.equal(await pack.get('猫'), undefined);
});

test('old raw pack counted as outdated and skipped', async () => {
  await savePackFromZip({ id: 'old', entries: {}, noMeta: true });
  await savePackFromZip({ id: 'jitendex-en', entries: ENTRIES });
  const { packs, outdated, failed } = await openPacks();
  assert.deepEqual(packs.map((p) => p.meta.id), ['jitendex-en']);
  assert.equal(outdated, 1);
  assert.equal(failed, 0);
});

test('a pack that fails to open is counted as failed, not outdated', async () => {
  await savePackFromZip({ id: 'jitendex-en', entries: ENTRIES });
  const { savePack } = await import('../dictionaries/storage.ts');
  const junk = new Blob([new Uint8Array([1, 2, 3, 4])]);
  await savePack({ id: 'broken', title: 'b', sourceLanguage: 'ja', targetLanguage: 'en', revision: '1', bytes: 4, sha256: await sha256Of(junk), attribution: 't' }, junk);
  const { packs, outdated, failed } = await openPacks();
  assert.deepEqual(packs.map((p) => p.meta.id), ['jitendex-en']);
  assert.equal(outdated, 0);
  assert.equal(failed, 1);
});

test('openPacks re-lists after dictionariesSavedVersion bump', async () => {
  const first = await savePackFromZip({ id: 'jitendex-en', entries: ENTRIES, revision: '1' });
  let { packs, outdated } = await openPacks();
  const old = packs[0];
  assert.equal(old.sha256, first.sha256);
  assert.deepEqual(await old.get('猫'), ENTRIES['猫']);
  assert.equal((await openPacks()).packs[0], old); // cached while unchanged
  const second = await savePackFromZip({
    id: 'jitendex-en',
    entries: { 猫: { r: ['z'] } },
    revision: '2'
  });
  ({ packs, outdated } = await openPacks());
  assert.equal(outdated, 0);
  assert.equal(packs.length, 1);
  assert.equal(packs[0].sha256, second.sha256);
  assert.notEqual(second.sha256, first.sha256);
  assert.deepEqual(await packs[0].get('猫'), { r: ['z'] }); // new value, not the stale cached shard
  assert.equal(packs[0].stats.shardReads, 1);
  assert.equal(await old.get('猫'), undefined); // old reader is closed
  assert.equal(await old.get('犬'), undefined);
});

test('update during an in-flight get: closed reader returns undefined and caches nothing', async () => {
  const blob = await makeLookupZip({ id: 'p', entries: ENTRIES });
  const sha = await sha256Of(blob);
  const cache = new ShardCache();
  const pack = await createPackReader(blob, sha, async () => undefined, cache);
  const inflight = pack.get('猫');
  await pack.close();
  assert.equal(await inflight, undefined);
  assert.equal(cache.get(ShardCache.key('p', sha, shardName(shardOf('猫', 16), 16))), undefined);
});

test('reopen never loads a newer archive under the old pack', async () => {
  const blob = await makeLookupZip({ id: 'p', entries: ENTRIES });
  const state = flaky(blob);
  const sha = await sha256Of(blob);
  const cache = new ShardCache();
  // The reopen callback is what openPacks supplies; here it refuses (the saved sha changed).
  const pack = await createPackReader(blob, sha, async () => undefined, cache);
  state.fail = true;
  assert.equal(await pack.get('猫'), undefined);
  assert.equal(cache.get(ShardCache.key('p', sha, shardName(shardOf('猫', 16), 16))), undefined);
});

test('display order', async () => {
  for (const id of ['zeta', 'jmnedict-en', 'alpha', 'jmdict-en', 'reikai-ja', 'jitendex-en']) {
    await savePackFromZip({ id, entries: ENTRIES });
  }
  const { packs } = await openPacks();
  assert.deepEqual(packs.map((p) => p.meta.id), [
    'jitendex-en', 'reikai-ja', 'jmdict-en', 'jmnedict-en', 'alpha', 'zeta'
  ]);
});

test('concurrent gets of one shard share a single read', async () => {
  const entries = { 猫: ENTRIES['猫'], 犬: ENTRIES['犬'] };
  const pack = await open({ id: 'p', entries, shards: 16 });
  const [x, y] = await Promise.all([pack.get('猫'), pack.get('猫')]);
  assert.equal(pack.stats.shardReads, 1);
  assert.equal(x, y);
  await pack.get('猫');
  assert.equal(pack.stats.shardReads, 1);
});

test('concurrent gets in one shard (single-shard pack) read once', async () => {
  const pack = await open({ id: 'p', entries: { 猫: ENTRIES['猫'], 犬: ENTRIES['犬'] }, shards: 1 });
  const [c, d] = await Promise.all([pack.get('猫'), pack.get('犬')]);
  assert.ok(c && d);
  assert.equal(pack.stats.shardReads, 1);
});

test('closing during a shared in-flight read: every waiter gets undefined, nothing cached', async () => {
  const blob = await makeLookupZip({ id: 'p', entries: ENTRIES });
  const sha = await sha256Of(blob);
  const cache = new ShardCache();
  const pack = await createPackReader(blob, sha, async () => undefined, cache);
  // Hold the zip read open so the shard text arrives only after close(): the closed guard must reject it.
  const realText = Blob.prototype.slice;
  let release;
  const gate = new Promise((r) => (release = r));
  blob.slice = (...args) => {
    const part = realText.apply(blob, args);
    const arrayBuffer = part.arrayBuffer.bind(part);
    part.arrayBuffer = async () => {
      await gate;
      return arrayBuffer();
    };
    return part;
  };
  const both = Promise.all([pack.get('猫'), pack.get('猫')]);
  const closing = pack.close();
  release();
  await closing;
  assert.deepEqual(await both, [undefined, undefined]);
  assert.equal(pack.stats.shardReads, 1);
  assert.equal(cache.get(ShardCache.key('p', sha, shardName(shardOf('猫', 16), 16))), undefined);
});

test('a failed shared read is dropped so the next get retries', async () => {
  const blob = await makeLookupZip({ id: 'p', entries: ENTRIES });
  const state = flaky(blob);
  const sha = await sha256Of(blob);
  const pack = await createPackReader(blob, sha, async () => undefined, new ShardCache());
  state.fail = true;
  assert.equal(await pack.get('猫'), undefined);
  state.fail = false;
  assert.ok(await pack.get('猫'));
});

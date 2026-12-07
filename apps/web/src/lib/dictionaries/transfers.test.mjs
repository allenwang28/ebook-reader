// End-to-end fault tests: fixture fetch -> real download.ts -> real storage.ts (fake IndexedDB)
// node --experimental-strip-types --test src/lib/dictionaries/transfers.test.mjs
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { downloadPack } from './download.ts';
import { DB_NAME, listSaved, readArchive, savePack } from './storage.ts';
import { QUOTA_MESSAGE, createTransfers } from './transfers.ts';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const mk = (revision, seed) => {
  const data = Uint8Array.from({ length: 4096 }, (_, i) => (i * seed) % 256);
  return {
    data,
    pack: {
      id: 'jmdict-en',
      title: 'JMdict',
      sourceLanguage: 'ja',
      targetLanguage: 'en',
      revision,
      bytes: data.length,
      sha256: sha(data),
      attribution: 'EDRDG'
    }
  };
};
const A = mk('A', 7);
const B = mk('B', 13);

let serve; // (url) => Uint8Array to send
const fetchFixture = async (url) => new Response(serve(url));
const deps = { fetch: fetchFixture, setTimeout, clearTimeout };

let failNextCommit = null; // null | 'abort' | 'quota'
const realPut = IDBObjectStore.prototype.put;
IDBObjectStore.prototype.put = function (...args) {
  const req = realPut.apply(this, args);
  if (failNextCommit) {
    const mode = failNextCommit;
    failNextCommit = null;
    const tx = this.transaction;
    req.addEventListener('success', () => {
      if (mode === 'quota') {
        Object.defineProperty(tx, 'error', {
          value: new DOMException('quota', 'QuotaExceededError'),
          configurable: true
        });
      }
      tx.abort();
    });
  }
  return req;
};

function controller() {
  const saved = [];
  const t = createTransfers({
    downloadPack: (pack, onProgress) => downloadPack(pack, onProgress, deps),
    savePack,
    onSaved: (p) => saved.push(p.revision)
  });
  let state;
  t.subscribe((s) => (state = s));
  return { t, saved, state: () => state };
}

const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

beforeEach(async () => {
  failNextCommit = null;
  await new Promise((r) => {
    const q = indexedDB.deleteDatabase(DB_NAME);
    q.onsuccess = r;
  });
});

test('truncated archive: row fails, retry succeeds, one pack saved', async () => {
  const c = controller();
  serve = () => A.data.slice(0, 1000);
  assert.equal(await c.t.start(A.pack, false), false);
  assert.equal(c.state()['jmdict-en'].phase, 'failed');
  assert.equal(c.state()['jmdict-en'].message, 'Download was interrupted.');
  assert.deepEqual(await listSaved(), []);
  serve = () => A.data;
  assert.equal(await c.t.start(A.pack, false), true);
  assert.equal(c.state()['jmdict-en'], undefined);
  assert.deepEqual(await listSaved(), [A.pack]);
  assert.deepEqual(await bytesOf(await readArchive('jmdict-en')), A.data);
});

test('wrong digest during update: earlier revision survives, retry update succeeds', async () => {
  const c = controller();
  serve = () => A.data;
  await c.t.start(A.pack, false);
  const wrong = B.data.slice();
  wrong[10] ^= 0xff;
  serve = () => wrong;
  assert.equal(await c.t.start(B.pack, true), false);
  const row = c.state()['jmdict-en'];
  assert.equal(row.message, 'Downloaded file failed verification.');
  assert.equal(row.update, true);
  assert.deepEqual(await listSaved(), [A.pack]);
  assert.deepEqual(await bytesOf(await readArchive('jmdict-en')), A.data);
  serve = () => B.data;
  assert.equal(await c.t.start(B.pack, true), true);
  assert.deepEqual(await listSaved(), [B.pack]);
  assert.deepEqual(await bytesOf(await readArchive('jmdict-en')), B.data);
  assert.deepEqual(c.saved, ['A', 'B']);
});

test('storage write failure during update keeps A; quota shows the storage message', async () => {
  const c = controller();
  serve = (url) => (url.includes(A.pack.sha256) ? A.data : B.data);
  await c.t.start(A.pack, false);
  failNextCommit = 'abort';
  assert.equal(await c.t.start(B.pack, true), false);
  assert.equal(c.state()['jmdict-en'].message, "Couldn't save this dictionary.");
  assert.deepEqual(await listSaved(), [A.pack]);
  failNextCommit = 'quota';
  assert.equal(await c.t.start(B.pack, true), false);
  assert.equal(c.state()['jmdict-en'].message, QUOTA_MESSAGE);
  assert.equal(c.state()['jmdict-en'].quota, true);
  assert.deepEqual(await listSaved(), [A.pack]);
  assert.deepEqual(await bytesOf(await readArchive('jmdict-en')), A.data);
  assert.equal(await c.t.start(B.pack, true), true);
  assert.deepEqual(await listSaved(), [B.pack]);
});

test('second tap during a transfer reuses the active operation', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  const t = createTransfers({
    downloadPack: async (pack, onProgress) => {
      calls++;
      onProgress(10, 'downloading');
      await gate;
      return new Blob([A.data]);
    },
    savePack
  });
  const phases = [];
  t.subscribe((s) => phases.push(s['jmdict-en']?.phase));
  const first = t.start(A.pack, false);
  const second = t.start(A.pack, false);
  assert.equal(first, second);
  release();
  assert.equal(await first, true);
  assert.equal(calls, 1);
  assert.deepEqual(phases.filter(Boolean), ['downloading', 'downloading', 'saving']);
  assert.deepEqual(await listSaved(), [A.pack]);
});

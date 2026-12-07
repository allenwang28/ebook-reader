// node --experimental-strip-types --test src/lib/dictionaries/storage.test.mjs
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import {
  DB_NAME,
  DictionaryStorageError,
  listSaved,
  readArchive,
  savePack
} from './storage.ts';

const pack = (revision, sha) => ({
  id: 'jmdict-en',
  title: 'JMdict',
  sourceLanguage: 'ja',
  targetLanguage: 'en',
  revision,
  bytes: 3,
  sha256: sha.repeat(64),
  attribution: 'EDRDG'
});
const A = pack('A', 'a');
const B = pack('B', 'b');
const bytesOf = async (blob) => [...new Uint8Array(await blob.arrayBuffer())];

const realPut = IDBObjectStore.prototype.put;
let failAfterFirstWrite = null; // 'abort' | 'quota'

beforeEach(async () => {
  failAfterFirstWrite = null;
  IDBObjectStore.prototype.put = function (...args) {
    const req = realPut.apply(this, args);
    if (failAfterFirstWrite) {
      const mode = failAfterFirstWrite;
      failAfterFirstWrite = null;
      const tx = this.transaction;
      req.addEventListener('success', () => {
        if (mode === 'quota') {
          // Simulate the browser aborting the commit for lack of space.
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
  await new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = resolve;
    r.onerror = reject;
  });
});

afterEach(() => {
  IDBObjectStore.prototype.put = realPut;
});

test('saved pack round-trips metadata and bytes', async () => {
  await savePack(A, new Blob([new Uint8Array([1, 2, 3])]));
  assert.deepEqual(await listSaved(), [A]);
  assert.deepEqual(await bytesOf(await readArchive('jmdict-en')), [1, 2, 3]);
  assert.equal(await readArchive('missing'), undefined);
});

test('aborted replacement leaves revision A metadata and bytes intact after reopen', async () => {
  await savePack(A, new Blob([new Uint8Array([1, 2, 3])]));
  failAfterFirstWrite = 'abort';
  await assert.rejects(savePack(B, new Blob([new Uint8Array([9, 9, 9])])), DictionaryStorageError);
  // Every call opens a fresh connection, so this is a reopen of the database.
  assert.deepEqual(await listSaved(), [A]);
  assert.deepEqual(await bytesOf(await readArchive('jmdict-en')), [1, 2, 3]);
});

test('saving the same pack twice converges on one record', async () => {
  await Promise.all([
    savePack(B, new Blob([new Uint8Array([4, 5, 6])])),
    savePack(B, new Blob([new Uint8Array([4, 5, 6])]))
  ]);
  await savePack(B, new Blob([new Uint8Array([4, 5, 6])]));
  assert.deepEqual(await listSaved(), [B]);
});

test('failed initial save leaves zero packs', async () => {
  failAfterFirstWrite = 'abort';
  await assert.rejects(savePack(A, new Blob([new Uint8Array([1, 2, 3])])));
  assert.deepEqual(await listSaved(), []);
  assert.equal(await readArchive('jmdict-en'), undefined);
});

test('quota failure is surfaced as quota', async () => {
  failAfterFirstWrite = 'quota';
  const err = await savePack(A, new Blob([new Uint8Array([1, 2, 3])])).catch((e) => e);
  assert.ok(err instanceof DictionaryStorageError);
  assert.equal(err.quota, true);
  assert.deepEqual(await listSaved(), []);
});

test('listing does not read archives', async () => {
  await savePack(A, new Blob([new Uint8Array([1, 2, 3])]));
  const realGetAll = IDBObjectStore.prototype.getAll;
  const touched = [];
  IDBObjectStore.prototype.getAll = function (...args) {
    touched.push(this.name);
    return realGetAll.apply(this, args);
  };
  const realOpen = IDBDatabase.prototype.transaction;
  const scopes = [];
  IDBDatabase.prototype.transaction = function (names, ...rest) {
    scopes.push([].concat(names));
    return realOpen.call(this, names, ...rest);
  };
  try {
    await listSaved();
  } finally {
    IDBObjectStore.prototype.getAll = realGetAll;
    IDBDatabase.prototype.transaction = realOpen;
  }
  assert.deepEqual(touched, ['packs']);
  assert.deepEqual(scopes, [['packs']]);
});

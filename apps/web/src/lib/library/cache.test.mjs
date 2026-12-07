// node --experimental-strip-types --test src/lib/library/cache.test.mjs
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { openDB } from 'idb';
import {
  DB_NAME,
  addPendingUpload,
  listPendingUploads,
  loadCover,
  loadListing,
  removePendingUpload,
  saveCover,
  saveListing
} from './cache.ts';

const listing = {
  uploaded: [{ title: 'Book A' }],
  dropped: [],
  fetchedAt: 1234
};

beforeEach(async () => {
  indexedDB.deleteDatabase(DB_NAME);
  await new Promise((r) => setTimeout(r, 0));
});

test('loadListing is null before anything is saved', async () => {
  assert.equal(await loadListing(), null);
});

test('listing round-trips and the latest save replaces the earlier one', async () => {
  await saveListing(listing);
  assert.deepEqual(await loadListing(), listing);
  await saveListing({ ...listing, fetchedAt: 99 });
  assert.equal((await loadListing()).fetchedAt, 99);
});

test('cover round-trips and a missing cover is undefined', async () => {
  assert.equal(await loadCover('nope'), undefined);
  await saveCover('k', new Blob([new Uint8Array([1, 2, 3])]));
  const blob = await loadCover('k');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3]);
});

test('pending uploads are idempotent, listable and removable', async () => {
  assert.deepEqual(await listPendingUploads(), []);
  await addPendingUpload('B');
  await addPendingUpload('A');
  await addPendingUpload('B');
  assert.deepEqual((await listPendingUploads()).sort(), ['A', 'B']);
  await removePendingUpload('A');
  await removePendingUpload('missing');
  assert.deepEqual(await listPendingUploads(), ['B']);
});

test('data survives closing and reopening the database', async () => {
  await saveListing(listing);
  await addPendingUpload('B');
  await saveCover('k', new Blob(['x']));
  const db = await openDB(DB_NAME);
  assert.deepEqual([...db.objectStoreNames].sort(), ['covers', 'listing', 'pendingUploads']);
  db.close();
  assert.deepEqual(await loadListing(), listing);
  assert.deepEqual(await listPendingUploads(), ['B']);
  assert.ok(await loadCover('k'));
});

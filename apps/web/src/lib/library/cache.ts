/**
 * ttsu-host: offline copy of the Fedora library for the phone.
 *
 * One IndexedDB database, separate from ttsu's books DB. `listing` holds the single
 * last-fetched listing (key 'last'), `covers` holds cover Blobs, and `pendingUploads`
 * holds titles queued for upload, keyed by title so adding twice keeps one entry.
 * Each call opens and closes its own connection, so nothing is held between calls.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { FedoraListing } from './list.ts';

export const DB_NAME = 'ttsu-library';
const DB_VERSION = 1;
const LISTING_KEY = 'last';

interface LibraryDb extends DBSchema {
  listing: { key: string; value: FedoraListing };
  covers: { key: string; value: Blob };
  pendingUploads: { key: string; value: string };
}

async function withDb<T>(fn: (db: IDBPDatabase<LibraryDb>) => Promise<T>): Promise<T> {
  const db = await openDB<LibraryDb>(DB_NAME, DB_VERSION, {
    upgrade(database) {
      database.createObjectStore('listing');
      database.createObjectStore('covers');
      database.createObjectStore('pendingUploads');
    }
  });
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

export function saveListing(l: FedoraListing): Promise<void> {
  return withDb(async (db) => {
    await db.put('listing', l, LISTING_KEY);
  });
}

export function loadListing(): Promise<FedoraListing | null> {
  return withDb(async (db) => (await db.get('listing', LISTING_KEY)) ?? null);
}

export function saveCover(key: string, blob: Blob): Promise<void> {
  return withDb(async (db) => {
    await db.put('covers', blob, key);
  });
}

export function loadCover(key: string): Promise<Blob | undefined> {
  return withDb((db) => db.get('covers', key));
}

export function addPendingUpload(title: string): Promise<void> {
  return withDb(async (db) => {
    await db.put('pendingUploads', title, title);
  });
}

export function listPendingUploads(): Promise<string[]> {
  return withDb((db) => db.getAll('pendingUploads'));
}

export function removePendingUpload(title: string): Promise<void> {
  return withDb((db) => db.delete('pendingUploads', title));
}

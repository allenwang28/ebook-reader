/**
 * ttsu-host: durable local copies of downloaded dictionary packs.
 *
 * One IndexedDB database, separate from ttsu's books DB. `packs` holds catalog metadata
 * (cheap to list), `archives` holds the verified ZIP Blob; both keyed by pack ID and
 * always written together in one transaction, so a failed replacement leaves the prior
 * complete revision untouched.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { writable } from 'svelte/store';

export interface Pack {
  id: string;
  title: string;
  sourceLanguage: string;
  targetLanguage: string;
  revision: string;
  bytes: number;
  sha256: string;
  attribution: string;
}

/** Bumped after every committed savePack so readers re-list saved packs without a reload. */
export const dictionariesSavedVersion = writable(0);

export const DB_NAME = 'ttsu-dictionaries';
const DB_VERSION = 1;

interface DictionariesDb extends DBSchema {
  packs: { key: string; value: Pack };
  archives: { key: string; value: Blob };
}

export class DictionaryStorageError extends Error {
  readonly quota: boolean;

  constructor(message: string, quota: boolean, cause?: unknown) {
    super(message);
    this.name = 'DictionaryStorageError';
    this.quota = quota;
    (this as { cause?: unknown }).cause = cause;
  }
}

function isQuotaError(error: unknown) {
  const name = (error as { name?: string } | null)?.name;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

async function withDb<T>(fn: (db: IDBPDatabase<DictionariesDb>) => Promise<T>): Promise<T> {
  const db = await openDB<DictionariesDb>(DB_NAME, DB_VERSION, {
    upgrade(database) {
      database.createObjectStore('packs', { keyPath: 'id' });
      database.createObjectStore('archives');
    }
  });
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** Saved pack metadata only; never reads archive Blobs. */
export function listSaved(): Promise<Pack[]> {
  return withDb((db) => db.getAll('packs'));
}

export function readArchive(id: string): Promise<Blob | undefined> {
  return withDb((db) => db.get('archives', id));
}

/** Resolves only after the transaction holding both writes has committed. */
export async function savePack(pack: Pack, blob: Blob): Promise<void> {
  const record: Pack = {
    id: pack.id,
    title: pack.title,
    sourceLanguage: pack.sourceLanguage,
    targetLanguage: pack.targetLanguage,
    revision: pack.revision,
    bytes: pack.bytes,
    sha256: pack.sha256,
    attribution: pack.attribution
  };
  try {
    await withDb(async (db) => {
      const tx = db.transaction(['packs', 'archives'], 'readwrite');
      const writes = [
        tx.objectStore('archives').put(blob, record.id),
        tx.objectStore('packs').put(record)
      ];
      // The transaction's outcome (and its error, e.g. QuotaExceededError) is authoritative.
      writes.forEach((write) => write.catch(() => undefined));
      await tx.done;
      await Promise.all(writes);
    });
    dictionariesSavedVersion.update((v) => v + 1);
  } catch (error) {
    const quota = isQuotaError(error);
    throw new DictionaryStorageError(
      quota ? 'Not enough device storage' : `Could not save: ${(error as Error)?.message ?? error}`,
      quota,
      error
    );
  }
}

/**
 * ttsu-host: write a fully downloaded Fedora book into this browser.
 * Runs only after `downloadUploaded` resolved, so a dropped connection never leaves a partial
 * book. Unpacking reuses ttsu's own `extractBookData` (the code its Fedora handler uses to read
 * a `bookdata_` zip); saving goes through the Browser handler like any replication.
 */
import { database } from '$lib/data/store';
import { BaseStorageHandler } from '$lib/data/storage/handler/base-handler';
import { BrowserStorageHandler } from '$lib/data/storage/handler/browser-handler';
import { StorageKey } from '$lib/data/storage/storage-types';
import type { UploadedBookParts } from './download';
import { SERVER_NAME } from '$lib/server-name';

/**
 * Exposes the protected `extractBookData`. Subclasses the concrete Browser handler (itself a
 * `BaseStorageHandler`) only so it needn't stub every abstract method; it never saves anything.
 */
export class DownloadedBookSaver extends BrowserStorageHandler {
  constructor() {
    super(window, StorageKey.BROWSER);
  }

  unpack(blob: Blob, filename: string) {
    return this.extractBookData(blob, filename);
  }
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export async function saveUploadedBook(
  parts: UploadedBookParts,
  title: string,
  browser: BrowserStorageHandler
): Promise<number> {
  // Always the view, never `.buffer`: download parts may be views over larger buffers.
  const book = await new DownloadedBookSaver().unpack(
    new Blob([parts.bookdata.bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
    parts.bookdata.filename
  );
  if (!book) throw new Error(`${SERVER_NAME}'s copy of ${title} is empty`);
  // Parse everything before the first write, so a malformed part leaves no local book.
  const progress = parts.progress ? JSON.parse(text(parts.progress.bytes)) : undefined;
  const statistics = parts.statistics
    ? {
        data: JSON.parse(text(parts.statistics.bytes)),
        modified: BaseStorageHandler.getStatisticsMetadata(parts.statistics.filename)
          .lastStatisticModified
      }
    : undefined;

  browser.startContext({ title });
  const id = await browser.saveBook(book);
  try {
    if (progress) await browser.saveProgress(progress);
    if (statistics) await browser.saveStatistics(statistics.data, statistics.modified);
  } finally {
    // The book is on this device now, even if a later write failed: show it.
    database.dataListChanged$.next(browser);
    if (progress) database.bookmarksChanged$.next();
  }
  return id;
}

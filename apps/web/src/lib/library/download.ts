/**
 * ttsu-host: download Fedora books atomically. Uploaded books arrive as up to three slots
 * (bookdata/progress/statistics); dropped EPUBs are length- and SHA-256-verified. Nothing is
 * returned unless every requested part arrived. No runtime imports: the idle-timeout fetch,
 * hashing and `DownloadError` come in through `deps` (the dictionaries module supplies them).
 */
import type { DownloadDeps, DownloadError, fetchWithIdleTimeout } from '../dictionaries/download';
import type { DroppedEntry, UploadedEntry } from './list';

export interface Part {
  bytes: Uint8Array;
  filename: string;
}
export interface UploadedBookParts {
  bookdata: Part;
  progress: Part | null;
  statistics: Part | null;
}
export interface LibraryDownloadDeps extends DownloadDeps {
  fetchWithIdleTimeout: typeof fetchWithIdleTimeout;
  sha256Hex: (data: BufferSource) => Promise<string>;
  DownloadError: typeof DownloadError;
}

/** Share of the progress bar owned by the download; the caller owns the rest. */
const DOWNLOAD_SHARE = 0.9;

const fileUrl = (folder: string, slot: string) =>
  `/api/file?title=${encodeURIComponent(folder)}&slot=${slot}`;

export async function downloadUploaded(
  e: UploadedEntry,
  onFraction: (f: number) => void,
  deps: LibraryDownloadDeps
): Promise<UploadedBookParts> {
  const total = e.bytes && e.bytes > 0 ? e.bytes : null;
  let done = 0;
  let last = 0;
  const report = (n: number) => {
    const f = total === null ? 0 : Math.min(DOWNLOAD_SHARE, (n / total) * DOWNLOAD_SHARE);
    if (f > last) {
      last = f;
      onFraction(f);
    }
  };

  const fetchSlot = async (slot: string, filename: string | null, allow404: boolean): Promise<Part | null> => {
    if (filename === null) return null;
    const bytes = await deps.fetchWithIdleTimeout(
      fileUrl(e.folder, slot),
      null,
      (n) => report(done + n),
      deps,
      { allow404 }
    );
    if (!bytes) return null;
    done += bytes.byteLength;
    return { bytes, filename };
  };

  const bookdata = (await fetchSlot('bookdata', e.bookdataFile, false)) as Part;
  const progress = await fetchSlot('progress', e.progressFile, true);
  const statistics = await fetchSlot('statistics', e.statisticsFile, true);
  onFraction(DOWNLOAD_SHARE);
  return { bookdata, progress, statistics };
}

export async function downloadDropped(
  e: DroppedEntry,
  onFraction: (f: number) => void,
  deps: LibraryDownloadDeps
): Promise<File> {
  const bytes = (await deps.fetchWithIdleTimeout(
    `/library/${e.file}`,
    e.bytes,
    (n) => onFraction(Math.min(DOWNLOAD_SHARE, (n / e.bytes) * DOWNLOAD_SHARE)),
    deps
  )) as Uint8Array<ArrayBuffer>;
  if ((await deps.sha256Hex(bytes)) !== e.sha256) {
    throw new deps.DownloadError('digest', 'Downloaded file does not match its checksum');
  }
  return new File([bytes], e.file, { type: 'application/epub+zip' });
}

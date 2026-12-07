/**
 * ttsu-host: push a locally imported book (bookdata + cover) to Fedora, or queue its title
 * when that fails and retry later. No runtime imports: ttsu's database, replicator and the
 * pending-uploads store arrive through `deps` (wired in manage/+page.svelte).
 */

export interface UploadDeps {
  findLocalBook(title: string): Promise<{ id: number; coverImage?: string | Blob } | undefined>;
  /** ttsu `replicateData` Browser -> Server; returns its error string, '' on success. */
  replicateToFedora(ctx: { id: number; title: string; imagePath?: string | Blob }): Promise<string>;
  addPending(title: string): Promise<void>;
  removePending(title: string): Promise<void>;
  listPending(): Promise<string[]>;
}

/** Uploads a local book; true on success. A throw or a non-empty error string is failure. */
async function tryUpload(
  book: { id: number; coverImage?: string | Blob },
  title: string,
  deps: UploadDeps
): Promise<boolean> {
  try {
    return !(await deps.replicateToFedora({ id: book.id, title, imagePath: book.coverImage }));
  } catch {
    return false;
  }
}

/** Uploads `title` now; on failure (or if it is not on this device yet) queues it. */
export async function uploadOrQueue(title: string, deps: UploadDeps): Promise<'uploaded' | 'queued'> {
  const book = await deps.findLocalBook(title);
  if (book && (await tryUpload(book, title, deps))) {
    await deps.removePending(title);
    return 'uploaded';
  }
  await deps.addPending(title);
  return 'queued';
}

let flushing: Promise<number> | null = null;

/**
 * Retries every queued title; returns how many uploaded. Titles no longer on this device are
 * dropped. A flush already in progress is shared, so overlapping triggers upload each title once.
 */
export function flushPendingUploads(deps: UploadDeps): Promise<number> {
  flushing ??= flush(deps).finally(() => {
    flushing = null;
  });
  return flushing;
}

async function flush(deps: UploadDeps): Promise<number> {
  let uploaded = 0;
  for (const title of await deps.listPending()) {
    const book = await deps.findLocalBook(title);
    if (!book) {
      await deps.removePending(title);
    } else if (await tryUpload(book, title, deps)) {
      await deps.removePending(title);
      uploaded += 1;
    }
  }
  return uploaded;
}

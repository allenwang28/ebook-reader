/**
 * ttsu-host: Fedora library listing, fetched from the host and merged with the local book list.
 * No runtime imports: collaborators arrive through `deps` (Node-testable as-is).
 */
export const LIST_TIMEOUT_MS = 8_000;
export const OPEN_SYNC_TIMEOUT_MS = 5_000;

export interface UploadedEntry {
  folder: string;
  title: string;
  bytes: number | null;
  bookdataFile: string;
  progressFile: string | null;
  statisticsFile: string | null;
  /** From the progress filename; 0 if none. */
  remoteBookmarkModified: number;
}

export interface DroppedEntry {
  title: string;
  file: string;
  bytes: number;
  sha256: string;
  cover: string | null;
}

export interface FedoraListing {
  uploaded: UploadedEntry[];
  dropped: DroppedEntry[];
  fetchedAt: number;
}

export type LibraryBook =
  | { key: string; title: string; state: 'local'; localId: number; uploaded: UploadedEntry | null }
  | {
      key: string;
      title: string;
      state: 'fedora';
      source: { kind: 'uploaded'; entry: UploadedEntry } | { kind: 'dropped'; entry: DroppedEntry };
    };

export class FedoraUnreachable extends Error {}

export interface ListDeps {
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  now: () => number;
}

/** Copy of BaseStorageHandler.desanitizeFilename (base-handler.ts:650), plus a raw-name fallback. */
export function desanitizeTitle(name: string): string {
  try {
    return decodeURIComponent(name)
      .replaceAll('~ttu-star~', '*')
      .replaceAll('~ttu-dend~', '.')
      .replaceAll('~ttu-spc~', ' ');
  } catch {
    return name;
  }
}

/** Copy of BaseStorageHandler.getProgressMetadata's lastBookmarkModified (base-handler.ts:721). */
function progressBookmarkModified(filename: string): number {
  const parts = filename.split('_').map((part) => part.replace(/\.json$/, ''));
  return +parts[3];
}

function greatest(files: string[], prefix: string): string | null {
  const matches = files.filter((f) => f.startsWith(prefix));
  return matches.length ? matches.reduce((a, b) => (b > a ? b : a)) : null;
}

interface ListTitle {
  name: string;
  files: string[];
  bytes: number | null;
}

export async function fetchListing(deps: ListDeps): Promise<FedoraListing> {
  const controller = new AbortController();
  const timer = deps.setTimeout(() => controller.abort(), LIST_TIMEOUT_MS);
  const init = { cache: 'no-store' as const, signal: controller.signal };
  try {
    const catalogRequest = deps
      .fetch('/library/catalog.json', init)
      .then(async (res) => {
        if (!res.ok) return [] as DroppedEntry[];
        const body = await res.json();
        return Array.isArray(body?.books) ? (body.books as DroppedEntry[]) : [];
      })
      .catch(() => [] as DroppedEntry[]);

    let titles: ListTitle[];
    try {
      const res = await deps.fetch('/api/list', init);
      if (!res.ok) throw new Error(`/api/list ${res.status}`);
      const body = await res.json();
      titles = body.titles;
      if (!Array.isArray(titles)) throw new Error('/api/list: bad shape');
    } catch (error) {
      throw new FedoraUnreachable(error instanceof Error ? error.message : String(error));
    }

    const uploaded: UploadedEntry[] = [];
    for (const t of titles) {
      const bookdataFile = greatest(t.files, 'bookdata_');
      if (!bookdataFile) continue;
      // Lexically greatest, matching the host's find_slot for slot=progress.
      const progressFile = greatest(t.files, 'progress_');
      const modified = progressFile ? progressBookmarkModified(progressFile) : 0;
      uploaded.push({
        folder: t.name,
        title: desanitizeTitle(t.name),
        bytes: t.bytes,
        bookdataFile,
        progressFile,
        statisticsFile: greatest(t.files, 'statistics_'),
        remoteBookmarkModified: Number.isFinite(modified) ? modified : 0
      });
    }
    return { uploaded, dropped: await catalogRequest, fetchedAt: deps.now() };
  } finally {
    deps.clearTimeout(timer);
  }
}

export function mergeLibrary(
  local: { id: number; title: string }[],
  listing: FedoraListing | null
): LibraryBook[] {
  const uploadedByTitle = new Map<string, UploadedEntry>();
  for (const u of listing?.uploaded ?? []) if (!uploadedByTitle.has(u.title)) uploadedByTitle.set(u.title, u);
  const taken = new Set<string>();
  const books: LibraryBook[] = local.map((l) => {
    taken.add(l.title);
    return {
      key: `local:${l.id}`,
      title: l.title,
      state: 'local',
      localId: l.id,
      uploaded: uploadedByTitle.get(l.title) ?? null
    };
  });
  for (const entry of listing?.uploaded ?? []) {
    if (taken.has(entry.title)) continue;
    taken.add(entry.title);
    books.push({ key: `fedora:${entry.title}`, title: entry.title, state: 'fedora', source: { kind: 'uploaded', entry } });
  }
  for (const entry of listing?.dropped ?? []) {
    if (taken.has(entry.title)) continue;
    taken.add(entry.title);
    books.push({ key: `fedora:${entry.title}`, title: entry.title, state: 'fedora', source: { kind: 'dropped', entry } });
  }
  return books;
}

/**
 * ttsu-host: fetch the Fedora dictionary catalog and download + verify one pack.
 *
 * Archives are immutable and addressed by digest (`/dictionaries/<sha256>.zip`). A download
 * buffers the whole compressed archive, checks its length and SHA-256 against the catalog
 * entry captured at tap time, and only then returns a Blob. Every failure is retryable;
 * a retry is a brand-new request from byte zero.
 */
import type { Pack } from './storage';
import { SERVER_NAME } from '../server-name.ts';

export const CATALOG_URL = '/dictionaries/catalog.json';
export const CATALOG_TIMEOUT_MS = 8_000;
export const ARCHIVE_IDLE_MS = 30_000;

export type DownloadPhase = 'downloading' | 'verifying';
export type FailureReason =
  | 'network'
  | 'timeout'
  | 'http'
  | 'invalid-catalog'
  | 'truncated'
  | 'oversize'
  | 'digest';

export class DownloadError extends Error {
  readonly reason: FailureReason;
  readonly status?: number;

  constructor(reason: FailureReason, message: string, status?: number) {
    super(message);
    this.name = 'DownloadError';
    this.reason = reason;
    this.status = status;
  }
}

export interface DownloadDeps {
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: any) => void;
}

const defaultDeps = (): DownloadDeps => ({
  fetch: (...args) => globalThis.fetch(...args),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id)
});

export const archiveUrl = (sha256: string) => `/dictionaries/${sha256}.zip`;

const SHA256 = /^[0-9a-f]{64}$/;
const STRING_FIELDS = [
  'id',
  'title',
  'sourceLanguage',
  'targetLanguage',
  'revision',
  'attribution'
] as const;

/** Validated copy of one catalog entry, or null. */
export function toPack(entry: unknown): Pack | null {
  if (!entry || typeof entry !== 'object') return null;
  const e = entry as Record<string, unknown>;
  for (const key of STRING_FIELDS) {
    if (typeof e[key] !== 'string' || !(e[key] as string).length) return null;
  }
  if (typeof e.sha256 !== 'string' || !SHA256.test(e.sha256)) return null;
  if (typeof e.bytes !== 'number' || !Number.isSafeInteger(e.bytes) || e.bytes <= 0) return null;
  return {
    id: e.id as string,
    title: e.title as string,
    sourceLanguage: e.sourceLanguage as string,
    targetLanguage: e.targetLanguage as string,
    revision: e.revision as string,
    bytes: e.bytes,
    sha256: e.sha256,
    attribution: e.attribution as string
  };
}

function networkError(error: unknown, timedOut: boolean): DownloadError {
  if (error instanceof DownloadError) return error;
  if (timedOut) return new DownloadError('timeout', `${SERVER_NAME} did not respond in time`);
  return new DownloadError('network', `Network error: ${(error as Error)?.message ?? error}`);
}

export async function fetchCatalog(deps: DownloadDeps = defaultDeps()): Promise<Pack[]> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = deps.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CATALOG_TIMEOUT_MS);
  try {
    const response = await deps.fetch(CATALOG_URL, {
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'same-origin'
    });
    if (response.status !== 200) {
      throw new DownloadError('http', `Catalog request failed (HTTP ${response.status})`, response.status);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (timedOut || controller.signal.aborted) throw error;
      throw new DownloadError('invalid-catalog', 'Catalog is not valid JSON');
    }
    const entries = (body as { packs?: unknown } | null)?.packs;
    if (!Array.isArray(entries)) throw new DownloadError('invalid-catalog', 'Catalog has no packs');
    const packs: Pack[] = [];
    const ids = new Set<string>();
    for (const entry of entries) {
      const pack = toPack(entry);
      if (!pack || ids.has(pack.id)) {
        throw new DownloadError('invalid-catalog', 'Catalog entry is invalid');
      }
      ids.add(pack.id);
      packs.push(pack);
    }
    return packs;
  } catch (error) {
    throw networkError(error, timedOut);
  } finally {
    deps.clearTimeout(timer);
  }
}

function hex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(data: BufferSource | Blob): Promise<string> {
  const buffer = data instanceof Blob ? await data.arrayBuffer() : data;
  return hex(await crypto.subtle.digest('SHA-256', buffer));
}

/**
 * GET `url` into memory under an idle timeout that is armed before `fetch` (so it covers the
 * wait for headers) and re-armed per chunk. With `expectedBytes` the length is enforced
 * ('oversize' / 'truncated'); with null the buffer grows freely. Resolves null on a 404 when
 * `allow404`. `onBytes(received)` fires per chunk. Every failure is a DownloadError.
 */
export async function fetchWithIdleTimeout(
  url: string,
  expectedBytes: number | null,
  onBytes: (received: number) => void,
  deps: DownloadDeps,
  opts: { allow404?: boolean } = {}
): Promise<Uint8Array<ArrayBuffer> | null> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: unknown;
  const armIdleTimer = () => {
    deps.clearTimeout(timer);
    timer = deps.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ARCHIVE_IDLE_MS);
  };

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    armIdleTimer(); // covers the wait for headers and the first byte
    const response = await deps.fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'same-origin'
    });
    if (opts.allow404 && response.status === 404) return null;
    if (response.status !== 200) {
      throw new DownloadError('http', `Download failed (HTTP ${response.status})`, response.status);
    }
    if (!response.body) throw new DownloadError('truncated', 'Download returned no data');

    let buffer = new Uint8Array(expectedBytes ?? 64 * 1024);
    let received = 0;
    reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armIdleTimer();
      if (expectedBytes !== null && received + value.byteLength > expectedBytes) {
        controller.abort();
        throw new DownloadError('oversize', 'Download is larger than expected');
      }
      if (received + value.byteLength > buffer.byteLength) {
        const grown = new Uint8Array(Math.max(buffer.byteLength * 2, received + value.byteLength));
        grown.set(buffer.subarray(0, received));
        buffer = grown;
      }
      buffer.set(value, received);
      received += value.byteLength;
      onBytes(received);
    }
    deps.clearTimeout(timer);
    if (expectedBytes !== null && received !== expectedBytes) {
      throw new DownloadError('truncated', `Download stopped at ${received} of ${expectedBytes} bytes`);
    }
    return buffer.subarray(0, received);
  } catch (error) {
    if (!controller.signal.aborted) controller.abort();
    throw networkError(error, timedOut);
  } finally {
    deps.clearTimeout(timer);
    reader?.cancel().catch(() => undefined);
  }
}

/**
 * Download the archive named by `pack` (captured now) and return verified bytes.
 * `onProgress(received, 'downloading')` per chunk, then `(bytes, 'verifying')` once all bytes arrived.
 */
export async function downloadPack(
  pack: Pack,
  onProgress: (received: number, phase: DownloadPhase) => void,
  deps: DownloadDeps = defaultDeps()
): Promise<Blob> {
  const captured = toPack(pack);
  if (!captured) throw new DownloadError('invalid-catalog', 'Dictionary entry is invalid');
  const { bytes, sha256 } = captured;

  const buffer = (await fetchWithIdleTimeout(
    archiveUrl(sha256),
    bytes,
    (received) => onProgress(received, 'downloading'),
    deps
  )) as Uint8Array<ArrayBuffer>;
  onProgress(bytes, 'verifying');
  if ((await sha256Hex(buffer)) !== sha256) {
    throw new DownloadError('digest', 'Downloaded file does not match its checksum');
  }
  return new Blob([buffer], { type: 'application/zip' });
}

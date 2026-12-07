/**
 * ttsu-host: Book Manager–scoped dictionary transfers.
 *
 * Created once by the Book Manager page so progress survives Books ⇄ Dictionaries switches.
 * Nothing is persisted: if the app dies mid-transfer, the row simply offers Download again.
 * Collaborators are injected so this module has no runtime imports (Node-testable as-is).
 */
import type { DownloadPhase } from './download';
import type { Pack } from './storage';
import { SERVER_NAME } from '../server-name.ts';

export type TransferPhase = DownloadPhase | 'saving';

export type Transfer =
  | { pack: Pack; update: boolean; phase: TransferPhase; received: number }
  | { pack: Pack; update: boolean; phase: 'failed'; message: string; quota: boolean };

export type TransferMap = Record<string, Transfer>;

export interface TransferDeps {
  downloadPack: (pack: Pack, onProgress: (received: number, phase: DownloadPhase) => void) => Promise<Blob>;
  savePack: (pack: Pack, blob: Blob) => Promise<void>;
  /** Best-effort `navigator.storage.persist()`; called synchronously on the user's tap. */
  requestPersist?: () => void;
  /** Called after a pack commits so the saved list can be re-read. */
  onSaved?: (pack: Pack) => void;
}

type Subscriber = (value: TransferMap) => void;

export const QUOTA_MESSAGE = "Couldn't save this dictionary. Free device storage and retry.";

export function failureMessage(error: unknown): { message: string; quota: boolean } {
  const e = error as { name?: string; reason?: string; status?: number; quota?: boolean } | null;
  if (e?.name === 'DictionaryStorageError') {
    return e.quota
      ? { message: QUOTA_MESSAGE, quota: true }
      : { message: "Couldn't save this dictionary.", quota: false };
  }
  switch (e?.reason) {
    case 'timeout':
      return { message: `${SERVER_NAME} stopped responding.`, quota: false };
    case 'network':
      return { message: 'Connection lost.', quota: false };
    case 'http':
      return { message: `${SERVER_NAME} refused the download (HTTP ${e.status}).`, quota: false };
    case 'truncated':
      return { message: 'Download was interrupted.', quota: false };
    case 'oversize':
    case 'digest':
      return { message: 'Downloaded file failed verification.', quota: false };
    case 'invalid-catalog':
      return { message: 'The catalog entry is invalid.', quota: false };
    default:
      return { message: 'Download failed.', quota: false };
  }
}

export function createTransfers(deps: TransferDeps) {
  let state: TransferMap = {};
  const subscribers = new Set<Subscriber>();
  const active = new Map<string, Promise<boolean>>();

  const set = (id: string, transfer: Transfer | undefined) => {
    const next = { ...state };
    if (transfer) next[id] = transfer;
    else delete next[id];
    state = next;
    subscribers.forEach((fn) => fn(state));
  };

  return {
    subscribe(fn: Subscriber) {
      subscribers.add(fn);
      fn(state);
      return () => subscribers.delete(fn);
    },

    /**
     * Download, verify and save `pack`. A second call while one is running for the same ID
     * returns the running operation. Resolves true once saved, false on failure (state holds why).
     */
    start(pack: Pack, update: boolean): Promise<boolean> {
      const running = active.get(pack.id);
      if (running) return running;
      const captured: Pack = { ...pack };
      try {
        deps.requestPersist?.();
      } catch {
        // best effort
      }
      set(captured.id, { pack: captured, update, phase: 'downloading', received: 0 });
      const op = (async () => {
        try {
          const blob = await deps.downloadPack(captured, (received, phase) =>
            set(captured.id, { pack: captured, update, phase, received })
          );
          set(captured.id, { pack: captured, update, phase: 'saving', received: captured.bytes });
          await deps.savePack(captured, blob);
          set(captured.id, undefined);
          deps.onSaved?.(captured);
          return true;
        } catch (error) {
          set(captured.id, { pack: captured, update, phase: 'failed', ...failureMessage(error) });
          return false;
        } finally {
          active.delete(captured.id);
        }
      })();
      active.set(captured.id, op);
      return op;
    }
  };
}

export type Transfers = ReturnType<typeof createTransfers>;

// Lookup recording: an IndexedDB outbox flushed to the host as NDJSON.
import { openDB } from 'idb';
import type { IDBPDatabase } from 'idb';

export interface LookupEvent {
	id: string;
	at: string;
	book: string;
	sentence: string;
	surface: string;
	expression: string;
	reading: string;
	reasons: string[];
	dictionaries: { id: string; revision: string; sequence: number | null }[];
	frequency: number | null;
}

const DB_NAME = 'ttsu-lookups';
const STORE = 'outbox';
const OUTBOX_CAP = 5000;
const BATCH_EVENTS = 200;
const BATCH_BYTES = 512 * 1024;
const FLUSH_TIMEOUT_MS = 8000;
const ENDPOINT = '/api/lookups';
const MAX_LINE_BYTES = 8192; // the server rejects a batch containing a longer line

const encoder = new TextEncoder();
let dbPromise: Promise<IDBPDatabase> | undefined;

function db(): Promise<IDBPDatabase> {
	dbPromise ??= openDB(DB_NAME, 1, {
		upgrade(d) {
			d.createObjectStore(STORE, { autoIncrement: true });
		},
		terminated() {
			// iOS Safari may drop the connection; reopen on next use.
			dbPromise = undefined;
		}
	});
	dbPromise.catch(() => {
		dbPromise = undefined;
	});
	return dbPromise;
}

const lineBytes = (e: LookupEvent) => encoder.encode(JSON.stringify(e) + '\n').length;

/** Truncates `sentence` (by code points) until the event's line fits; undefined if it never will. */
function fitLine(e: LookupEvent): LookupEvent | undefined {
	if (lineBytes(e) <= MAX_LINE_BYTES) return e;
	const points = Array.from(e.sentence);
	const make = (n: number) => ({ ...e, sentence: points.slice(0, n).join('') });
	if (lineBytes(make(0)) > MAX_LINE_BYTES) return undefined;
	let lo = 0;
	let hi = points.length;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (lineBytes(make(mid)) <= MAX_LINE_BYTES) lo = mid;
		else hi = mid - 1;
	}
	return make(lo);
}

export async function recordLookup(e: Omit<LookupEvent, 'id' | 'at'>): Promise<void> {
	try {
		const event = fitLine({ ...e, id: crypto.randomUUID(), at: new Date().toISOString() });
		if (!event) return;
		const tx = (await db()).transaction(STORE, 'readwrite');
		const store = tx.objectStore(STORE);
		await store.add(event);
		let excess = (await store.count()) - OUTBOX_CAP;
		let cursor = excess > 0 ? await store.openCursor() : null;
		while (cursor && excess-- > 0) {
			await cursor.delete();
			cursor = await cursor.continue();
		}
		await tx.done;
	} catch {
		// Recording must never affect the sheet.
		dbPromise = undefined;
	}
}

/** Sends one batch (oldest first); resolves true when the outbox may have more to send. */
async function sendBatch(doFetch: typeof fetch, timeoutMs: number): Promise<boolean> {
	const d = await db();
	const keys: IDBValidKey[] = [];
	const lines: string[] = [];
	let bytes = 0;
	const tx = d.transaction(STORE, 'readonly');
	let cursor = await tx.objectStore(STORE).openCursor();
	while (cursor && keys.length < BATCH_EVENTS) {
		const line = JSON.stringify(cursor.value) + '\n';
		const size = encoder.encode(line).length;
		if (keys.length > 0 && bytes + size > BATCH_BYTES) break;
		keys.push(cursor.key);
		lines.push(line);
		bytes += size;
		cursor = await cursor.continue();
	}
	await tx.done;
	if (keys.length === 0) return false;

	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new Error('lookup flush timed out'));
		}, timeoutMs);
	});
	try {
		const response = await Promise.race([
			doFetch(ENDPOINT, {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-ndjson' },
				body: lines.join(''),
				credentials: 'same-origin',
				signal: controller.signal
			}),
			timeout
		]);
		if (response.status !== 200) return false;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
	const del = d.transaction(STORE, 'readwrite');
	for (const key of keys) del.store.delete(key);
	await del.done;
	return true;
}

let running: Promise<void> | undefined;
let runAgain = false;

export function flushLookups(
	deps: { fetch?: typeof fetch; timeoutMs?: number; onDrained?: () => void | Promise<void> } = {}
): Promise<void> {
	if (running) {
		runAgain = true;
		return running;
	}
	const doFetch = deps.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
	const timeoutMs = deps.timeoutMs ?? FLUSH_TIMEOUT_MS;
	running = (async () => {
		try {
			do {
				runAgain = false;
				while (await sendBatch(doFetch, timeoutMs)) {
					// keep going until the outbox is empty or a request fails
				}
				await deps.onDrained?.(); // test hook: the window between "empty" and `running` clearing
			} while (runAgain);
		} catch {
			dbPromise = undefined; // never throws
		} finally {
			running = undefined;
		}
	})();
	return running;
}

export function startLookupFlushTriggers(): () => void {
	const run = () => void flushLookups();
	const onVisible = () => {
		if (document.visibilityState === 'visible') run();
	};
	window.addEventListener('online', run);
	document.addEventListener('visibilitychange', onVisible);
	return () => {
		window.removeEventListener('online', run);
		document.removeEventListener('visibilitychange', onVisible);
	};
}

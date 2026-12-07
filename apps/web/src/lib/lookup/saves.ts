// Saved words store, IndexedDB outbox, NDJSON line fitting and sync loop.
import { openDB } from 'idb';
import type { IDBPDatabase } from 'idb';
import { writable } from 'svelte/store';
import type { Readable } from 'svelte/store';
import type { Headword } from './entry.ts';
import { glossFor } from './gloss.ts';

export interface SaveContext {
	book: string;
	sentence: string;
	surface: string;
}

export interface SaveLine {
	id: string;
	at: string;
	op: 'save' | 'unsave' | 'seen';
	expression: string;
	reading: string;
	surface?: string;
	sentence?: string;
	book?: string;
	dictionaries?: { id: string; revision: string; sequence: number | null }[];
	gloss?: { dictionary: string; text: string }[];
	frequency?: number | null;
}

export interface SavedWord {
	expression: string;
	reading: string;
	at: string;
}

export interface SyncSavesOpts {
	catchUp?: boolean | 'throttled';
	fetch?: typeof fetch;
	timeoutMs?: number;
	now?: () => number;
}

type CatchUp = false | 'throttled' | true;
type BatchResult = 'more' | 'empty' | 'failed';

export const SEEN_CAP = 2000;

const DB_NAME = 'ttsu-saves';
const OUTBOX_STORE = 'outbox';
const SAVED_STORE = 'saved';
const MAX_LINE_BYTES = 8192;
const ENDPOINT = '/api/saves';
const BATCH_LINES = 200;
const BATCH_BYTES = 512 * 1024;
const SYNC_TIMEOUT_MS = 8000;
const THROTTLE_MS = 30_000;

const encoder = new TextEncoder();

export const saveKey = (expression: string, reading: string): string =>
	expression + '\u0000' + reading;

let savedMap = new Map<string, SavedWord>();
let savedVersion = 0;
const savedStore = writable<Map<string, SavedWord>>(new Map());
export const savedWords: Readable<Map<string, SavedWord>> = { subscribe: savedStore.subscribe };

let dbPromise: Promise<IDBPDatabase> | undefined;
let currentDb: IDBPDatabase | undefined;
let loadPromise: Promise<void> | undefined;
let syncRunning: Promise<void> | undefined;
let runAgain = false;
let pendingCatchUp: CatchUp = false;
let pendingFetch: typeof fetch | undefined;
let pendingTimeoutMs: number | undefined;
let pendingNow: (() => number) | undefined;
let lastCatchUpAt: number | undefined;
let defaultFetch: typeof fetch | undefined;
let persistRequested = false;
let autoSync = true;
const keyQueues = new Map<string, Promise<void>>();

function resetDbHandle(stale?: IDBPDatabase): void {
	if (stale !== undefined && currentDb !== stale) return;
	const d = currentDb;
	dbPromise = undefined;
	currentDb = undefined;
	d?.close();
}

function db(): Promise<IDBPDatabase> {
	if (!dbPromise) {
		const p: Promise<IDBPDatabase> = openDB(DB_NAME, 1, {
			upgrade(d) {
				const outbox = d.createObjectStore(OUTBOX_STORE, { autoIncrement: true });
				outbox.createIndex('op', 'op');
				d.createObjectStore(SAVED_STORE, { keyPath: 'key' });
			},
			blocking(_cur, _blocked, event) {
				(event.target as IDBDatabase | null)?.close();
				if (dbPromise === p) resetDbHandle();
			},
			terminated() {
				// iOS Safari may drop the connection; reopen on next use.
				if (dbPromise === p) resetDbHandle();
			}
		}).then(
			(d) => {
				if (dbPromise === p) currentDb = d;
				return d;
			},
			(err) => {
				if (dbPromise === p) resetDbHandle();
				throw err;
			}
		);
		dbPromise = p;
	}
	return dbPromise;
}

const lineBytes = (line: SaveLine): number => encoder.encode(JSON.stringify(line) + '\n').length;

function trimField(
	cur: SaveLine,
	text: string,
	apply: (base: SaveLine, trimmed: string) => SaveLine
): SaveLine {
	const points = Array.from(text);
	const at = (n: number) => apply(cur, points.slice(0, n).join(''));
	if (lineBytes(at(0)) > MAX_LINE_BYTES) return at(0);
	let lo = 0;
	let hi = points.length;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (lineBytes(at(mid)) <= MAX_LINE_BYTES) lo = mid;
		else hi = mid - 1;
	}
	return at(lo);
}

/**
 * Trims a save/unsave/seen line to <= 8,192 UTF-8 bytes (newline included), cutting on code points:
 * 1. longest gloss text by UTF-8 bytes, repeatedly until it fits or all are empty;
 * 2. sentence;
 * 3. book;
 * 4. drop gloss and dictionaries (keeping sentence/book, trimmed only if still over the limit).
 */
export function fitSaveLine(line: SaveLine): SaveLine {
	if (lineBytes(line) <= MAX_LINE_BYTES) return line;
	let cur: SaveLine = line.gloss ? { ...line, gloss: line.gloss.map((g) => ({ ...g })) } : { ...line };

	// Step 1: trim longest gloss text by UTF-8 bytes until it fits or all gloss texts are empty.
	while (cur.gloss && cur.gloss.length > 0 && lineBytes(cur) > MAX_LINE_BYTES) {
		const gloss = cur.gloss;
		let bestIdx = -1;
		let bestBytes = 0;
		for (let i = 0; i < gloss.length; i++) {
			const b = encoder.encode(gloss[i].text).length;
			if (b > bestBytes) {
				bestBytes = b;
				bestIdx = i;
			}
		}
		if (bestIdx < 0 || bestBytes === 0) break;
		const idx = bestIdx;
		cur = trimField(cur, gloss[idx].text, (base, trimmed) => ({
			...base,
			gloss: gloss.map((g, i) => (i === idx ? { ...g, text: trimmed } : g))
		}));
	}

	// Step 2: trim sentence.
	if (lineBytes(cur) > MAX_LINE_BYTES && cur.sentence) {
		cur = trimField(cur, cur.sentence, (base, trimmed) => ({ ...base, sentence: trimmed }));
	}

	// Step 3: trim book.
	if (lineBytes(cur) > MAX_LINE_BYTES && cur.book) {
		cur = trimField(cur, cur.book, (base, trimmed) => ({ ...base, book: trimmed }));
	}

	// Step 4: drop gloss and dictionaries, preserving original sentence/book if they now fit.
	if (lineBytes(cur) > MAX_LINE_BYTES && ('gloss' in line || 'dictionaries' in line)) {
		const { gloss: _g, dictionaries: _d, ...stripped } = line;
		cur = stripped;
		if (lineBytes(cur) > MAX_LINE_BYTES && cur.sentence) {
			cur = trimField(cur, cur.sentence, (base, trimmed) => ({ ...base, sentence: trimmed }));
		}
		if (lineBytes(cur) > MAX_LINE_BYTES && cur.book) {
			cur = trimField(cur, cur.book, (base, trimmed) => ({ ...base, book: trimmed }));
		}
	}

	return cur;
}

function triggerSync(): void {
	if (!autoSync) return;
	void syncSaves();
}

function mergeCatchUp(a: CatchUp, b: CatchUp): CatchUp {
	if (a === true || b === true) return true;
	if (a === 'throttled' || b === 'throttled') return 'throttled';
	return false;
}

function resolveFetch(override?: typeof fetch): typeof fetch {
	if (override) return override;
	if (defaultFetch) return defaultFetch;
	return (...args: Parameters<typeof fetch>) => globalThis.fetch(...args);
}

async function fetchWithTimeout<T>(
	timeoutMs: number,
	run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new Error('saves sync timed out'));
		}, timeoutMs);
	});
	try {
		return await Promise.race([run(controller.signal), timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** Sends one NDJSON batch (oldest first); returns 'more', 'empty', or 'failed'. */
async function sendBatch(doFetch: typeof fetch, timeoutMs: number): Promise<BatchResult> {
	const readDb = await db();
	const keys: IDBValidKey[] = [];
	const lines: string[] = [];
	let bytes = 0;
	try {
		const tx = readDb.transaction(OUTBOX_STORE, 'readonly');
		let cursor = await tx.objectStore(OUTBOX_STORE).openCursor();
		while (cursor && keys.length < BATCH_LINES) {
			const line = JSON.stringify(cursor.value) + '\n';
			const size = encoder.encode(line).length;
			if (keys.length > 0 && bytes + size > BATCH_BYTES) break;
			keys.push(cursor.key);
			lines.push(line);
			bytes += size;
			cursor = await cursor.continue();
		}
		await tx.done;
	} catch (err) {
		resetDbHandle(readDb);
		throw err;
	}
	if (keys.length === 0) return 'empty';

	try {
		const response = await fetchWithTimeout(timeoutMs, (signal) =>
			doFetch(ENDPOINT, {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-ndjson' },
				body: lines.join(''),
				credentials: 'same-origin',
				signal
			})
		);
		if (response.status !== 200) return 'failed';
	} catch {
		return 'failed';
	}

	// Open the delete transaction on a fresh handle (the pre-POST handle may have been
	// closed or replaced while the request was in flight) and retry once if stale.
	for (let attempt = 0; attempt < 2; attempt++) {
		const delDb = await db();
		try {
			const del = delDb.transaction(OUTBOX_STORE, 'readwrite');
			for (const key of keys) del.store.delete(key);
			await del.done;
			return 'more';
		} catch (err) {
			resetDbHandle(delDb);
			if (attempt === 1) throw err;
		}
	}
	return 'more';
}

function parseSavedResponse(body: unknown): SavedWord[] | null {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
	const saved = (body as { saved?: unknown }).saved;
	if (!Array.isArray(saved)) return null;
	const out: SavedWord[] = [];
	for (const item of saved) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
		const { expression, reading, at } = item as Record<string, unknown>;
		if (typeof expression !== 'string' || typeof reading !== 'string' || typeof at !== 'string') {
			return null;
		}
		out.push({ expression, reading, at });
	}
	return out;
}

/** Rebuilds `saved` in one transaction: clear, put server set, replay outbox save/unsave in order. */
export async function rebuildSaved(server: SavedWord[]): Promise<void> {
	const d = await db();
	try {
		const tx = d.transaction([OUTBOX_STORE, SAVED_STORE], 'readwrite');
		const outbox = tx.objectStore(OUTBOX_STORE);
		const saved = tx.objectStore(SAVED_STORE);

		const next = new Map<string, SavedWord>();
		await saved.clear();
		for (const item of server) {
			const word: SavedWord = {
				expression: item.expression,
				reading: item.reading,
				at: item.at
			};
			const key = saveKey(word.expression, word.reading);
			await saved.put({ key, ...word });
			next.set(key, word);
		}

		let cursor = await outbox.openCursor();
		while (cursor) {
			const line = cursor.value as SaveLine;
			if (line.op === 'save') {
				const word: SavedWord = {
					expression: line.expression,
					reading: line.reading,
					at: line.at
				};
				const key = saveKey(word.expression, word.reading);
				await saved.put({ key, ...word });
				next.set(key, word);
			} else if (line.op === 'unsave') {
				const key = saveKey(line.expression, line.reading);
				await saved.delete(key);
				next.delete(key);
			}
			cursor = await cursor.continue();
		}

		await tx.done;
		savedVersion++;
		savedMap = next;
		savedStore.set(new Map(savedMap));
	} catch (err) {
		resetDbHandle(d);
		throw err;
	}
}

function isCatchUpDue(catchUp: CatchUp, now: () => number): boolean {
	if (catchUp === true) return true;
	if (catchUp === 'throttled') {
		return lastCatchUpAt === undefined || now() - lastCatchUpAt >= THROTTLE_MS;
	}
	return false;
}

async function runCatchUp(
	doFetch: typeof fetch,
	timeoutMs: number,
	now: () => number
): Promise<void> {
	let server: SavedWord[] | null = null;
	try {
		server = await fetchWithTimeout(timeoutMs, async (signal) => {
			const response = await doFetch(ENDPOINT, {
				method: 'GET',
				credentials: 'same-origin',
				cache: 'no-store',
				signal
			});
			if (response.status !== 200) return null;
			return parseSavedResponse(await response.json());
		});
	} catch {
		return;
	}
	if (!server) return;
	await rebuildSaved(server);
	lastCatchUpAt = now();
}

/**
 * Single-flight sync loop: flushes outbox to Fedora, then optionally catches up from GET /api/saves.
 * On a DB error (e.g. an idle handle closed by iOS Safari without `terminated`), retries the current
 * iteration once on a fresh handle. If the retry also fails, bails out while preserving any
 * unfulfilled `catchUp` in `pendingCatchUp` so the next `syncSaves` trigger honours it.
 */
export function syncSaves(opts: SyncSavesOpts = {}): Promise<void> {
	if (syncRunning) {
		runAgain = true;
		pendingCatchUp = mergeCatchUp(pendingCatchUp, opts.catchUp ?? false);
		if (opts.fetch) pendingFetch = opts.fetch;
		if (opts.timeoutMs !== undefined) pendingTimeoutMs = opts.timeoutMs;
		if (opts.now) pendingNow = opts.now;
		return syncRunning;
	}

	syncRunning = (async () => {
		let catchUp: CatchUp = mergeCatchUp(pendingCatchUp, opts.catchUp ?? false);
		let doFetch = resolveFetch(opts.fetch);
		let timeoutMs = opts.timeoutMs ?? SYNC_TIMEOUT_MS;
		let now = opts.now ?? Date.now;
		let dbRetried = false;
		try {
			for (;;) {
				runAgain = false;
				pendingCatchUp = false;
				pendingFetch = undefined;
				pendingTimeoutMs = undefined;
				pendingNow = undefined;

				try {
					let status: BatchResult;
					do {
						status = await sendBatch(doFetch, timeoutMs);
					} while (status === 'more');

					if (status === 'empty' && isCatchUpDue(catchUp, now)) {
						await runCatchUp(doFetch, timeoutMs, now);
					}
					dbRetried = false;
				} catch {
					if (!dbRetried) {
						dbRetried = true;
						catchUp = mergeCatchUp(catchUp, pendingCatchUp);
						if (pendingFetch) doFetch = pendingFetch;
						if (pendingTimeoutMs !== undefined) timeoutMs = pendingTimeoutMs;
						if (pendingNow) now = pendingNow;
						continue;
					}
					pendingCatchUp = mergeCatchUp(catchUp, pendingCatchUp);
					break;
				}

				if (!runAgain) break;
				catchUp = pendingCatchUp;
				if (pendingFetch) doFetch = pendingFetch;
				if (pendingTimeoutMs !== undefined) timeoutMs = pendingTimeoutMs;
				if (pendingNow) now = pendingNow;
			}
		} finally {
			syncRunning = undefined;
			runAgain = false;
			pendingFetch = undefined;
			pendingTimeoutMs = undefined;
			pendingNow = undefined;
		}
	})();
	return syncRunning;
}

/** Starts save-sync triggers: runs an initial catch-up sync, then syncs on `online` and visible. */
export function startSaveSyncTriggers(): () => void {
	const onOnline = () => void syncSaves({ catchUp: true });
	const onVisible = () => {
		if (document.visibilityState === 'visible') void syncSaves({ catchUp: 'throttled' });
	};
	window.addEventListener('online', onOnline);
	document.addEventListener('visibilitychange', onVisible);
	void syncSaves({ catchUp: true });
	return () => {
		window.removeEventListener('online', onOnline);
		document.removeEventListener('visibilitychange', onVisible);
	};
}

/** Loads the saved word set from IndexedDB once; repeat calls share the promise. */
export function loadSaved(): Promise<void> {
	if (loadPromise) return loadPromise;
	const version = savedVersion;
	let d: IDBPDatabase | undefined;
	const p = (async () => {
		d = await db();
		const rows = (await d.getAll(SAVED_STORE)) as (SavedWord & { key: string })[];
		if (savedVersion !== version) return;
		const next = new Map<string, SavedWord>();
		for (const r of rows) {
			next.set(r.key, { expression: r.expression, reading: r.reading, at: r.at });
		}
		savedMap = next;
		savedStore.set(new Map(savedMap));
	})().catch((err) => {
		if (loadPromise === p) loadPromise = undefined;
		if (d) resetDbHandle(d);
		throw err;
	});
	loadPromise = p;
	return p;
}

async function commitToggle(
	h: Headword,
	key: string,
	ctx: SaveContext
): Promise<{ saved: boolean; word?: SavedWord }> {
	const d = await db();
	try {
		const tx = d.transaction([OUTBOX_STORE, SAVED_STORE], 'readwrite');
		const outbox = tx.objectStore(OUTBOX_STORE);
		const saved = tx.objectStore(SAVED_STORE);
		const existing = await saved.get(key);
		const at = new Date().toISOString();

		if (!existing) {
			const line = fitSaveLine({
				id: crypto.randomUUID(),
				at,
				op: 'save',
				expression: h.expression,
				reading: h.reading,
				surface: ctx.surface,
				sentence: ctx.sentence,
				book: ctx.book,
				dictionaries: h.blocks.map((b) => ({
					id: b.packId,
					revision: b.revision,
					sequence: b.records[0]?.[6] ?? null
				})),
				gloss: glossFor(h),
				frequency: h.frequency?.value ?? null
			});
			const word: SavedWord = { expression: h.expression, reading: h.reading, at };
			await saved.put({ key, ...word });
			await outbox.add(line);
			await tx.done;
			return { saved: true, word };
		}

		const line = fitSaveLine({
			id: crypto.randomUUID(),
			at,
			op: 'unsave',
			expression: h.expression,
			reading: h.reading
		});
		await saved.delete(key);
		await outbox.add(line);
		await tx.done;
		return { saved: false };
	} catch (err) {
		resetDbHandle(d);
		throw err;
	}
}

async function runToggle(h: Headword, key: string, ctx: SaveContext): Promise<boolean> {
	try {
		await loadSaved();
	} catch {
		return savedMap.has(key);
	}

	let outcome: { saved: boolean; word?: SavedWord } | undefined;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			outcome = await commitToggle(h, key, ctx);
			break;
		} catch {
			// commitToggle (or db()) already reset its own stale handle.
		}
	}
	if (!outcome) return savedMap.has(key);

	if (outcome.saved && outcome.word) {
		savedMap.set(key, outcome.word);
		if (!persistRequested) {
			persistRequested = true;
			void Promise.resolve(globalThis.navigator?.storage?.persist?.()).catch(() => undefined);
		}
	} else {
		savedMap.delete(key);
	}
	savedVersion++;
	savedStore.set(new Map(savedMap));
	triggerSync();
	return outcome.saved;
}

/** Toggles saved state for `h` in one transaction; serialized per key; retries once on db failure. */
export function toggleSave(h: Headword, ctx: SaveContext): Promise<boolean> {
	const key = saveKey(h.expression, h.reading);
	const prev = keyQueues.get(key) ?? Promise.resolve();
	const task = prev.then(() => runToggle(h, key, ctx));
	const tail = task.then(
		() => undefined,
		() => undefined
	);
	keyQueues.set(key, tail);
	tail.finally(() => {
		if (keyQueues.get(key) === tail) keyQueues.delete(key);
	});
	return task;
}

async function commitSeen(lines: SaveLine[]): Promise<void> {
	const d = await db();
	try {
		const tx = d.transaction(OUTBOX_STORE, 'readwrite');
		const store = tx.objectStore(OUTBOX_STORE);
		for (const line of lines) {
			await store.add(line);
		}
		const opIndex = store.index('op');
		let excess = (await opIndex.count('seen')) - SEEN_CAP;
		if (excess > 0) {
			let cursor = await opIndex.openCursor('seen');
			while (cursor && excess-- > 0) {
				await cursor.delete();
				cursor = await cursor.continue();
			}
		}
		await tx.done;
	} catch (err) {
		resetDbHandle(d);
		throw err;
	}
}

/** Records a `seen` line for each currently saved headword in `heads`. */
export async function recordSeen(heads: Headword[], ctx: SaveContext): Promise<void> {
	try {
		await loadSaved();
	} catch {
		return;
	}
	const matched = heads.filter((h) => savedMap.has(saveKey(h.expression, h.reading)));
	if (matched.length === 0) return;

	const at = new Date().toISOString();
	const lines = matched.map((h) =>
		fitSaveLine({
			id: crypto.randomUUID(),
			at,
			op: 'seen',
			expression: h.expression,
			reading: h.reading,
			surface: ctx.surface,
			sentence: ctx.sentence,
			book: ctx.book
		})
	);

	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			await commitSeen(lines);
			triggerSync();
			return;
		} catch {
			// commitSeen (or db()) already reset its own stale handle.
		}
	}
}

export function _setAutoSyncForTests(enabled: boolean): void {
	autoSync = enabled;
}

export function _setDefaultFetchForTests(fn: typeof fetch | undefined): void {
	defaultFetch = fn;
}

export function _closeDbForTests(): void {
	currentDb?.close();
}

export async function _resetForTests(): Promise<void> {
	if (syncRunning) await syncRunning;
	runAgain = false;
	pendingCatchUp = false;
	pendingFetch = undefined;
	pendingTimeoutMs = undefined;
	pendingNow = undefined;
	loadPromise = undefined;
	lastCatchUpAt = undefined;
	defaultFetch = undefined;
	persistRequested = false;
	savedVersion = 0;
	keyQueues.clear();
	savedMap = new Map();
	savedStore.set(new Map());
	const p = dbPromise;
	resetDbHandle();
	if (p) {
		try {
			(await p).close();
		} catch {
			// ignore open error during reset
		}
	}
}

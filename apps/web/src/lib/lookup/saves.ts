// Saved words store, IndexedDB outbox and NDJSON line fitting.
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

export const SEEN_CAP = 2000;

const DB_NAME = 'ttsu-saves';
const OUTBOX_STORE = 'outbox';
const SAVED_STORE = 'saved';
const MAX_LINE_BYTES = 8192;

const encoder = new TextEncoder();

export const saveKey = (expression: string, reading: string): string =>
	expression + '\u0000' + reading;

let savedMap = new Map<string, SavedWord>();
const savedStore = writable<Map<string, SavedWord>>(new Map());
export const savedWords: Readable<Map<string, SavedWord>> = { subscribe: savedStore.subscribe };

let dbPromise: Promise<IDBPDatabase> | undefined;
let currentDb: IDBPDatabase | undefined;
let loadPromise: Promise<void> | undefined;
let syncRunning: Promise<void> | undefined;
let lastCatchUpAt = 0;
let persistRequested = false;
let autoSync = true;
let syncObserver: (() => void) | undefined;
const keyQueues = new Map<string, Promise<void>>();

function resetDbHandle(): void {
	dbPromise = undefined;
	currentDb = undefined;
}

function db(): Promise<IDBPDatabase> {
	if (!dbPromise) {
		const p = openDB(DB_NAME, 1, {
			upgrade(d) {
				const outbox = d.createObjectStore(OUTBOX_STORE, { autoIncrement: true });
				outbox.createIndex('op', 'op');
				d.createObjectStore(SAVED_STORE, { keyPath: 'key' });
			},
			blocking(_cur, _blocked, event) {
				(event.target as IDBDatabase | null)?.close();
				currentDb?.close();
				resetDbHandle();
			},
			terminated() {
				// iOS Safari may drop the connection; reopen on next use.
				resetDbHandle();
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
	syncObserver?.();
	void syncSaves();
}

export async function syncSaves(
	_opts?: { catchUp?: boolean | 'throttled'; fetch?: typeof fetch; timeoutMs?: number; now?: () => number }
): Promise<void> {
	// Stub in Task 3; Task 4 fills in flush + catch-up.
	void lastCatchUpAt;
}

/** Loads the saved word set from IndexedDB once; repeat calls share the promise. */
export function loadSaved(): Promise<void> {
	if (loadPromise) return loadPromise;
	let failed = false;
	let p: Promise<void> | undefined;
	p = (async () => {
		try {
			const d = await db();
			const rows = (await d.getAll(SAVED_STORE)) as (SavedWord & { key: string })[];
			const next = new Map<string, SavedWord>();
			for (const r of rows) {
				next.set(r.key, { expression: r.expression, reading: r.reading, at: r.at });
			}
			savedMap = next;
			savedStore.set(new Map(savedMap));
		} catch (err) {
			failed = true;
			if (p && loadPromise === p) loadPromise = undefined;
			resetDbHandle();
			throw err;
		}
	})();
	if (!failed) loadPromise = p;
	return p;
}

async function commitToggle(
	h: Headword,
	key: string,
	ctx: SaveContext
): Promise<{ saved: boolean; word?: SavedWord }> {
	const d = await db();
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
			resetDbHandle();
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
			resetDbHandle();
		}
	}
}

export function _setAutoSyncForTests(enabled: boolean): void {
	autoSync = enabled;
}

export function _setSyncObserverForTests(fn: (() => void) | undefined): void {
	syncObserver = fn;
}

export function _closeDbForTests(): void {
	currentDb?.close();
}

export async function _resetForTests(): Promise<void> {
	if (syncRunning) await syncRunning;
	loadPromise = undefined;
	lastCatchUpAt = 0;
	persistRequested = false;
	syncObserver = undefined;
	keyQueues.clear();
	savedMap = new Map();
	savedStore.set(new Map());
	const p = dbPromise;
	const d = currentDb;
	resetDbHandle();
	d?.close();
	if (p) {
		try {
			(await p).close();
		} catch {
			// ignore open error during reset
		}
	}
}

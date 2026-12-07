import {
	enqueue,
	foldRow,
	init,
	patchLiveRecords,
	setLiveSnapshot,
	transaction,
	withDbRetry,
	type SyncTransaction
} from './store.ts';
import { foldEntries } from './fold.ts';
import { normalizeAt, type FoldedRecord, type LogEntry, type StoredLogEntry } from './types.ts';

type Pull = boolean | 'throttled';
export interface SyncOpts {
	pull?: Pull;
	fetch?: typeof fetch;
	timeoutMs?: number;
	now?: () => number;
}
const endpoint = '/api/log';
const allStores = ['outbox', 'log', 'records', 'meta'];
let running: Promise<void> | undefined;
let queued: SyncOpts | undefined;
let pendingPull: Pull = false;
let lastPullAt: number | undefined;
let defaultFetch: typeof fetch | undefined;

async function request<T>(
	opts: SyncOpts,
	url: string,
	init: RequestInit,
	read: (r: Response) => Promise<T>
) {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				controller.abort();
				reject(new Error('Sync timed out'));
			}, opts.timeoutMs ?? 8000);
		});
		return await Promise.race([
			timeout,
			(opts.fetch ?? defaultFetch ?? globalThis.fetch)(url, {
				...init,
				credentials: 'same-origin',
				cache: 'no-store',
				signal: controller.signal
			}).then(read)
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function push(opts: SyncOpts) {
	let sent = false;
	for (;;) {
		const batch = await withDbRetry(async (db) => {
			const tx = db.transaction('outbox');
			let cursor = await tx.store.openCursor();
			const rows: { key: IDBValidKey; entry: LogEntry; line: string }[] = [];
			let bytes = 0;
			while (cursor && rows.length < 200) {
				const line = JSON.stringify(cursor.value) + '\n';
				const size = new TextEncoder().encode(line).length;
				if (rows.length && bytes + size > 512 * 1024) break;
				rows.push({ key: cursor.key, entry: cursor.value, line });
				bytes += size;
				cursor = await cursor.continue();
			}
			await tx.done;
			return rows;
		});
		if (!batch.length) return sent;
		await request(
			opts,
			endpoint,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/x-ndjson' },
				body: batch.map((r) => r.line).join('')
			},
			async (response) => {
				if (response.status !== 200 || !Number.isSafeInteger((await response.json()).last))
					throw new Error('Invalid log acknowledgment');
			}
		);
		await withDbRetry((db) =>
			transaction(db, ['outbox', 'meta'], async (tx) => {
				const box = tx.objectStore('outbox');
				for (const { key, entry } of batch) {
					if ((await box.getKey(key)) === undefined) continue;
					// A restore may happen after the POST but before we receive its sequenced echo.
					await tx.objectStore('meta').put(entry, ['awaitingEcho', entry.id]);
					await box.delete(key);
				}
			})
		);
		sent = true;
	}
}

async function cursorIn(meta: { get(key: string): Promise<any> }) {
	return {
		seq: Number((await meta.get('cursor')) ?? 0),
		id: String((await meta.get('cursorId')) ?? '')
	};
}
type Cursor = Awaited<ReturnType<typeof cursorIn>>;
const matches = (a: Cursor, b: Cursor) => a.seq === b.seq && a.id === b.id;
const echoKeys = () => IDBKeyRange.bound(['awaitingEcho'], ['awaitingEcho', []]);

async function rebuild(tx: SyncTransaction): Promise<FoldedRecord[]> {
	const records = tx.objectStore('records');
	const entries: LogEntry[] = [
		...(await tx.objectStore('log').getAll()),
		...(await tx.objectStore('meta').getAll(echoKeys())),
		...(await tx.objectStore('outbox').getAll())
	];
	await records.clear();
	const rows = Array.from(foldEntries(entries).values()).flatMap((map) => Array.from(map.values()));
	for (const row of rows) await records.put(row);
	await tx.objectStore('meta').put(false, 'seeded');
	return rows;
}

async function resetAfterRestore(cursor: Cursor) {
	const rows = await withDbRetry((db) =>
		transaction(db, allStores, async (tx) => {
			const meta = tx.objectStore('meta');
			if (!matches(await cursorIn(meta), cursor)) return;
			const device = await meta.get('device');
			const log = tx.objectStore('log');
			for (const { seq: _seq, ...e } of (await log.getAll()) as StoredLogEntry[]) {
				if (e.device === device) await enqueue(tx, e);
			}
			for (const e of await meta.getAll(echoKeys())) await enqueue(tx, e);
			await meta.delete(echoKeys());
			await log.clear();
			await meta.put(0, 'cursor');
			await meta.put('', 'cursorId');
			return rebuild(tx);
		})
	);
	if (rows) setLiveSnapshot(rows);
}

function parsePage(body: string, after: number, last: number): StoredLogEntry[] {
	if (!body) return [];
	const lines = body.endsWith('\n') ? body.slice(0, -1).split('\n') : body.split('\n');
	return lines.map((line) => {
		const e = JSON.parse(line);
		if (
			!e ||
			!Number.isSafeInteger(e.seq) ||
			e.seq <= after ||
			e.seq > last ||
			!['id', 'at', 'device', 'key', 'type'].every(
				(k) => typeof e[k] === 'string' && e[k].length
			) ||
			/[^\x00-\x7f]/.test(e.id) ||
			normalizeAt(e.at) !== e.at ||
			!(e.op === 'delete'
				? !('data' in e)
				: ['append', 'set'].includes(e.op) &&
					e.data &&
					typeof e.data === 'object' &&
					!Array.isArray(e.data))
		) {
			throw new Error('Invalid log entry');
		}
		after = e.seq;
		return e;
	});
}

async function pullPage(opts: SyncOpts) {
	const cursor = await withDbRetry(async (db) => {
		const tx = db.transaction('meta');
		return cursorIn(tx.store);
	});
	const url =
		endpoint +
		'?after=' +
		cursor.seq +
		(cursor.seq && cursor.id ? '&at=' + encodeURIComponent(cursor.id) : '');
	const page = await request(opts, url, { method: 'GET' }, async (response) => {
		const header = response.headers.get('X-Log-Last');
		const last = Number(header);
		if (!header || !/^\d+$/.test(header) || !Number.isSafeInteger(last))
			throw new Error('Invalid log cursor');
		if (response.status === 409) return { reset: true, last, entries: [] };
		if (response.status !== 200 || last < cursor.seq) throw new Error('Invalid log response');
		return { reset: false, last, entries: parsePage(await response.text(), cursor.seq, last) };
	});
	if (page.reset) return { status: 'reset' as const, cursor };
	if (!page.entries.length)
		return {
			status: page.last === cursor.seq ? ('complete' as const) : ('incomplete' as const),
			cursor
		};
	const rows = await withDbRetry((db) =>
		transaction(db, allStores, async (tx) => {
			const meta = tx.objectStore('meta');
			if (!matches(await cursorIn(meta), cursor)) return [];
			const box = tx.objectStore('outbox');
			const updates = [];
			for (const e of page.entries) {
				await tx.objectStore('log').put(e);
				const key = await box.index('by_id').getKey(e.id);
				if (key !== undefined) await box.delete(key);
				await meta.delete(['awaitingEcho', e.id]);
				updates.push(await foldRow(tx, e));
			}
			const tail = page.entries[page.entries.length - 1];
			await meta.put(tail.seq, 'cursor');
			await meta.put(tail.id, 'cursorId');
			return updates;
		})
	);
	patchLiveRecords(rows);
	return { status: 'more' as const, cursor };
}

// Only a complete pull can retire offline migration seeds. If the server lost an
// acknowledged write without invalidating our cursor, requeue the missing echo.
async function finishPull(cursor: Cursor) {
	const result = await withDbRetry((db) =>
		transaction(db, allStores, async (tx) => {
			const meta = tx.objectStore('meta');
			if (!matches(await cursorIn(meta), cursor)) return { retry: true };
			const awaiting: LogEntry[] = await meta.getAll(echoKeys());
			let retry = false;
			if (awaiting.length) {
				const ids = new Set((await tx.objectStore('log').getAll()).map((e) => e.id));
				for (const e of awaiting)
					if (!ids.has(e.id)) {
						await enqueue(tx, e);
						retry = true;
					}
				await meta.delete(echoKeys());
			}
			return { retry, rows: (await meta.get('seeded')) ? await rebuild(tx) : undefined };
		})
	);
	if (result.rows) setLiveSnapshot(result.rows);
	return result.retry;
}

async function pass(opts: SyncOpts) {
	await init();
	const now = opts.now ?? Date.now;
	if (
		!opts.pull ||
		(opts.pull === 'throttled' && lastPullAt !== undefined && now() - lastPullAt < 30_000)
	) {
		await push(opts);
		return;
	}
	let page = await pullPage(opts);
	let reset = false;
	let retriedEcho = false;
	for (;;) {
		if (page.status === 'reset') {
			if (reset) throw new Error('Repeated log restore');
			await resetAfterRestore(page.cursor);
			reset = true;
		}
		const sent = await push(opts);
		if (page.status === 'incomplete') return;
		if (page.status === 'complete' && !sent) {
			if (!(await finishPull(page.cursor))) {
				lastPullAt = now();
				return;
			}
			if (retriedEcho) return;
			retriedEcho = true;
			await push(opts);
		}
		page = await pullPage(opts);
	}
}

function mergePull(a?: Pull, b?: Pull): Pull {
	return a === true || b === true || a || b || false;
}

export function sync(opts: SyncOpts = {}): Promise<void> {
	queued = { ...queued, ...opts, pull: mergePull(queued?.pull, opts.pull) };
	if (!running)
		running = (async () => {
			let previous: SyncOpts = {};
			try {
				while (queued) {
					const next: SyncOpts = {
						...previous,
						...queued,
						pull: mergePull(pendingPull, queued.pull)
					};
					previous = next;
					queued = undefined;
					pendingPull = false;
					try {
						await pass(next);
					} catch {
						pendingPull = next.pull ?? false;
					}
				}
			} finally {
				running = undefined;
			}
		})();
	return running;
}

export function startSyncTriggers() {
	const online = () => void sync({ pull: true });
	const visible = () => {
		if (document.visibilityState === 'visible') void sync({ pull: 'throttled' });
	};
	window.addEventListener('online', online);
	document.addEventListener('visibilitychange', visible);
	online();
	return () => {
		window.removeEventListener('online', online);
		document.removeEventListener('visibilitychange', visible);
	};
}
export function _setDefaultFetchForTests(fn?: typeof fetch) {
	defaultFetch = fn;
}
export async function _resetSyncForTests() {
	await running;
	defaultFetch = undefined;
	pendingPull = false;
	lastPullAt = undefined;
}

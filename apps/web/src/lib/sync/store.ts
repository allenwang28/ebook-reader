import { openDB, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { get, writable, type Readable } from 'svelte/store';
import { applyEntry, isLive } from './fold.ts';
import { entryBytes, MAX_ENTRY_BYTES, type FoldedRecord, type LogEntry } from './types.ts';

export interface SyncConfig {
	migrateLegacy?: boolean;
}
let config: SyncConfig = {};
let opening: Promise<IDBPDatabase> | undefined;
let current: IDBPDatabase | undefined;
let initializing: Promise<void> | undefined;
let device: string;
let autoSync = true;
let onWrite: (() => void) | undefined;
let migrate: ((db: IDBPDatabase, device: string) => Promise<void>) | undefined;
const stores = new Map<string, ReturnType<typeof writable<Map<string, FoldedRecord>>>>();

export function configureSync(cfg: SyncConfig) {
	config = cfg;
}
export function registerWriteHook(fn: () => void) {
	onWrite = fn;
}
export function registerLegacyMigrator(fn: NonNullable<typeof migrate>) {
	migrate = fn;
}

export function resetDbHandle(stale?: IDBPDatabase) {
	if (stale && stale !== current) return;
	current?.close();
	current = undefined;
	opening = undefined;
}

export function openSyncDb(): Promise<IDBPDatabase> {
	if (opening) return opening;
	const promise = openDB('ttsu-sync', 1, {
		upgrade(db) {
			db.createObjectStore('outbox', { autoIncrement: true }).createIndex('by_id', 'id', {
				unique: true
			});
			db.createObjectStore('log', { keyPath: 'seq' });
			db.createObjectStore('records', { keyPath: ['type', 'key'] });
			db.createObjectStore('meta');
		},
		blocking(_old, _next, event) {
			(event.target as IDBDatabase).close();
			if (opening === promise) resetDbHandle();
		},
		terminated() {
			if (opening === promise) resetDbHandle();
		}
	}).then(
		(db) => {
			if (opening === promise) current = db;
			return db;
		},
		(err) => {
			if (opening === promise) resetDbHandle();
			throw err;
		}
	);
	opening = promise;
	return promise;
}

export async function withDbRetry<T>(work: (db: IDBPDatabase) => Promise<T>): Promise<T> {
	const db = await openSyncDb();
	try {
		return await work(db);
	} catch (error) {
		const name = (error as Error)?.name;
		if (
			!['InvalidStateError', 'AbortError', 'UnknownError', 'TransactionInactiveError'].includes(
				name
			)
		)
			throw error;
		resetDbHandle(db);
		return work(await openSyncDb());
	}
}

export type SyncTransaction = IDBPTransaction<unknown, string[], 'readwrite'>;

// Abort even if application code throws between two successful IDB requests.
export async function transaction<T>(
	db: IDBPDatabase,
	names: string[],
	work: (tx: SyncTransaction) => Promise<T>
): Promise<T> {
	const tx = db.transaction(names, 'readwrite');
	try {
		const value = await work(tx);
		await tx.done;
		return value;
	} catch (err) {
		try {
			tx.abort();
		} catch {
			/* Already inactive. */
		}
		await tx.done.catch(() => undefined);
		throw err;
	}
}

function storeFor(type: string) {
	let store = stores.get(type);
	if (!store) {
		store = writable(new Map<string, FoldedRecord>());
		stores.set(type, store);
	}
	return store;
}

export function records(type: string): Readable<Map<string, FoldedRecord>> {
	return storeFor(type);
}

function publish(rows: FoldedRecord[], replace: boolean) {
	const maps = new Map<string, Map<string, FoldedRecord>>();
	if (replace) for (const type of stores.keys()) maps.set(type, new Map());
	for (const row of rows) {
		const map = maps.get(row.type) ?? new Map(replace ? [] : get(storeFor(row.type)));
		if (isLive(row)) map.set(row.key, row);
		else map.delete(row.key);
		maps.set(row.type, map);
	}
	for (const [type, map] of maps) storeFor(type).set(map);
}
export const patchLiveRecords = (rows: FoldedRecord[]) => publish(rows, false);
export const setLiveSnapshot = (rows: FoldedRecord[]) => publish(rows, true);

export function init(): Promise<void> {
	if (initializing) return initializing;
	initializing = withDbRetry(async (db) => {
		device = await transaction(db, ['meta'], async (tx) => {
			const meta = tx.objectStore('meta');
			const id = await meta.get('device');
			if (id) return id;
			const uuid = crypto.randomUUID();
			await meta.put(uuid, 'device');
			return uuid;
		});
		if (config.migrateLegacy && migrate) await migrate(db, device);
		setLiveSnapshot(await db.getAll('records'));
	}).catch((err) => {
		initializing = undefined;
		throw err;
	});
	return initializing;
}
export async function getDeviceId(): Promise<string> {
	await init();
	return device;
}

export async function foldRow(tx: SyncTransaction, entry: LogEntry) {
	const records = tx.objectStore('records');
	const row = applyEntry(await records.get([entry.type, entry.key]), entry);
	await records.put(row);
	return row;
}

export async function enqueue(tx: SyncTransaction, entry: LogEntry) {
	const box = tx.objectStore('outbox');
	if ((await box.index('by_id').getKey(entry.id)) !== undefined) return false;
	await box.add(entry);
	return true;
}

export async function write(entries: LogEntry[]): Promise<void> {
	await init();
	if (entries.some((e) => entryBytes(e) > MAX_ENTRY_BYTES)) throw new RangeError('Entry too large');
	const rows = await withDbRetry((db) =>
		transaction(db, ['outbox', 'records'], async (tx) => {
			const updates = [];
			for (const e of entries) if (await enqueue(tx, e)) updates.push(await foldRow(tx, e));
			return updates;
		})
	);
	if (rows.length) {
		patchLiveRecords(rows);
		if (autoSync) onWrite?.();
	}
}

export function _setAutoSyncForTests(enabled: boolean) {
	autoSync = enabled;
}
export function _closeDbForTests() {
	current?.close();
}
export async function _resetStoreForTests() {
	await initializing?.catch(() => undefined);
	resetDbHandle();
	initializing = undefined;
	config = {};
	autoSync = true;
	setLiveSnapshot([]);
}

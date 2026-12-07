// Reads lookup packs (see types.ts) saved in IndexedDB: Bloom filter, then sharded JSON in a byte LRU.
import { BlobReader, TextWriter, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import type { Entry, Writer } from '@zip.js/zip.js';
import { get as readStore } from 'svelte/store';
import { dictionariesSavedVersion, listSaved, readArchive } from '../dictionaries/storage.ts';
import { Bloom, shardName, shardOf } from './hash.ts';
import type { LookupPackMeta, OpenPack, ShardValue } from './types.ts';

interface CacheEntry {
	packId: string;
	sha: string;
	size: number;
	value: Record<string, ShardValue<unknown>>;
}

/** LRU of parsed shards bounded by raw JSON length, per pack and in total. */
export class ShardCache {
	private entries = new Map<string, CacheEntry>();
	private perPackBytes: number;
	private totalBytes: number;

	constructor(perPackBytes = 2_000_000, totalBytes = 8_000_000) {
		this.perPackBytes = perPackBytes;
		this.totalBytes = totalBytes;
	}

	static key(packId: string, sha: string, name: string) {
		return `${packId}:${sha}:${name}`;
	}

	get(key: string) {
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.value;
	}

	set(key: string, packId: string, sha: string, size: number, value: CacheEntry['value']) {
		this.entries.delete(key);
		if (size > this.perPackBytes) return;
		this.entries.set(key, { packId, sha, size, value });
		this.evict((e) => e.packId === packId, this.perPackBytes);
		this.evict(() => true, this.totalBytes);
	}

	clear() {
		this.entries.clear();
	}

	/** Drops a pack's entries, except those of `keepSha` when given. */
	dropPack(packId: string, keepSha?: string) {
		for (const [key, entry] of this.entries) {
			if (entry.packId === packId && entry.sha !== keepSha) this.entries.delete(key);
		}
	}

	private evict(scope: (e: CacheEntry) => boolean, limit: number) {
		let used = 0;
		for (const entry of this.entries.values()) if (scope(entry)) used += entry.size;
		for (const [key, entry] of this.entries) {
			if (used <= limit) break;
			if (!scope(entry)) continue;
			this.entries.delete(key);
			used -= entry.size;
		}
	}
}

interface Opened {
	reader: ZipReader<Blob>;
	files: Map<string, Entry>;
}

async function openZip(blob: Blob): Promise<Opened> {
	const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
	try {
		const files = new Map<string, Entry>();
		for (const entry of await reader.getEntries()) files.set(entry.filename, entry);
		return { reader, files };
	} catch (error) {
		await reader.close().catch(() => undefined);
		throw error;
	}
}

function readEntry<T>(entry: Entry, writer: Writer<T>): Promise<T> {
	if (entry.directory || !entry.getData) throw new Error(`not a file: ${entry.filename}`);
	return entry.getData(writer);
}

async function readText(zip: Opened, name: string): Promise<string | undefined> {
	const entry = zip.files.get(name);
	if (!entry || entry.directory) return undefined;
	return readEntry(entry, new TextWriter());
}

function validMeta(value: unknown): value is LookupPackMeta {
	const m = value as Partial<LookupPackMeta> | null;
	return (
		!!m &&
		m.format === 1 &&
		typeof m.id === 'string' &&
		typeof m.shards === 'number' &&
		m.shards > 0 &&
		typeof m.maxKeyLength === 'number' &&
		!!m.bloom &&
		typeof m.bloom.bits === 'number' &&
		typeof m.bloom.hashes === 'number'
	);
}

async function readHeader(zip: Opened) {
	const metaText = await readText(zip, 'meta.json');
	if (metaText === undefined) return null;
	let meta: unknown;
	try {
		meta = JSON.parse(metaText);
	} catch {
		return null;
	}
	if (!validMeta(meta)) return null;
	const bloomEntry = zip.files.get('bloom.bin');
	if (!bloomEntry) return null;
	const bloomBits = await readEntry(bloomEntry, new Uint8ArrayWriter());
	const tagsText = await readText(zip, 'tags.json');
	let tags = {};
	if (tagsText !== undefined) {
		try {
			tags = JSON.parse(tagsText);
		} catch {
			return null; // corrupt content, not an I/O error: no reopen
		}
	}
	return { meta, bloomBits, tags };
}

async function openWithHeader(blob: Blob) {
	const zip = await openZip(blob);
	try {
		return { zip, header: await readHeader(zip) };
	} catch (error) {
		await zip.reader.close().catch(() => undefined);
		throw error;
	}
}

/**
 * Opens one saved pack; null when it is not a format-1 lookup pack. Throws when the Blob cannot be
 * read even after one reopen (an I/O failure, not a verdict about the pack).
 */
export async function createPackReader(
	blob: Blob,
	sha256: string,
	reopen: () => Promise<Blob | undefined>,
	cache: ShardCache
): Promise<OpenPack | null> {
	let opened: Awaited<ReturnType<typeof openWithHeader>>;
	try {
		opened = await openWithHeader(blob);
	} catch (error) {
		const fresh = await reopen();
		if (!fresh) throw error;
		opened = await openWithHeader(fresh);
	}
	const { zip, header } = opened;
	if (!header) {
		await zip.reader.close().catch(() => undefined);
		return null;
	}
	const { meta, bloomBits, tags } = header;
	const bloom = new Bloom(bloomBits, meta.bloom.bits, meta.bloom.hashes);
	const stats = { shardReads: 0 };
	let current = zip;
	let reopening: Promise<Opened | undefined> | undefined;
	let closed = false;
	// Shard reads in flight, so concurrent gets of one shard share a single zip read.
	const pending = new Map<string, Promise<Record<string, ShardValue<unknown>> | undefined>>();

	const reopenZip = (stale: Opened): Promise<Opened | undefined> => {
		if (closed) return Promise.resolve(undefined);
		if (current !== stale) return Promise.resolve(current);
		reopening ??= (async () => {
			try {
				const fresh = await reopen();
				if (!fresh || closed) return undefined;
				const next = await openZip(fresh);
				if (closed) {
					await next.reader.close().catch(() => undefined);
					return undefined;
				}
				await stale.reader.close().catch(() => undefined);
				current = next;
				return next;
			} catch {
				return undefined;
			} finally {
				reopening = undefined;
			}
		})();
		return reopening;
	};

	const readShard = async (name: string): Promise<string | undefined> => {
		const attempt = async (z: Opened) => {
			const entry = z.files.get(name);
			return entry && !entry.directory ? await readEntry(entry, new TextWriter()) : '{}';
		};
		const first = current;
		try {
			return await attempt(first);
		} catch {
			const next = await reopenZip(first);
			if (!next) return undefined;
			try {
				return await attempt(next);
			} catch {
				return undefined;
			}
		}
	};

	return {
		meta,
		sha256,
		tags,
		stats,
		async get(key) {
			if (closed) return undefined;
			if ([...key].length > meta.maxKeyLength) return undefined;
			if (!bloom.has(key)) return undefined;
			const name = shardName(shardOf(key, meta.shards), meta.shards);
			const cacheKey = ShardCache.key(meta.id, sha256, name);
			let shard = cache.get(cacheKey);
			if (!shard) {
				let load = pending.get(cacheKey);
				if (!load) {
					load = (async () => {
						stats.shardReads += 1;
						const text = await readShard(name);
						if (text === undefined || closed) return undefined;
						let parsed: Record<string, ShardValue<unknown>>;
						try {
							parsed = JSON.parse(text) as Record<string, ShardValue<unknown>>;
						} catch {
							return undefined;
						}
						cache.set(cacheKey, meta.id, sha256, text.length, parsed);
						return parsed;
					})().finally(() => pending.delete(cacheKey));
					pending.set(cacheKey, load);
				}
				shard = await load;
				if (!shard || closed) return undefined;
			}
			return Object.hasOwn(shard, key) ? shard[key] : undefined;
		},
		async close() {
			closed = true;
			await current.reader.close().catch(() => undefined);
		}
	};
}

const DISPLAY_ORDER = ['jitendex-en', 'reikai-ja', 'jmdict-en', 'jmnedict-en'];

function displayCompare(a: string, b: string) {
	const ia = DISPLAY_ORDER.indexOf(a);
	const ib = DISPLAY_ORDER.indexOf(b);
	if (ia >= 0 && ib >= 0) return ia - ib;
	if (ia >= 0) return -1;
	if (ib >= 0) return 1;
	return a < b ? -1 : a > b ? 1 : 0;
}

interface Slot {
	sha: string;
	pack: Promise<OpenPack | null>;
}

let cache = new ShardCache();
const slots = new Map<string, Slot>();
export interface OpenedPacks {
	/** Format-1 packs in display order. */
	packs: OpenPack[];
	/** Saved packs that are not lookup packs (they need an update). */
	outdated: number;
	/** Saved packs that could not be read this time (retried on the next call). */
	failed: number;
}

let listed: { version: number; result: Promise<OpenedPacks> } | undefined;

async function listPacks(): Promise<OpenedPacks> {
	const saved = await listSaved();
	const live = new Set(saved.map((p) => p.id));
	for (const [id, slot] of slots) {
		if (!live.has(id)) {
			slots.delete(id);
			cache.dropPack(id);
			slot.pack.then((p) => p?.close()).catch(() => undefined);
		}
	}
	for (const p of saved) {
		const slot = slots.get(p.id);
		if (slot?.sha === p.sha256) continue;
		if (slot) slot.pack.then((old) => old?.close()).catch(() => undefined);
		cache.dropPack(p.id);
		// Only ever reopen the archive this pack was opened from, never a newer revision.
		const reopen = async () => {
			const blob = await readArchive(p.id);
			const now = (await listSaved()).find((q) => q.id === p.id);
			return blob && now?.sha256 === p.sha256 ? blob : undefined;
		};
		const pack = (async () => {
			const blob = await reopen();
			return blob ? await createPackReader(blob, p.sha256, reopen, cache) : null;
		})();
		pack.catch(() => undefined);
		slots.set(p.id, { sha: p.sha256, pack });
	}
	let failed = 0;
	const opened = await Promise.all(
		saved.map(async (p) => {
			const slot = slots.get(p.id)!;
			// A failed read is not cached as "needs update": drop the slot so the next call retries.
			const pack = await slot.pack.catch(() => {
				if (slots.get(p.id) === slot) slots.delete(p.id);
				failed += 1;
				return undefined;
			});
			return { id: p.id, pack };
		})
	);
	if (failed) listed = undefined;
	const packs = opened
		.filter((o): o is { id: string; pack: OpenPack } => !!o.pack)
		.sort((a, b) => displayCompare(a.id, b.id))
		.map((o) => o.pack);
	const outdated = opened.filter((o) => o.pack === null).length;
	return { packs, outdated, failed };
}

/** The saved packs, opened; cached until the saved dictionaries change or a read fails. */
export function openPacks(): Promise<OpenedPacks> {
	const version = readStore(dictionariesSavedVersion);
	if (!listed || listed.version !== version) {
		const result = listPacks();
		listed = { version, result };
		result.catch(() => {
			if (listed?.result === result) listed = undefined;
		});
	}
	return listed.result;
}

/** Test only: closes every open pack and forgets all module state. */
export function __resetPacksForTests() {
	for (const slot of slots.values()) slot.pack.then((p) => p?.close()).catch(() => undefined);
	slots.clear();
	cache = new ShardCache();
	listed = undefined;
}

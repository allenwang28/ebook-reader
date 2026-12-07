import { get, writable, type Readable } from 'svelte/store';
import {
	canonicalUtcNow,
	entryBytes,
	getDeviceId,
	init,
	MAX_ENTRY_BYTES,
	migrateLegacySaves,
	records,
	registerLegacyMigrator,
	write,
	type LogEntry
} from '../sync/index.ts';
import type { Headword } from './entry.ts';
import { glossFor } from './gloss.ts';

export { configureSync, init, startSyncTriggers } from '../sync/index.ts';
export interface SaveContext {
	book: string;
	sentence: string;
	surface: string;
	app?: 'reader' | 'video';
}
export interface SavedWord {
	expression: string;
	reading: string;
	at: string;
}
export const saveKey = (expression: string, reading: string) => expression + '\0' + reading;

const stars = writable(new Map<string, SavedWord>());
export const savedWords: Readable<Map<string, SavedWord>> = { subscribe: stars.subscribe };
records('word').subscribe((rows) => {
	const next = new Map<string, SavedWord>();
	for (const [key, r] of rows) {
		if (r.fields.saved?.value !== true) continue;
		const [expr, read = ''] = key.split('\0');
		next.set(key, {
			expression: String(r.fields.expression?.value ?? expr),
			reading: String(r.fields.reading?.value ?? read),
			at: r.fields.saved.stamp.at
		});
	}
	stars.set(next);
});

export function fitWordEntry<T extends LogEntry>(entry: T): T {
	if (entryBytes(entry) <= MAX_ENTRY_BYTES) return entry;
	if (entry.op === 'delete') throw new RangeError('Word key too large');
	let data = { ...entry.data };
	const size = () => entryBytes({ ...entry, data });
	function trim(text: string, set: (s: string) => void) {
		const chars = Array.from(text);
		let lo = 0,
			hi = chars.length;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			set(chars.slice(0, mid).join(''));
			if (size() <= MAX_ENTRY_BYTES) lo = mid;
			else hi = mid - 1;
		}
		set(chars.slice(0, lo).join(''));
	}
	const trimField = (key: string) => {
		const text = data[key];
		if (typeof text === 'string' && size() > MAX_ENTRY_BYTES)
			trim(text, (s) => {
				data[key] = s;
			});
	};
	if (Array.isArray(data.gloss)) {
		const gloss = data.gloss.map((g) => ({ ...g }));
		data.gloss = gloss;
		const encoder = new TextEncoder();
		const ranked = gloss
			.map((g) => ({ g, bytes: encoder.encode(g.text).length }))
			.sort((a, b) => b.bytes - a.bytes);
		for (const { g } of ranked) {
			if (size() <= MAX_ENTRY_BYTES) break;
			if (typeof g.text === 'string')
				trim(g.text, (s) => {
					g.text = s;
				});
		}
	}
	trimField('sentence');
	trimField('book');
	if (size() > MAX_ENTRY_BYTES) {
		data = { ...entry.data };
		delete data.gloss;
		delete data.dictionaries;
		trimField('sentence');
		trimField('book');
		trimField('surface');
	}
	if (size() > MAX_ENTRY_BYTES) throw new RangeError('Word key too large');
	return { ...entry, data };
}

registerLegacyMigrator((db, device) => migrateLegacySaves(db, device, fitWordEntry));
const queues = new Map<string, Promise<void>>();
let persistRequested = false;
let lastLocalTime = 0;

export function setWordSaved(h: Headword, wantSaved: boolean, ctx: SaveContext): Promise<boolean> {
	const key = saveKey(h.expression, h.reading);
	const task = (queues.get(key) ?? Promise.resolve()).then(async () => {
		const device = await getDeviceId();
		const current = get(stars).has(key);
		if (h.isName || current === wantSaved) return current;
		// Keep two local intents ordered even within the same millisecond.
		lastLocalTime = Math.max(Date.now(), lastLocalTime + 1);
		const base = {
			id: crypto.randomUUID(),
			at: canonicalUtcNow(new Date(lastLocalTime)),
			device,
			type: 'word',
			key
		};
		const { app = 'reader', ...context } = ctx;
		const entries: LogEntry[] = wantSaved
			? [
					{
						...base,
						op: 'set',
						data: {
							saved: true,
							expression: h.expression,
							reading: h.reading,
							...context,
							dictionaries: h.blocks.map((b) => ({
								id: b.packId,
								revision: b.revision,
								sequence: b.records[0]?.[6] ?? null
							})),
							gloss: glossFor(h),
							frequency: h.frequency?.value ?? null
						}
					},
					{ ...base, id: base.id + '-h', op: 'append', data: { kind: 'saved', app, ...context } }
				]
			: [{ ...base, op: 'set', data: { saved: false } }];
		await write(entries.map(fitWordEntry));
		if (wantSaved && !persistRequested) {
			persistRequested = true;
			void Promise.resolve()
				.then(() => globalThis.navigator?.storage?.persist?.())
				.catch(() => undefined);
		}
		return get(stars).has(key);
	});
	const tail = task.then(
		() => undefined,
		() => undefined
	);
	queues.set(key, tail);
	void tail.then(() => {
		if (queues.get(key) === tail) queues.delete(key);
	});
	return task;
}

export async function recordSeen(heads: Headword[], ctx: SaveContext) {
	await init();
	const matched = heads.filter(
		(h) => !h.isName && get(stars).has(saveKey(h.expression, h.reading))
	);
	if (!matched.length) return;
	const device = await getDeviceId();
	const at = canonicalUtcNow();
	await write(
		matched.map((h) =>
			fitWordEntry({
				id: crypto.randomUUID(),
				at,
				device,
				type: 'word',
				key: saveKey(h.expression, h.reading),
				op: 'append',
				data: { kind: 'seen', ...ctx, app: ctx.app ?? 'reader' }
			})
		)
	);
}

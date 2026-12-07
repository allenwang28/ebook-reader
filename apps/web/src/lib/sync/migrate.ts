import { openDB, type IDBPDatabase } from 'idb';
import { enqueue, foldRow, transaction } from './store.ts';
import { normalizeAt, type LogEntry } from './types.ts';

interface LegacySave {
	id: string;
	at: string;
	expression: string;
	reading?: string;
	op: 'save' | 'unsave' | 'seen';
	surface?: string;
	sentence?: string;
	book?: string;
	dictionaries?: unknown;
	gloss?: unknown;
	frequency?: unknown;
}

function convert(row: LegacySave, device: string): LogEntry[] {
	const {
		id,
		expression,
		reading = '',
		op,
		surface,
		sentence,
		book,
		dictionaries,
		gloss,
		frequency
	} = row;
	if (typeof id !== 'string' || !id || typeof expression !== 'string' || !expression) return [];
	const base = {
		id,
		at: normalizeAt(row.at),
		device,
		type: 'word',
		key: expression + '\0' + reading
	};
	const defined = (o: Record<string, unknown>) =>
		Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
	const context = defined({ surface, sentence, book });
	if (op === 'unsave') return [{ ...base, op: 'set', data: { saved: false } }];
	if (op === 'seen')
		return [{ ...base, op: 'append', data: { kind: 'seen', app: 'reader', ...context } }];
	if (op !== 'save') return [];
	return [
		{
			...base,
			op: 'set',
			data: defined({ saved: true, expression, reading, ...context, dictionaries, gloss, frequency })
		},
		{ ...base, id: id + '-h', op: 'append', data: { kind: 'saved', app: 'reader', ...context } }
	];
}

export async function migrateLegacySaves(
	db: IDBPDatabase,
	device: string,
	fit: (e: LogEntry) => LogEntry = (e) => e
) {
	if (await db.get('meta', 'legacyMigrated')) return;
	let missing = false;
	let old: IDBPDatabase | undefined;
	try {
		old = await openDB('ttsu-saves', undefined, {
			upgrade(_db, version, _next, tx) {
				if (version === 0) {
					missing = true;
					void tx.done.catch(() => undefined);
					tx.abort();
				}
			}
		});
	} catch (err) {
		if (!missing) throw err;
	}
	if (!old) {
		await db.put('meta', true, 'legacyMigrated');
		return;
	}
	try {
		const source = old.transaction(['saved', 'outbox']);
		const [stars, pending] = await Promise.all([
			source.objectStore('saved').getAll(),
			source.objectStore('outbox').getAll()
		]);
		await source.done;
		const entries = pending.flatMap((row) => convert(row, device)).map(fit);
		await transaction(db, ['meta', 'records', 'outbox'], async (tx) => {
			const meta = tx.objectStore('meta');
			if (await meta.get('legacyMigrated')) return;
			for (const { expression, reading = '', at } of stars) {
				await foldRow(tx, {
					id: '',
					at: normalizeAt(at),
					device,
					type: 'word',
					key: expression + '\0' + reading,
					op: 'set',
					data: { expression, reading, saved: true }
				});
			}
			for (const entry of entries) {
				await enqueue(tx, entry);
				await foldRow(tx, entry);
			}
			await meta.put(true, 'legacyMigrated');
			await meta.put(true, 'seeded');
		});
	} finally {
		old.close();
	}
	indexedDB.deleteDatabase('ttsu-saves');
}

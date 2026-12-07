import type { FoldedRecord, HistoryItem, LogEntry, Stamp } from './types.ts';

export function compareStamp(a: Stamp, b: Stamp): number {
	if (a.at !== b.at) return a.at < b.at ? -1 : 1;
	return a.id < b.id ? -1 : Number(a.id > b.id);
}

export function emptyRecord(type: string, key: string): FoldedRecord {
	return { type, key, fields: {}, history: {} };
}

export function applyEntry(record: FoldedRecord | undefined, entry: LogEntry): FoldedRecord {
	const row = record ?? emptyRecord(entry.type, entry.key);
	const stamp = { at: entry.at, id: entry.id };
	if (entry.op === 'append') {
		if (Object.hasOwn(row.history, entry.id)) return row;
		return { ...row, history: { ...row.history, [entry.id]: { ...stamp, data: entry.data } } };
	}
	if (row.deleted && compareStamp(stamp, row.deleted) <= 0) return row;
	if (entry.op === 'delete') {
		const fields = Object.entries(row.fields).filter(([, f]) => compareStamp(f.stamp, stamp) > 0);
		return { ...row, deleted: stamp, fields: Object.fromEntries(fields) };
	}
	const updates = Object.entries(entry.data).filter(
		([key, value]) =>
			value !== undefined &&
			(!Object.hasOwn(row.fields, key) || compareStamp(stamp, row.fields[key].stamp) > 0)
	);
	return {
		...row,
		fields: {
			...row.fields,
			...Object.fromEntries(updates.map(([key, value]) => [key, { value, stamp }]))
		}
	};
}

export function foldEntries(entries: Iterable<LogEntry>) {
	const types = new Map<string, Map<string, FoldedRecord>>();
	for (const e of entries) {
		const rows = types.get(e.type) ?? new Map<string, FoldedRecord>();
		rows.set(e.key, applyEntry(rows.get(e.key), e));
		types.set(e.type, rows);
	}
	return types;
}

export const isLive = (r: FoldedRecord) => Object.keys(r.fields).length > 0;
export const sortedHistory = (r: FoldedRecord): HistoryItem[] =>
	Object.values(r.history).sort(compareStamp);

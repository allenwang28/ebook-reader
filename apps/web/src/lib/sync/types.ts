export interface Stamp {
	at: string;
	id: string;
}
interface Envelope extends Stamp {
	device: string;
	type: string;
	key: string;
}
export interface SetEntry extends Envelope {
	op: 'set';
	data: Record<string, unknown>;
}
export interface AppendEntry extends Envelope {
	op: 'append';
	data: Record<string, unknown>;
}
export interface DeleteEntry extends Envelope {
	op: 'delete';
}
export type LogEntry = SetEntry | AppendEntry | DeleteEntry;
export type LogOp = LogEntry['op'];
export type StoredLogEntry = LogEntry & { seq: number };
export interface FoldedField {
	value: unknown;
	stamp: Stamp;
}
export interface HistoryItem extends Stamp {
	data: Record<string, unknown>;
}
export interface FoldedRecord {
	type: string;
	key: string;
	deleted?: Stamp;
	fields: Record<string, FoldedField>;
	history: Record<string, HistoryItem>;
}

export const MAX_ENTRY_BYTES = 8192;
const encoder = new TextEncoder();
export const entryBytes = (entry: LogEntry) => encoder.encode(JSON.stringify(entry) + '\n').length;
export const canonicalUtcNow = (date = new Date()) => date.toISOString();
export function normalizeAt(raw?: string): string {
	const match =
		/^(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d+))?Z$/.exec(
			raw ?? ''
		);
	return match
		? match[1] + '.' + (match[2] ?? '').padEnd(3, '0').slice(0, 3) + 'Z'
		: canonicalUtcNow(new Date(0));
}

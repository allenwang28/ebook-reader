// Shapes of the lookup-pack zip contents and of the opened-pack API.

export type TermRecord = [string, string, string | null, string, number, unknown[], number, string];
export type KanjiRecord = [string, string, string, string, string[], Record<string, string>];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MetaRecord = [string, 'freq' | 'pitch', any];

export interface ShardValue<R> {
	e?: R[];
	r?: string[];
	x?: string[];
}

export interface LookupPackMeta {
	format: 1;
	kind: 'terms' | 'kanji' | 'meta';
	id: string;
	title: string;
	revision: string;
	attribution: string;
	shards: number;
	hash: 'fnv1a32-utf8';
	maxKeyLength: number;
	bloom: { bits: number; hashes: number };
}

export interface OpenPack {
	meta: LookupPackMeta;
	sha256: string;
	tags: Record<string, [string, string]>;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	get(key: string): Promise<ShardValue<any> | undefined>;
	stats: { shardReads: number };
	/** Closes the underlying ZipReader. */
	close(): Promise<void>;
}

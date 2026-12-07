// FNV-1a hashing, sharding and Bloom filter. Must agree bit-for-bit with
// scripts/lookup_hash.py in the kakehashi repo (see hash-vectors.json).

const encoder = new TextEncoder();

export function fnv1a32(key: string): number {
	let h = 0x811c9dc5;
	for (const b of encoder.encode(key)) {
		h ^= b;
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

export function fnv1_32(key: string): number {
	let h = 0x811c9dc5;
	for (const b of encoder.encode(key)) {
		h = Math.imul(h, 0x01000193);
		h ^= b;
	}
	return h >>> 0;
}

export function shardOf(key: string, shards: number): number {
	return fnv1a32(key) % shards;
}

export function shardName(n: number, shards: number): string {
	const digits = Math.max(4, String(shards - 1).length);
	return `s/${String(n).padStart(digits, '0')}.json`;
}

export class Bloom {
	private bits: Uint8Array;
	private nbits: number;
	private hashes: number;

	constructor(bits: Uint8Array, nbits: number, hashes: number) {
		this.bits = bits;
		this.nbits = nbits;
		this.hashes = hashes;
	}

	has(key: string): boolean {
		const h1 = fnv1a32(key);
		const h2 = (fnv1_32(key) | 1) >>> 0;
		for (let i = 0; i < this.hashes; i += 1) {
			const p = ((h1 + Math.imul(i, h2)) >>> 0) % this.nbits;
			if (!(this.bits[p >> 3] & (1 << (p & 7)))) return false;
		}
		return true;
	}
}

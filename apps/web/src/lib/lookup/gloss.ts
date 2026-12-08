// Plain-text gloss extraction from Yomitan TermRecord definitions (for saved-word snapshots).
import type { Headword } from './entry.ts';

const MAX_DEPTH = 64;
const BLOCK_TAGS = new Set(
	'div p ol ul li table thead tbody tfoot details summary'.split(' ')
);

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function normalize(raw: string): string {
	return raw
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '')
		.join('\n');
}

function walk(node: unknown, out: string[], depth: number, row?: { cells: number }): void {
	if (depth > MAX_DEPTH) return;
	if (typeof node === 'string') {
		out.push(node);
		return;
	}
	if (Array.isArray(node)) {
		for (const child of node) walk(child, out, depth + 1, row);
		return;
	}
	if (!isObj(node) || typeof node.tag !== 'string') return;
	if (isObj(node.data) && node.data.content === 'attribution') return;
	const { tag } = node;
	if (tag === 'rt' || tag === 'rp' || tag === 'img') return;
	if (tag === 'br') {
		out.push('\n');
		return;
	}
	if (tag === 'tr') {
		out.push('\n');
		walk(node.content, out, depth + 1, { cells: 0 });
		out.push('\n');
		return;
	}
	if (tag === 'td' || tag === 'th') {
		const cellOut: string[] = [];
		walk(node.content, cellOut, depth + 1);
		const cell = normalize(cellOut.join(''));
		if (row) {
			if (row.cells > 0) out.push('\t');
			row.cells++;
		}
		out.push(cell);
		return;
	}
	if (BLOCK_TAGS.has(tag)) {
		out.push('\n');
		walk(node.content, out, depth + 1, row);
		out.push('\n');
		return;
	}
	walk(node.content, out, depth + 1, row);
}

/** Extracts plain text from a TermRecord[5] definitions array. */
export function definitionText(defs: unknown[]): string {
	const parts: string[] = [];
	for (const d of defs) {
		if (typeof d === 'string') {
			const t = normalize(d);
			if (t) parts.push(t);
		} else if (isObj(d) && d.type === 'text' && typeof d.text === 'string') {
			const t = normalize(d.text);
			if (t) parts.push(t);
		} else if (isObj(d) && d.type === 'structured-content') {
			const out: string[] = [];
			walk(d.content, out, 0);
			const t = normalize(out.join(''));
			if (t) parts.push(t);
		}
	}
	return parts.join('\n');
}

/** Plain-text glosses per dictionary block, in `h.blocks` order; empty blocks are omitted. */
export function glossFor(h: Headword): { dictionary: string; text: string }[] {
	const out: { dictionary: string; text: string }[] = [];
	for (const block of h.blocks) {
		const text = block.records
			.flatMap((r, i) => [
				definitionText(r[5]),
				...(block.crossRefs ?? [])
					.filter((x) => x.recordIndex === i)
					.flatMap((x) => x.records.map((t) => definitionText(t[5])))
			])
			.filter((t) => t !== '')
			.join('\n');
		if (text) out.push({ dictionary: block.packId, text });
	}
	return out;
}

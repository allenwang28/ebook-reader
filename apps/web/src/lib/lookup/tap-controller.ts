// Tap controller: turns a tap in the book content into a dictionary entry for the sheet.
import { buildEntry, primaryHeadword } from './entry.ts';
import type { Entry } from './entry.ts';
import { matchText } from './match.ts';
import type { Match } from './match.ts';
import { openPacks } from './pack.ts';
import { flushLookups, recordLookup } from './record.ts';
import { recordSeen } from './saves.ts';
import type { SaveContext } from './saves.ts';
import { rangesFor, textAtPoint, withLookback } from './scan.ts';
import type { TapText } from './scan.ts';
import { sentenceAround } from './sentence.ts';

export type TapResult =
	| {
			kind: 'entry';
			entry: Entry;
			rect: DOMRect;
			ranges: Range[];
			context: SaveContext;
			/** Where the tapped character is, for Explain's passage. */
			anchor: { block: Element; node: Text; offset: number } | null;
	  }
	| { kind: 'none' }
	| { kind: 'outdated' }
	| { kind: 'nodict' };

interface Deps {
	openPacks: typeof openPacks;
	textAtPoint: typeof textAtPoint;
	withLookback: typeof withLookback;
	rangesFor: typeof rangesFor;
	matchText: typeof matchText;
	buildEntry: typeof buildEntry;
	sentenceAround: typeof sentenceAround;
	recordLookup: typeof recordLookup;
	flushLookups: typeof flushLookups;
	recordSeen: typeof recordSeen;
}

export interface TapLookupOptions {
	enabled: () => boolean;
	overlayOpen: () => boolean;
	bookTitle: () => string;
	onResult: (r: TapResult) => void;
	onBlank: () => void;
	deps?: Partial<Deps>;
}

const MOVE_LIMIT_PX = 8;
const KANA = /^[ぁ-ゟ゠-ヿ]$/;

function unionRect(ranges: Range[]): DOMRect {
	let left = Infinity;
	let top = Infinity;
	let right = -Infinity;
	let bottom = -Infinity;
	for (const range of ranges) {
		const r = range.getBoundingClientRect();
		left = Math.min(left, r.left);
		top = Math.min(top, r.top);
		right = Math.max(right, r.right);
		bottom = Math.max(bottom, r.bottom);
	}
	if (left === Infinity) left = top = right = bottom = 0;
	return { left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top } as DOMRect;
}

/** The text node and UTF-16 offset of the code point at `index` in the tap text. */
function nodeAt(t: TapText, index: number): { node: Text; offset: number } | undefined {
	let remaining = index;
	for (const s of t.slices) {
		let i = s.start;
		for (const ch of s.node.data.slice(s.start, s.end)) {
			if (remaining-- === 0) return { node: s.node, offset: i };
			i += ch.length;
		}
	}
	return t.slices[0] ? { node: t.slices[0].node, offset: t.slices[0].start } : undefined;
}

export function attachTapLookup(contentEl: HTMLElement, opts: TapLookupOptions): () => void {
	const d: Deps = {
		openPacks,
		textAtPoint,
		withLookback,
		rangesFor,
		matchText,
		buildEntry,
		sentenceAround,
		recordLookup,
		flushLookups,
		recordSeen,
		...opts.deps
	};
	const doc = contentEl.ownerDocument;
	let down: { x: number; y: number; overlay: boolean } | undefined;
	let token = 0;

	const onPointerDown = (e: PointerEvent) => {
		down = { x: e.clientX, y: e.clientY, overlay: opts.overlayOpen() };
	};

	const onClick = (e: MouseEvent) => {
		const start = down;
		down = undefined;
		if (!opts.enabled()) return;
		const target = e.target as Element | null;
		if (target?.closest?.('a, [data-ttu-spoiler-img]')) return;
		if (start?.overlay) return;
		if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_LIMIT_PX) return;
		const selection = doc.defaultView?.getSelection?.();
		if (selection && !selection.isCollapsed && selection.toString() !== '') return;
		void handle(e.clientX, e.clientY);
	};

	async function lookup(tap: TapText, packs: Awaited<ReturnType<Deps['openPacks']>>['packs']) {
		let used = tap;
		let match: Match | null = await d.matchText(tap.text, packs);
		const first = Array.from(tap.text)[0] ?? '';
		if (!match || (match.length === 1 && match.nameLength <= 1 && KANA.test(first))) {
			for (const back of [1, 2] as const) {
				const shifted = d.withLookback(tap, back);
				if (!shifted) continue;
				const m = await d.matchText(shifted.text, packs);
				if (m && (m.length > back || (m.length === 0 && m.nameLength > back))) {
					used = shifted;
					match = m;
					break;
				}
			}
		}
		return { used, match };
	}

	async function handle(x: number, y: number) {
		const mine = ++token;
		let delivered = false;
		const emit = (r: TapResult) => {
			delivered = true;
			opts.onResult(r);
		};
		const started = typeof performance !== 'undefined' ? performance.now() : 0;
		try {
			const tap = d.textAtPoint(doc, x, y);
			if (!tap) {
				opts.onBlank();
				return;
			}
			const { packs, outdated, failed } = await d.openPacks();
			if (mine !== token) return;
			if (!packs.some((p) => p.meta.kind === 'terms')) {
				// 'nodict' only when the listing is complete: a failed read may be a term pack.
				emit(outdated > 0 ? { kind: 'outdated' } : failed ? { kind: 'none' } : { kind: 'nodict' });
				return;
			}
			const { used, match } = await lookup(tap, packs);
			if (mine !== token) return;
			if (!match) {
				emit({ kind: 'none' });
				return;
			}
			const length = match.length || match.nameLength;
			const entry = await d.buildEntry(Array.from(used.text).slice(0, length).join(''), match.hits, match.nameHits, packs);
			if (mine !== token) return;
			const head = primaryHeadword(entry);
			if (!head) {
				emit({ kind: 'none' });
				return;
			}
			const ranges = d.rangesFor({ ...used, tapIndex: 0 }, length);
			const at = nodeAt(used, used.tapIndex);
			const context: SaveContext = {
				book: opts.bookTitle(),
				sentence: at ? d.sentenceAround(used.block, at.node, at.offset) : '',
				surface: entry.surface
			};
			const anchor = at ? { block: used.block, node: at.node, offset: at.offset } : null;
			emit({ kind: 'entry', entry, rect: unionRect(ranges), ranges, context, anchor });
			recordEntry(head, context);
			void d.recordSeen(entry.headwords, context).catch(() => undefined);
			if ((import.meta as any).env?.VITE_DICTIONARY_ACCEPTANCE === '1') {
				(window as any).__lookupStats = {
					shardReads: packs.reduce((n, p) => n + (p.stats?.shardReads ?? 0), 0),
					lastTapMs: performance.now() - started
				};
			}
		} catch {
			if (mine === token && !delivered) opts.onResult({ kind: 'none' });
		}
	}

	function recordEntry(head: NonNullable<ReturnType<typeof primaryHeadword>>, context: SaveContext) {
		void d
			.recordLookup({
				book: context.book,
				sentence: context.sentence,
				surface: context.surface,
				expression: head.expression,
				reading: head.reading,
				reasons: head.reasons,
				dictionaries: head.blocks.map((b) => ({
					id: b.packId,
					revision: b.revision,
					sequence: b.records[0]?.[6] ?? null
				})),
				frequency: head.frequency?.value ?? null
			})
			.then(() => d.flushLookups())
			.catch(() => undefined);
	}

	contentEl.addEventListener('pointerdown', onPointerDown as EventListener, true);
	contentEl.addEventListener('click', onClick as EventListener, { capture: true });
	return () => {
		token++;
		contentEl.removeEventListener('pointerdown', onPointerDown as EventListener, true);
		contentEl.removeEventListener('click', onClick as EventListener, { capture: true });
	};
}

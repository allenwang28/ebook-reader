// Entry model: groups lookup hits into headwords and attaches frequency, pitch and kanji.

import { katakanaToHiragana } from './deinflect.ts';
import type { KanjiRecord, MetaRecord, OpenPack, TermRecord } from './types.ts';

export interface Hit {
	packId: string;
	record: TermRecord;
	/** The candidate text that found the record. */
	matched: string;
	reasons: string[];
	exact: boolean;
}

export interface Block {
	packId: string;
	title: string;
	revision: string;
	tags: Record<string, [string, string]>;
	records: TermRecord[];
}

export interface Headword {
	expression: string;
	reading: string;
	reasons: string[];
	exact: boolean;
	frequency: { value: number; display: string } | null;
	pitches: number[];
	blocks: Block[];
	isName: boolean;
	collapsed: boolean;
}

export interface Entry {
	surface: string;
	/** The text the names matched (longer than `surface` when a name outran the word). */
	nameSurface: string;
	headwords: Headword[];
	names: Headword[];
	kanji: KanjiRecord[];
}

const PACK_ORDER = ['jitendex-en', 'reikai-ja', 'jmdict-en', 'jmnedict-en'];
/** Display order of a headword's blocks: the Japanese dictionary reads first, then the English ones. */
const BLOCK_ORDER = ['reikai-ja', ...PACK_ORDER.filter((id) => id !== 'reikai-ja')];
const KANA_ONLY = /^[ぁ-ゟ゠-ヿ]+$/;
const HAN = /\p{Script=Han}/u;

const packRank = (id: string): number => {
	const i = PACK_ORDER.indexOf(id);
	return i < 0 ? PACK_ORDER.length : i;
};
const comparePacks = (a: string, b: string): number =>
	packRank(a) - packRank(b) || (a < b ? -1 : a > b ? 1 : 0);
const blockRank = (id: string): number => {
	const i = BLOCK_ORDER.indexOf(id);
	return i < 0 ? BLOCK_ORDER.length : i;
};
const compareBlocks = (a: string, b: string): number =>
	blockRank(a) - blockRank(b) || (a < b ? -1 : a > b ? 1 : 0);

/** The record's reading, or its expression when it has no reading and is all kana. */
export function canonicalReading(r: TermRecord): string {
	if (r[1]) return r[1];
	return KANA_ONLY.test(r[0]) ? r[0] : '';
}

export function primaryHeadword(e: Entry): Headword | undefined {
	return e.headwords[0] ?? e.names[0];
}

interface Unit {
	expression: string;
	reading: string;
	record: TermRecord;
	packId: string;
	exact: boolean;
	reasons: string[];
}

const ruleTokens = (rules: string): string[] => rules.split(/\s+/).filter(Boolean);

function chooseExpression(
	packId: string,
	reading: string,
	group: Hit[],
	expressions: string[],
	byPack: Map<string, Hit[]>
): { expression: string; reading: string } {
	if (expressions.length === 1) return { expression: expressions[0], reading };
	const matchedTexts = group.map((h) => h.matched);
	const byMatch = expressions.find((x) => matchedTexts.includes(x));
	if (byMatch !== undefined) return { expression: byMatch, reading };

	const others: Hit[] = [];
	for (const [id, hits] of byPack) if (id !== packId) others.push(...hits);
	const otherAtReading = others.filter((h) => canonicalReading(h.record) === reading);
	const byOthers = expressions.find((x) => otherAtReading.some((h) => h.record[0] === x));
	if (byOthers !== undefined) return { expression: byOthers, reading };

	const kanaMatch = matchedTexts.find((m) => KANA_ONLY.test(m));
	if (kanaMatch !== undefined) {
		const groupRules = new Set(group.flatMap((h) => ruleTokens(h.record[3])));
		const anchored = others.some(
			(h) =>
				h.record[0] === kanaMatch &&
				canonicalReading(h.record) === kanaMatch &&
				ruleTokens(h.record[3]).some((t) => groupRules.has(t))
		);
		if (anchored) return { expression: kanaMatch, reading: kanaMatch };
	}
	return { expression: expressions[0], reading };
}

/** One unit per distinct (pack, canonical reading, identical definitions) group. */
function toUnits(hits: Hit[]): Unit[] {
	const byPack = new Map<string, Hit[]>();
	for (const h of hits) {
		if (!byPack.has(h.packId)) byPack.set(h.packId, []);
		byPack.get(h.packId)!.push(h);
	}
	const units: Unit[] = [];
	for (const [packId, packHits] of byPack) {
		const groups = new Map<string, Hit[]>();
		for (const h of packHits) {
			// Without a reading the expression is the key, so distinct words never merge.
			const key = (canonicalReading(h.record) || h.record[0]) + '\u0000' + JSON.stringify(h.record[5]);
			if (!groups.has(key)) groups.set(key, []);
			groups.get(key)!.push(h);
		}
		for (const group of groups.values()) {
			const reading = canonicalReading(group[0].record);
			const expressions = [...new Set(group.map((h) => h.record[0]))];
			const chosen = chooseExpression(packId, reading, group, expressions, byPack);
			const record = group.find((h) => h.record[0] === chosen.expression)?.record ?? group[0].record;
			const rep = group.find((h) => h.exact) ?? group[0];
			units.push({
				expression: chosen.expression,
				reading: chosen.reading,
				record,
				packId,
				exact: rep.exact,
				reasons: rep.reasons
			});
		}
	}
	return units;
}

function findPack(packs: OpenPack[], id: string): OpenPack | undefined {
	return packs.find((p) => p.meta.id === id);
}

interface FreqData {
	reading?: string;
	frequency?: { value: number; displayValue?: string | number };
	value?: number;
	displayValue?: string | number;
}

async function frequencyOf(
	pack: OpenPack | undefined,
	expression: string,
	reading: string
): Promise<Headword['frequency']> {
	if (!pack) return null;
	const rows = ((await pack.get(expression))?.e ?? []) as MetaRecord[];
	const kanaOnly = KANA_ONLY.test(expression);
	const want = katakanaToHiragana(reading);
	const found: { value: number; display: string; kana: boolean }[] = [];
	for (const row of rows) {
		if (row[1] !== 'freq') continue;
		const data = row[2] as FreqData;
		let ok = false;
		if (data.reading !== undefined) ok = !!reading && katakanaToHiragana(data.reading) === want;
		else ok = kanaOnly;
		if (!ok) continue;
		const f = data.frequency ?? data;
		if (typeof f.value !== 'number') continue;
		const display = String(f.displayValue ?? f.value);
		found.push({ value: f.value, display, kana: display.includes('㋕') });
	}
	const pool = found.some((f) => !f.kana) ? found.filter((f) => !f.kana) : found;
	let best: (typeof found)[number] | undefined;
	for (const f of pool) if (!best || f.value < best.value) best = f;
	return best ? { value: best.value, display: best.display } : null;
}

async function pitchesOf(pack: OpenPack | undefined, expression: string, reading: string): Promise<number[]> {
	if (!pack || !reading) return [];
	const rows = ((await pack.get(expression))?.e ?? []) as MetaRecord[];
	const want = katakanaToHiragana(reading);
	const out: number[] = [];
	for (const row of rows) {
		if (row[1] !== 'pitch') continue;
		const data = row[2] as { reading?: string; pitches?: { position?: number }[] };
		if (!data.reading || katakanaToHiragana(data.reading) !== want) continue;
		for (const p of data.pitches ?? []) {
			if (typeof p.position === 'number' && !out.includes(p.position)) out.push(p.position);
		}
	}
	return out;
}

interface Built {
	headword: Headword;
	topScore: number;
	topPack: string;
}

async function buildHeadwords(
	hits: Hit[],
	packs: OpenPack[],
	isName: boolean
): Promise<Built[]> {
	const groups = new Map<string, { expression: string; reading: string; units: Unit[] }>();
	for (const u of toUnits(hits)) {
		const key = u.expression + '\u0000' + u.reading;
		if (!groups.has(key)) groups.set(key, { expression: u.expression, reading: u.reading, units: [] });
		groups.get(key)!.units.push(u);
	}
	const freqPack = findPack(packs, 'jpdb-freq');
	const pitchPack = findPack(packs, 'nhk-pitch');
	return Promise.all(
		[...groups.values()].map(async (g) => {
			const byPack = new Map<string, TermRecord[]>();
			for (const u of g.units) {
				if (!byPack.has(u.packId)) byPack.set(u.packId, []);
				byPack.get(u.packId)!.push(u.record);
			}
			if (byPack.has('jitendex-en')) byPack.delete('jmdict-en');
			// Headword ranking still follows the pack rank; only the displayed blocks put Japanese first.
			const topPack = [...byPack.keys()].sort(comparePacks)[0] ?? '';
			const topScore = Math.max(0, ...(byPack.get(topPack) ?? []).map((r) => r[4]));
			const blocks: Block[] = [...byPack.keys()].sort(compareBlocks).map((packId) => {
				const pack = findPack(packs, packId);
				const records = byPack.get(packId)!.map((r, i) => [r, i] as const);
				records.sort((a, b) => b[0][4] - a[0][4] || a[1] - b[1]);
				return {
					packId,
					title: pack?.meta.title ?? packId,
					revision: pack?.meta.revision ?? '',
					tags: pack?.tags ?? {},
					records: records.map((x) => x[0])
				};
			});
			const rep = g.units.find((u) => u.exact) ?? g.units[0];
			const [frequency, pitches] = await Promise.all([
				frequencyOf(freqPack, g.expression, g.reading),
				pitchesOf(pitchPack, g.expression, g.reading)
			]);
			const headword: Headword = {
				expression: g.expression,
				reading: g.reading,
				reasons: rep.reasons,
				exact: rep.exact,
				frequency,
				pitches,
				blocks,
				isName,
				collapsed: false
			};
			return { headword, topPack, topScore };
		})
	);
}

function sortBuilt(items: Built[]): Headword[] {
	const indexed = items.map((b, i) => [b, i] as const);
	indexed.sort(([a, ai], [b, bi]) => {
		const ha = a.headword;
		const hb = b.headword;
		if (ha.exact !== hb.exact) return ha.exact ? -1 : 1;
		const fa = ha.frequency?.value ?? Infinity;
		const fb = hb.frequency?.value ?? Infinity;
		if (fa !== fb) return fa < fb ? -1 : 1;
		const rank = packRank(a.topPack) - packRank(b.topPack);
		if (rank) return rank;
		if (a.topPack === b.topPack && a.topScore !== b.topScore) return b.topScore - a.topScore;
		return ai - bi;
	});
	return indexed.map(([b]) => b.headword);
}

async function kanjiOf(pack: OpenPack | undefined, expression: string): Promise<KanjiRecord[]> {
	if (!pack) return [];
	const chars = [...new Set([...expression].filter((c) => HAN.test(c)))];
	const rows = await Promise.all(chars.map((c) => pack.get(c)));
	const out: KanjiRecord[] = [];
	rows.forEach((v, i) => {
		const rec = (v?.e as KanjiRecord[] | undefined)?.find((r) => r[0] === chars[i]);
		if (rec) out.push(rec);
	});
	return out;
}

export async function buildEntry(
	surface: string,
	hits: Hit[],
	nameHits: Hit[],
	packs: OpenPack[]
): Promise<Entry> {
	const [main, named] = await Promise.all([
		buildHeadwords(hits, packs, false),
		buildHeadwords(nameHits, packs, true)
	]);
	const headwords = sortBuilt(main);
	const names = sortBuilt(named);
	for (const n of names) n.collapsed = headwords.length > 0;
	const primary = headwords[0] ?? names[0];
	const kanji = primary ? await kanjiOf(findPack(packs, 'kanjidic-en'), primary.expression) : [];
	return { surface, nameSurface: nameHits[0]?.matched ?? '', headwords, names, kanji };
}

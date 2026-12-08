// Entry model: groups lookup hits into headwords and attaches frequency, pitch and kanji.

import { katakanaToHiragana } from './deinflect.ts';
import { crossrefTarget } from './crossref.ts';
import { hitsForKey, memoGetter, NAMES_PACK_ID, type Getter } from './match.ts';
import { canonicalReading, KANA_ONLY } from './reading.ts';
import type { KanjiRecord, MetaRecord, OpenPack, TermRecord } from './types.ts';

export { canonicalReading } from './reading.ts';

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
	/** Records that only point at another word, with that word's records from the same pack. */
	crossRefs?: CrossRef[];
}

export interface CrossRef {
	recordIndex: number;
	target: string;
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

const CROSSREF_PACK = 'reikai-ja';
const exactly = (text: string) => ({ text, type: 0, reasons: [] as string[] });

/** Distinct definitions only: packs repeat a body under several keys. */
function distinct(records: TermRecord[]): TermRecord[] {
	const seen = new Set<string>();
	return records.filter((r) => {
		const key = r[0] + '\u0000' + r[1] + '\u0000' + JSON.stringify(r[5]);
		return !seen.has(key) && !!seen.add(key);
	});
}

/** One hop: the target's records are shown as they are, even if they are cross-refs too. */
async function crossRefsOf(
	pack: OpenPack | undefined,
	records: TermRecord[],
	get: Getter
): Promise<CrossRef[] | undefined> {
	if (!pack || pack.meta.id !== CROSSREF_PACK) return undefined;
	const found = await Promise.all(
		records.map(async (record, recordIndex) => {
			const target = crossrefTarget(record[5]);
			if (!target) return null;
			const hits = await hitsForKey(get, pack, exactly(target), true);
			return { recordIndex, target, records: distinct(hits.map((h) => h.record)) };
		})
	);
	const refs = found.filter((x): x is CrossRef => x !== null && x.records.length > 0);
	return refs.length ? refs : undefined;
}

/** Blocks in display order, records by score, with cross-refs resolved. */
function makeBlocks(byPack: Map<string, TermRecord[]>, packs: OpenPack[], get: Getter): Promise<Block[]> {
	return Promise.all(
		[...byPack.keys()].sort(compareBlocks).map(async (packId) => {
			const pack = findPack(packs, packId);
			const ranked = byPack.get(packId)!.map((r, i) => [r, i] as const);
			ranked.sort((a, b) => b[0][4] - a[0][4] || a[1] - b[1]);
			const records = ranked.map((x) => x[0]);
			const block: Block = {
				packId,
				title: pack?.meta.title ?? packId,
				revision: pack?.meta.revision ?? '',
				tags: pack?.tags ?? {},
				records
			};
			const crossRefs = await crossRefsOf(pack, records, get);
			if (crossRefs) block.crossRefs = crossRefs;
			return block;
		})
	);
}

/**
 * The headword for exactly (expression, reading), as saved: no deinflection, and the
 * expression is never swapped for another form. Null when no pack has the word.
 */
export async function lookupExact(
	expression: string,
	reading: string,
	packs: OpenPack[]
): Promise<Headword | null> {
	const kanaOnly = KANA_ONLY.test(expression);
	const want = reading || (kanaOnly ? expression : '');
	const wantKana = katakanaToHiragana(want);
	const readingMatches = (r: TermRecord) => katakanaToHiragana(canonicalReading(r)) === wantKana;
	const get = memoGetter();
	const terms = packs.filter((p) => p.meta.kind === 'terms' && p.meta.id !== NAMES_PACK_ID);
	const found = await Promise.all(
		terms.map(async (pack) => {
			const id = pack.meta.id;
			const byExpression = (await hitsForKey(get, pack, exactly(expression), true))
				.map((h) => h.record)
				.filter((r) => r[0] === expression && (!want || readingMatches(r)));
			const none: TermRecord[] = [];
			if (byExpression.length || !want) return { id, records: byExpression, kanji: none };
			const atReading = (await hitsForKey(get, pack, exactly(wantKana), true))
				.map((h) => h.record)
				.filter(readingMatches);
			const records = atReading.filter(
				(r) =>
					r[0] === expression || (KANA_ONLY.test(r[0]) && katakanaToHiragana(r[0]) === wantKana)
			);
			// Kept aside: other spellings of a kana-saved word, for the check below.
			const kanji = kanaOnly ? atReading.filter((r) => !records.includes(r)) : [];
			return { id, records, kanji };
		})
	);
	// A kana-saved word that one pack keys under kanji (例解 often does): keep that pack's
	// record when it shares a rule token with a match in another pack, as buildEntry merges
	// it under the kana headword. Unrelated homophones share no rules and stay out, and
	// spellings with the same text are shown once.
	const matchedRules = found.map((f) => f.records.flatMap((r) => ruleTokens(r[3])));
	for (const f of found) {
		if (!f.kanji.length) continue;
		const rules = new Set(matchedRules.filter((_, i) => found[i] !== f).flat());
		const texts = new Set(f.records.map((r) => JSON.stringify(r[5])));
		for (const r of f.kanji) {
			const text = JSON.stringify(r[5]);
			if (texts.has(text) || !ruleTokens(r[3]).some((t) => rules.has(t))) continue;
			texts.add(text);
			f.records.push(r);
		}
	}
	const byPack = new Map<string, TermRecord[]>();
	for (const { id, records } of found) if (records.length) byPack.set(id, distinct(records));
	if (byPack.has('jitendex-en')) byPack.delete('jmdict-en');
	if (!byPack.size) return null;
	const [blocks, frequency, pitches] = await Promise.all([
		makeBlocks(byPack, packs, get),
		frequencyOf(findPack(packs, 'jpdb-freq'), expression, want),
		pitchesOf(findPack(packs, 'nhk-pitch'), expression, want)
	]);
	return {
		expression,
		reading,
		reasons: [],
		exact: true,
		frequency,
		pitches,
		blocks,
		isName: false,
		collapsed: false
	};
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
	const get = memoGetter();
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
			const rep = g.units.find((u) => u.exact) ?? g.units[0];
			const [blocks, frequency, pitches] = await Promise.all([
				makeBlocks(byPack, packs, get),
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

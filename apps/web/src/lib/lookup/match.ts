// Finds the dictionary words at the start of a text: longest match across non-name packs, plus names.
import { deinflect, katakanaToHiragana, rulesMask } from './deinflect.ts';
import type { Candidate } from './deinflect.ts';
import { canonicalReading } from './entry.ts';
import type { Hit } from './entry.ts';
import { isBlankChar } from './scan.ts';
import type { OpenPack, ShardValue, TermRecord } from './types.ts';

export const NAMES_PACK_ID = 'jmnedict-en';
export const MAX_SCAN = 16;

export interface Match {
	/** Code points of the primary (non-name) match; 0 when only names matched. */
	length: number;
	hits: Hit[];
	/** Code points of the longest name match (>= length when > 0). */
	nameLength: number;
	nameHits: Hit[];
}

const KATAKANA = /[ァ-ヶヽヾ]/;

function accepts(cand: Candidate, record: TermRecord): boolean {
	return cand.type === 0 || (rulesMask(record[3]) & cand.type) !== 0;
}

/** One `pack.get` per pack and key within a matchText call. */
type Getter = (pack: OpenPack, key: string) => Promise<ShardValue<TermRecord> | undefined>;

function memoGetter(): Getter {
	const memo = new Map<OpenPack, Map<string, Promise<ShardValue<TermRecord> | undefined>>>();
	return (pack, key) => {
		let perPack = memo.get(pack);
		if (!perPack) memo.set(pack, (perPack = new Map()));
		let found = perPack.get(key);
		if (!found) {
			found = pack.get(key) as Promise<ShardValue<TermRecord> | undefined>;
			perPack.set(key, found);
		}
		return found;
	};
}

async function hitsForKey(
	get: Getter,
	pack: OpenPack,
	cand: Candidate,
	exact: boolean
): Promise<Hit[]> {
	const value = await get(pack, cand.text);
	if (!value) return [];
	const make = (record: TermRecord): Hit => ({
		packId: pack.meta.id,
		record,
		matched: cand.text,
		reasons: cand.reasons,
		exact
	});
	const hits = (value.e ?? []).filter((r) => accepts(cand, r)).map(make);
	const viaReading = (value.r ?? []).map(async (target) => {
		const t = await get(pack, target);
		return (t?.e ?? [])
			.filter((r) => canonicalReading(r) === cand.text && accepts(cand, r))
			.map(make);
	});
	const viaRedirect = (value.x ?? []).map(async (target) => {
		const t = await get(pack, target);
		return (t?.e ?? []).filter((r) => accepts(cand, r)).map(make);
	});
	const rest = await Promise.all([...viaReading, ...viaRedirect]);
	const seen = new Set(hits.map((h) => h.record));
	for (const group of rest) {
		for (const h of group) {
			if (!seen.has(h.record)) {
				seen.add(h.record);
				hits.push(h);
			}
		}
	}
	return hits;
}

async function hitsForCandidates(get: Getter, packs: OpenPack[], cands: Candidate[], exactOnlyOriginal: boolean) {
	const lists = await Promise.all(
		packs.flatMap((pack) =>
			cands.map((c) => hitsForKey(get, pack, c, exactOnlyOriginal && c.reasons.length === 0))
		)
	);
	return lists.flat();
}

async function primaryAt(get: Getter, prefix: string, packs: OpenPack[]): Promise<Hit[]> {
	const hits = await hitsForCandidates(get, packs, deinflect(prefix), true);
	if (hits.length || !KATAKANA.test(prefix)) return hits;
	const hira = katakanaToHiragana(prefix);
	return hitsForCandidates(get, packs, deinflect(hira), false);
}

function nameAt(get: Getter, prefix: string, packs: OpenPack[]): Promise<Hit[]> {
	return hitsForCandidates(get, packs, [{ text: prefix, type: 0, reasons: [] }], true);
}

/** `text` is up to 16 code points starting at the tapped character. Null when no pack matched. */
export async function matchText(text: string, packs: OpenPack[]): Promise<Match | null> {
	// No dictionary key contains punctuation or whitespace, so nothing past the first blank can match.
	const scanned = [...text].slice(0, MAX_SCAN);
	const blank = scanned.findIndex(isBlankChar);
	const chars = blank < 0 ? scanned : scanned.slice(0, blank);
	const get = memoGetter();
	const terms = packs.filter((p) => p.meta.kind === 'terms');
	const main = terms.filter((p) => p.meta.id !== NAMES_PACK_ID);
	const names = terms.filter((p) => p.meta.id === NAMES_PACK_ID);
	// Conjugated text is longer than its key, so primary prefixes are bounded only by the text;
	// pack.get rejects over-long candidate keys cheaply. Names are not deinflected.
	const mainMax = main.length ? chars.length : 0;
	const namesMax = Math.min(chars.length, Math.max(0, ...names.map((p) => p.meta.maxKeyLength)));

	const lengths = (max: number) => Array.from({ length: max }, (_, i) => max - i);
	const [primary, named] = await Promise.all([
		Promise.all(
			lengths(mainMax).map(async (len) => ({ len, hits: await primaryAt(get, chars.slice(0, len).join(''), main) }))
		),
		Promise.all(
			lengths(namesMax).map(async (len) => ({ len, hits: await nameAt(get, chars.slice(0, len).join(''), names) }))
		)
	]);
	const best = primary.find((p) => p.hits.length > 0);
	const length = best?.len ?? 0;
	const bestName = named.find((n) => n.hits.length > 0 && n.len >= Math.max(length, 1));
	if (!best && !bestName) return null;
	return {
		length,
		hits: best?.hits ?? [],
		nameLength: bestName?.len ?? 0,
		nameHits: bestName?.hits ?? []
	};
}

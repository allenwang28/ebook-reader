// Reading helpers shared by match.ts and entry.ts (a leaf module, so neither imports the other).
import type { TermRecord } from './types.ts';

export const KANA_ONLY = /^[ぁ-ゟ゠-ヿ]+$/;

/** The record's reading, or its expression when it has no reading and is all kana. */
export function canonicalReading(r: TermRecord): string {
	if (r[1]) return r[1];
	return KANA_ONLY.test(r[0]) ? r[0] : '';
}

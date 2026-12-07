// Pitch-accent helpers: mora splitting and per-mora high/low.

const SMALL = new Set([...'ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ']);

/** Splits kana into morae: small kana join the previous kana; っ ッ ー stand alone. */
export function morae(kana: string): string[] {
	const out: string[] = [];
	for (const ch of kana) {
		if (SMALL.has(ch) && out.length > 0) out[out.length - 1] += ch;
		else out.push(ch);
	}
	return out;
}

/** One boolean per mora. 0: first low, rest high; 1: first high, rest low; n: morae 2..n high. */
export function pitchHighs(kana: string, position: number): boolean[] {
	const count = morae(kana).length;
	return Array.from({ length: count }, (_, i) => {
		if (position === 0) return i > 0;
		if (position === 1) return i === 0;
		return i > 0 && i < position;
	});
}

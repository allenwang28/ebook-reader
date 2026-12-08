// FSRS-6 memory model, from the published formulas. Rounding to 8 decimals mirrors the
// reference implementation the golden vectors come from, so every device gets the same result.
import { MAX_INTERVAL, RETENTION, W } from './config.ts';

export type Grade = 1 | 2 | 3 | 4;
export interface Memory {
	s: number;
	d: number;
}

const S_MIN = 0.001;
const S_MAX = 36500;
const round8 = (x: number) => Math.round(x * 1e8) / 1e8;
const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi);

const DECAY = -W[20];
const FACTOR = round8(Math.exp(Math.log(0.9) / DECAY) - 1);
const INTERVAL_MODIFIER = round8((Math.pow(RETENTION, 1 / DECAY) - 1) / FACTOR);

const initDifficulty = (g: Grade) => round8(W[4] - Math.exp((g - 1) * W[5]) + 1);

export const isGrade = (g: unknown): g is Grade => g === 1 || g === 2 || g === 3 || g === 4;

export function initMemory(g: Grade): Memory {
	return { s: Math.max(W[g - 1], 0.1), d: clamp(initDifficulty(g), 1, 10) };
}

export function retrievability(elapsedDays: number, s: number): number {
	return round8(Math.pow(1 + (FACTOR * elapsedDays) / s, DECAY));
}

function nextDifficulty(d: number, g: Grade): number {
	const delta = -W[6] * (g - 3);
	const next = d + round8((delta * (10 - d)) / 9);
	return clamp(round8(W[7] * initDifficulty(4) + (1 - W[7]) * next), 1, 10);
}

function shortTermStability(s: number, g: Grade): number {
	const sinc = Math.pow(s, -W[19]) * Math.exp(W[17] * (g - 3 + W[18]));
	return round8(clamp(s * (g >= 2 ? Math.max(sinc, 1) : sinc), S_MIN, S_MAX));
}

function recallStability(d: number, s: number, r: number, g: Grade): number {
	const hard = g === 2 ? W[15] : 1;
	const easy = g === 4 ? W[16] : 1;
	const grow =
		Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp((1 - r) * W[10]) - 1) * hard * easy;
	return round8(clamp(s * (1 + grow), S_MIN, S_MAX));
}

function forgetStability(d: number, s: number, r: number): number {
	const forgot = round8(
		clamp(
			W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp((1 - r) * W[14]),
			S_MIN,
			S_MAX
		)
	);
	return Math.min(Math.max(round8(s / Math.exp(W[17] * W[18])), S_MIN), forgot);
}

/**
 * Memory after grading `g`, `elapsedDays` (fractional) after the previous review.
 * `shortTerm` selects the same-day formula; the caller decides when it applies.
 */
export function nextMemory(m: Memory, g: Grade, elapsedDays: number, shortTerm: boolean): Memory {
	let s: number;
	if (shortTerm) s = shortTermStability(m.s, g);
	else {
		const r = retrievability(elapsedDays, m.s);
		s = g === 1 ? forgetStability(m.d, m.s, r) : recallStability(m.d, m.s, r, g);
	}
	return { s, d: nextDifficulty(m.d, g) };
}

/** Whole days until retrievability falls to RETENTION, within [1, MAX_INTERVAL]. */
export function intervalDays(s: number): number {
	return Math.min(Math.max(1, Math.round(s * INTERVAL_MODIFIER)), MAX_INTERVAL);
}

// Practice settings. Constants for now; there is no settings UI.

/** FSRS-6 default parameters (21 weights; W[20] is the decay). */
export const W: readonly number[] = Object.freeze([
	0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
	0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542
]);
export const RETENTION = 0.9;
export const MAX_INTERVAL = 365;
export const NEW_CAP = 10;
export const SESSION_SIZE = 20;
export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;
export const LEARN_STEPS_MS: readonly number[] = Object.freeze([1 * MINUTE_MS, 10 * MINUTE_MS]);
export const RELEARN_STEP_MS = 10 * MINUTE_MS;
export const RELEARN_HARD_MS = 15 * MINUTE_MS;
export const LEARN_AHEAD_MS = 20 * MINUTE_MS;
export const LEECH_LAPSES = 8;
export const DAY_START_HOUR = 4;

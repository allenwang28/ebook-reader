import { canonicalUtcNow } from './types.ts';

let last = 0;

/** A canonical UTC timestamp, strictly increasing within this page even within one millisecond. */
export function nextLocalTimestamp(): string {
	last = Math.max(Date.now(), last + 1);
	return canonicalUtcNow(new Date(last));
}

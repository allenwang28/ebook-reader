// The "N due" badge count: recomputed when words change, when the page becomes visible,
// and by one timer set for the next moment the count can change on its own.
import { readable, type Readable } from 'svelte/store';
import { records, type FoldedRecord } from '../sync/index.ts';
import { buildQueue, dueCount, nextWakeAt } from './queue.ts';

export function createDueCountStore(
	words: Readable<Map<string, FoldedRecord>>,
	now: () => number = Date.now
): Readable<number> {
	return readable(0, (set) => {
		let rows = new Map<string, FoldedRecord>();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const recount = () => {
			clearTimeout(timer);
			const t = now();
			set(dueCount(buildQueue(rows, t)));
			timer = setTimeout(recount, Math.max(0, nextWakeAt(rows, t) - t));
		};
		const onVisible = () => {
			if (document.visibilityState === 'visible') recount();
		};
		const stop = words.subscribe((next) => {
			rows = next;
			recount();
		});
		if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
		return () => {
			stop();
			clearTimeout(timer);
			if (typeof document !== 'undefined')
				document.removeEventListener('visibilitychange', onVisible);
		};
	});
}

export const dueCountStore = createDueCountStore(records('word'));

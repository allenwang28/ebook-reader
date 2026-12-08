// Practice writes: append/set entries on the word record, through the sync outbox.
import { getDeviceId, nextLocalTimestamp, write } from '../sync/index.ts';
import type { Grade } from './fsrs.ts';

async function writeWord(key: string, op: 'set' | 'append', data: Record<string, unknown>) {
	const id = crypto.randomUUID();
	const device = await getDeviceId();
	await write([{ id, at: nextLocalTimestamp(), device, type: 'word', key, op, data }]);
	return id;
}

/** Appends a review; returns its entry id (the undo target). */
export function recordReview(key: string, grade: Grade, front: string | null): Promise<string> {
	return writeWord(key, 'append', { kind: 'review', grade, app: 'reader', front });
}

export async function recordUndo(key: string, target: string): Promise<void> {
	await writeWord(key, 'append', { kind: 'undo', target });
}

export async function setSuspended(key: string, suspended: boolean): Promise<void> {
	await writeWord(key, 'set', { suspended });
}

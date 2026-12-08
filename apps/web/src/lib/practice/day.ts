// Study days start at DAY_START_HOUR local time. Local calendar arithmetic keeps 04:00
// across daylight-saving changes.
import { DAY_START_HOUR } from './config.ts';

const at4 = (y: number, m: number, d: number) => new Date(y, m, d, DAY_START_HOUR).getTime();

/** The most recent study-day start at or before `ms`. */
export function studyDayStart(ms: number): number {
	const d = new Date(ms);
	const start = at4(d.getFullYear(), d.getMonth(), d.getDate());
	return start <= ms ? start : at4(d.getFullYear(), d.getMonth(), d.getDate() - 1);
}

export function addStudyDays(dayStartMs: number, n: number): number {
	const d = new Date(dayStartMs);
	return at4(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

export const nextDayStart = (ms: number) => addStudyDays(studyDayStart(ms), 1);

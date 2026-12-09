// What a card shows: which real sentence is on the front, and the back's context lines.
import { sortedHistory, type FoldedRecord, type HistoryItem } from '../sync/index.ts';
import { DAY_MS, MINUTE_MS } from './config.ts';
import { studyDayStart } from './day.ts';
import { dueAt, type Replayed } from './replay.ts';

export interface Front {
	itemId: string | null;
	sentence: string;
	mark: [number, number] | null;
	wordBelow: boolean;
}
export interface Source {
	app: 'reader' | 'video' | 'vn';
	title: string;
	lastAt: number;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const isContext = (h: HistoryItem) => h.data.kind === 'saved' || h.data.kind === 'seen';

export function expressionOf(record: FoldedRecord): string {
	return text(record.fields.expression?.value) || record.key.split('\0')[0];
}

/** Saved and seen items with a sentence, oldest first, one per distinct sentence. */
function candidates(record: FoldedRecord): HistoryItem[] {
	const out = new Map<string, HistoryItem>();
	for (const h of sortedHistory(record)) {
		const sentence = text(h.data.sentence);
		if (isContext(h) && sentence && !out.has(sentence)) out.set(sentence, h);
	}
	return [...out.values()];
}

function find(sentence: string, word: string): [number, number] | null {
	const i = word ? sentence.indexOf(word) : -1;
	return i < 0 ? null : [i, i + word.length];
}

export function pickFront(record: FoldedRecord, r: Replayed): Front {
	const expression = expressionOf(record);
	const items = candidates(record);
	if (!items.length)
		return { itemId: null, sentence: expression, mark: [0, expression.length], wordBelow: false };
	let index = r.reviewCount % items.length;
	const previous = r.lastFrontId ? record.history[r.lastFrontId] : undefined;
	if (previous && text(previous.data.sentence) === text(items[index].data.sentence))
		index = (index + 1) % items.length;
	const item = items[index];
	const sentence = text(item.data.sentence);
	const mark = find(sentence, text(item.data.surface)) ?? find(sentence, expression);
	return { itemId: item.id, sentence, mark, wordBelow: !mark };
}

export function otherSentences(record: FoldedRecord, front: Front): string[] {
	return candidates(record)
		.map((h) => text(h.data.sentence))
		.filter((s) => s !== front.sentence);
}

export function sourcesOf(record: FoldedRecord): Source[] {
	const latest = new Map<string, Source>();
	for (const h of sortedHistory(record)) {
		const title = text(h.data.book);
		if (!isContext(h) || !title) continue;
		const app = h.data.app === 'video' ? 'video' : h.data.app === 'vn' ? 'vn' : 'reader';
		latest.set(app + '\0' + title, { app, title, lastAt: Date.parse(h.at) });
	}
	return [...latest.values()].sort((a, b) => b.lastAt - a.lastAt);
}

export const lookedUpAgain = (record: FoldedRecord) =>
	Object.values(record.history).filter((h) => h.data.kind === 'seen').length;

const oneDecimal = (x: number) => String(Math.round(x * 10) / 10);

export function formatInterval(ms: number): string {
	if (ms < 60 * MINUTE_MS) return oneDecimal(ms / MINUTE_MS) + 'm';
	if (ms < DAY_MS) return oneDecimal(ms / (60 * MINUTE_MS)) + 'h';
	const days = Math.round(ms / DAY_MS);
	if (days < 30) return days + 'd';
	if (days < 365) return oneDecimal(days / 30) + 'mo';
	return oneDecimal(days / 365) + 'y';
}

const calendarDay = (ms: number) => {
	const d = new Date(ms);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** "today, 4:00 AM", "tomorrow, …" or "Jan 14, …" by local calendar date, for the done screen. */
export function nextCardText(atMs: number, nowMs: number): string {
	const time = new Date(atMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	const today = calendarDay(nowMs);
	const day = calendarDay(atMs);
	if (day === today) return `today, ${time}`;
	const tomorrow = new Date(today);
	tomorrow.setDate(tomorrow.getDate() + 1);
	if (day === tomorrow.getTime()) return `tomorrow, ${time}`;
	return new Date(atMs).toLocaleDateString([], { month: 'short', day: 'numeric' }) + `, ${time}`;
}

/** How long until a card graded into `next` comes back, as shown on its button. */
export function previewMs(next: Replayed, nowMs: number): number {
	return next.state === 'review'
		? (next.intervalDays ?? 0) * DAY_MS
		: (next.stepDueAt ?? nowMs) - nowMs;
}

/** The word list's state line: "new", "learning", "due today", "due tomorrow", "due in 3 days". */
export function dueText(r: Replayed, nowMs: number): string {
	if (r.state === 'new') return 'new';
	if (r.state !== 'review') return 'learning';
	const due = dueAt(r)!;
	if (due <= nowMs) return 'due today';
	const days = Math.round((studyDayStart(due) - studyDayStart(nowMs)) / DAY_MS);
	return days <= 1 ? 'due tomorrow' : `due in ${days} days`;
}

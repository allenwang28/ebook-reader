import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.TZ = 'America/Los_Angeles';
const { addStudyDays, nextDayStart, studyDayStart } = await import('./day.ts');
const local = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

test('03:59 belongs to the previous study day', () => {
	assert.equal(studyDayStart(local(2026, 12, 8, 3, 59)), local(2026, 12, 7, 4));
	assert.equal(studyDayStart(local(2026, 12, 8, 4, 0)), local(2026, 12, 8, 4));
	assert.equal(studyDayStart(local(2026, 12, 8, 23, 0)), local(2026, 12, 8, 4));
	assert.equal(nextDayStart(local(2026, 12, 8, 3, 59)), local(2026, 12, 8, 4));
	assert.equal(nextDayStart(local(2026, 12, 8, 23, 0)), local(2026, 12, 9, 4));
});

test('addStudyDays across the March DST change lands on 04:00 local', () => {
	const start = local(2027, 3, 13, 4);
	const later = addStudyDays(start, 2);
	assert.equal(later, local(2027, 3, 15, 4));
	assert.equal(new Date(later).getHours(), 4);
	assert.equal(later - start, 2 * 86_400_000 - 3_600_000);
	assert.equal(new Date(addStudyDays(local(2027, 11, 6, 4), 1)).getHours(), 4);
});

// Synthetic word records for practice tests.
export const T0 = Date.UTC(2026, 0, 5, 12, 0, 0);
export const MIN = 60_000;
export const DAY = 86_400_000;
export const iso = (ms) => new Date(ms).toISOString();

let seq = 0;
/** history: [{ kind, at (ms), id?, ...data }] */
export function mkWord(key, history = [], fields = {}) {
	const stamp = { at: iso(T0 - DAY), id: 'f-' + key };
	const record = { type: 'word', key, fields: {}, history: {} };
	for (const [name, value] of Object.entries({ saved: true, ...fields }))
		record.fields[name] = { value, stamp };
	for (const { at, id = `h${String(++seq).padStart(5, '0')}`, ...data } of history)
		record.history[id] = { at: iso(at), id, data };
	return record;
}
export const review = (grade, at, extra = {}) => ({ kind: 'review', grade, at, front: null, ...extra });
export const rowsOf = (...records) => new Map(records.map((r) => [r.key, r]));

/** A copy of `rows` with one more history item on `key`. */
export function withItem(rows, key, item) {
	const old = rows.get(key);
	const { at, id = `h${String(++seq).padStart(5, '0')}`, ...data } = item;
	const record = { ...old, history: { ...old.history, [id]: { at: iso(at), id, data } } };
	return new Map(rows).set(key, record);
}
export function withField(rows, key, name, value, at) {
	const old = rows.get(key);
	const record = {
		...old,
		fields: { ...old.fields, [name]: { value, stamp: { at: iso(at), id: 'f' + ++seq } } }
	};
	return new Map(rows).set(key, record);
}

// Detects entries that only point at another word ("X ⇨ Y。") in a monolingual pack's
// structured content, so the target's definition can be shown in their place.
// Data flags in these packs are empty strings: test key presence, never truthiness.

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const flag = (n: unknown, key: string) => isNode(n) && isNode(n.data) && Object.hasOwn(n.data, key);
const kids = (n: unknown): unknown[] => {
	const c = Array.isArray(n) ? n : isNode(n) ? n.content : undefined;
	return Array.isArray(c) ? c : c === undefined ? [] : [c];
};

function text(n: unknown): string {
	if (typeof n === 'string') return n;
	return kids(n).map(text).join('');
}

function find(n: unknown, test: (n: Node) => boolean, depth = 0): Node | null {
	if (depth > 64) return null;
	if (isNode(n) && test(n)) return n;
	for (const c of kids(n)) {
		const hit = find(c, test, depth + 1);
		if (hit) return hit;
	}
	return null;
}

const isArrow = (n: Node) => flag(n, 'gaiji') && text(n).trim() === '⇨';
const isFiller = (n: unknown) =>
	(typeof n === 'string' || (isNode(n) && !find(n, (x) => x.tag === 'a'))) &&
	/^[\s。、.,]*$/.test(text(n));

/** The target word of a pure cross-ref record, else null. */
export function crossrefTarget(definitions: unknown[]): string | null {
	const main = find(
		definitions.map((d) => (isNode(d) && d.type === 'structured-content' ? d.content : null)),
		(n) => flag(n, 'main')
	);
	if (!main) return null;
	const parts = kids(main).filter((c) => !(typeof c === 'string' && !c.trim()));
	if (parts.length !== 1 || !flag(parts[0], 'meaning')) return null;
	const inner = kids(parts[0]);
	const refs = inner.filter((c) => flag(c, 'ref'));
	if (refs.length !== 1 || !inner.every((c) => c === refs[0] || isFiller(c))) return null;
	const ref = refs[0];
	if (!find(ref, isArrow)) return null;
	for (const a of kids(ref)) {
		if (!isNode(a) || a.tag !== 'a' || find(a, isArrow)) continue;
		const href = typeof a.href === 'string' ? a.href : '';
		return (href.startsWith('?') && new URLSearchParams(href.slice(1)).get('query')) || null;
	}
	return null;
}

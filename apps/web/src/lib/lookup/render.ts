// Safe rendering of Yomitan definitions (plain strings and structured content) through a minimal DOM.

export interface MiniEl {
	setAttribute(name: string, value: string): void;
	appendChild(child: unknown): unknown;
}
export interface MiniDoc {
	createElement(tag: string): MiniEl;
	createTextNode(text: string): unknown;
}

const ALLOWED_TAGS = new Set(
	'div span ol ul li ruby rt rp table thead tbody tfoot tr td th br details summary'.split(' ')
);
// Counts nested arrays as well as elements.
const MAX_DEPTH = 64;

// At most 3 integer digits so a pack can't blow up layout.
const NUM = '\\d{1,3}(?:\\.\\d{1,3})?';
const STYLE_RULES: [string, string, RegExp][] = [
	['fontWeight', 'font-weight', /^(?:normal|bold|bolder|lighter|[1-9]00)$/],
	['fontStyle', 'font-style', /^(?:normal|italic|oblique)$/],
	['fontSize', 'font-size', new RegExp(`^${NUM}(?:em|%)$`)],
	[
		'textDecorationLine',
		'text-decoration-line',
		/^(?:none|(?:underline|overline|line-through)(?: (?:underline|overline|line-through))*)$/
	],
	['verticalAlign', 'vertical-align', /^(?:baseline|sub|super|top|middle|bottom|text-top|text-bottom)$/],
	[
		'listStyleType',
		'list-style-type',
		/^(?:none|disc|circle|square|decimal|decimal-leading-zero|lower-alpha|upper-alpha|lower-roman|upper-roman|"[^"\\;{}\u0000-\u001f\u007f]{1,8}")$/
	],
	['marginLeft', 'margin-left', new RegExp(`^${NUM}em$`)],
	['paddingLeft', 'padding-left', new RegExp(`^${NUM}em$`)]
];
// Attribute names the DOM would reject (setAttribute throws) or that could break serialization.
const BAD_KEY = /[\s"'<>/=\u0000-\u001f\u007f]/;

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function styleAttr(style: unknown): string {
	if (!isObj(style)) return '';
	const parts: string[] = [];
	for (const [key, css, re] of STYLE_RULES) {
		const v = style[key];
		if (typeof v === 'string' && re.test(v.trim())) parts.push(`${css}:${v.trim()}`);
	}
	return parts.join(';');
}

function setAttr(el: MiniEl, name: string, value: string): void {
	try {
		el.setAttribute(name, value);
	} catch {
		// invalid attribute name for this DOM; skip
	}
}

/** The credit line some packs append to every entry. */
const isAttribution = (node: Record<string, unknown>) =>
	isObj(node.data) && node.data.content === 'attribution';

function renderNode(node: unknown, doc: MiniDoc, depth: number): unknown[] {
	if (depth > MAX_DEPTH) return [];
	if (typeof node === 'string') return [doc.createTextNode(node)];
	if (Array.isArray(node)) return node.flatMap((n) => renderNode(n, doc, depth + 1));
	if (!isObj(node) || typeof node.tag !== 'string') return [];
	if (isAttribution(node)) return [];
	const tag = node.tag === 'a' ? 'span' : node.tag;
	if (node.tag === 'img') return [];
	if (!ALLOWED_TAGS.has(tag)) return renderNode(node.content, doc, depth + 1);

	const el = doc.createElement(tag);
	if (typeof node.lang === 'string') setAttr(el, 'lang', node.lang);
	if (typeof node.title === 'string') setAttr(el, 'title', node.title);
	if (tag === 'td' || tag === 'th') {
		for (const k of ['colSpan', 'rowSpan'] as const) {
			const v = node[k];
			if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 1000) {
				setAttr(el, k.toLowerCase(), String(v));
			}
		}
	}
	if (isObj(node.data)) {
		for (const [k, v] of Object.entries(node.data)) {
			if (k === '' || BAD_KEY.test(k)) continue;
			if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
				setAttr(el, `data-sc-${k}`, String(v));
			}
		}
	}
	const style = styleAttr(node.style);
	if (style) setAttr(el, 'style', style);
	if (tag !== 'br') {
		for (const child of renderNode(node.content, doc, depth + 1)) el.appendChild(child);
	}
	return [el];
}

/** Strings and `text` items become text nodes; structured content becomes elements; anything else is ignored. */
export function renderDefinitions(defs: unknown[], doc: MiniDoc): unknown[] {
	const out: unknown[] = [];
	for (const d of defs) {
		if (typeof d === 'string') out.push(doc.createTextNode(d));
		else if (isObj(d) && d.type === 'text' && typeof d.text === 'string') {
			out.push(doc.createTextNode(d.text));
		} else if (isObj(d) && d.type === 'structured-content') {
			out.push(...renderNode(d.content, doc, 0));
		}
	}
	return out;
}

/** Tag pills; names split on ASCII space only (Jitendex tag names contain U+00A0). */
export function renderTags(
	tags: string | null,
	notes: Record<string, [string, string]>,
	doc: MiniDoc
): unknown[] {
	if (!tags) return [];
	return tags
		.split(' ')
		.filter((t) => t !== '')
		.map((name) => {
			const el = doc.createElement('span');
			el.setAttribute('class', 'lookup-tag');
			const note = Object.hasOwn(notes, name) ? notes[name]?.[1] : undefined;
			if (note) el.setAttribute('title', note);
			el.appendChild(doc.createTextNode(name));
			return el;
		});
}

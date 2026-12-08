// Synthetic definition ASTs shaped like a Japanese monolingual pack's entries (invented words only).
// Data flags are empty strings, exactly like the real packs.
const span = (content, data) => (data ? { tag: 'span', content, data } : { tag: 'span', content });
const div = (content, data) => ({ tag: 'div', content, data });
const arrow = () => ({
	tag: 'a',
	href: '?query=legend&wildcards=off',
	content: [span([span('⇨', { img: '', gaiji: '', class: 'gaiji' })], { red: '' })]
});
const link = (word) => ({ tag: 'a', href: `?query=${word}&wildcards=off`, content: [span(word)] });
const head = (word) => div([span([span(word)], { headword: '' })], { head2: '' });
const wrap = (word, main) => [
	{
		type: 'structured-content',
		content: [span([span([div([head(word), main], { 'dic-item': '' })], { body: '' })], { html: '' })]
	}
];

/** "word ⇨ target。" and nothing else. */
export const pureCrossref = (word, target) =>
	wrap(
		word,
		div([div([span([arrow(), span(' '), link(target)], { ref: '' }), span('。')], { meaning: '', id: 'm1' })], {
			main: '',
			class: 'main'
		})
	);

/** A full entry: a real meaning, then a trailing "see also" pointing at `target`. */
export const fullEntryWithSeeAlso = (word, meaning, target) =>
	wrap(
		word,
		div(
			[
				div([span(meaning)], { meaning: '', id: 'm1' }),
				div([span([arrow(), span(' '), link(target)], { ref: '' })], { meaning: '', id: 'm2' })
			],
			{ main: '', class: 'main' }
		)
	);

/** One meaning that has its own text before the arrow. */
export const meaningWithArrow = (word, meaning, target) =>
	wrap(
		word,
		div([div([span(meaning), span([arrow(), link(target)], { ref: '' })], { meaning: '' })], { main: '' })
	);

export const plainEntry = (word, meaning) =>
	wrap(word, div([div([span(meaning)], { meaning: '' })], { main: '' }));

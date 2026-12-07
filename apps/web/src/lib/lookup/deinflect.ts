// Japanese deinflection: an original rule table (suffix rewriting with type masks), written from
// scratch from the grammar. Candidates chain breadth-first; each step is one suffix rewrite.

export const RULE = { v1: 1, v5: 2, vs: 4, vk: 8, vz: 16, adjI: 32 } as const;

// Internal types: the form a candidate text is claimed to be, so a rule can only follow rules that
// make sense before it. They never match dictionary records and are not returned.
const TE = 64; // te/de-form: 食べて
const TA = 128; // ta/da-form: 食べた
const MASU = 256; // masu-stem: 食べ
const RECORD_MASK = 63;
const MAX_DEPTH = 6;

export interface Candidate {
  text: string;
  /** Bitmask of RULE types; 0 means the original text, which matches any record. */
  type: number;
  reasons: string[];
}

/** [fromSuffix, toSuffix, requires, yields, reason]. A rule applies to the original text, or to a
 * candidate whose type shares a bit with `requires`; the result has type `yields`. */
type Rule = readonly [string, string, number, number, string];

const { v1, v5, vs, vk, vz, adjI } = RULE;
const rules: Rule[] = [];
const add = (from: string, to: string, requires: number, yields: number, reason: string) => {
  rules.push([from, to, requires, yields, reason]);
};

// Godan endings: dictionary ending, then i/a/e/o stems, te-form, ta-form.
const GODAN: ReadonlyArray<readonly [string, string, string, string, string, string, string]> = [
  ['う', 'い', 'わ', 'え', 'お', 'って', 'った'],
  ['く', 'き', 'か', 'け', 'こ', 'いて', 'いた'],
  ['ぐ', 'ぎ', 'が', 'げ', 'ご', 'いで', 'いだ'],
  ['す', 'し', 'さ', 'せ', 'そ', 'して', 'した'],
  ['つ', 'ち', 'た', 'て', 'と', 'って', 'った'],
  ['ぬ', 'に', 'な', 'ね', 'の', 'んで', 'んだ'],
  ['ぶ', 'び', 'ば', 'べ', 'ぼ', 'んで', 'んだ'],
  ['む', 'み', 'ま', 'め', 'も', 'んで', 'んだ'],
  ['る', 'り', 'ら', 'れ', 'ろ', 'って', 'った']
];

// ---- te / ta forms
add('て', 'る', TE, v1, 'te-form');
add('た', 'る', TA, v1, 'past');
for (const [u, , , , , te, ta] of GODAN) {
  add(te, u, TE, v5, 'te-form');
  add(ta, u, TA, v5, 'past');
}
for (const k of ['行', 'い', '逝', '往', 'ゆ']) { // 行く and its kin: って/った, not く
  add(`${k}って`, `${k}く`, TE, v5, 'te-form');
  add(`${k}った`, `${k}く`, TA, v5, 'past');
}
for (const k of ['問', '請', '乞', '恋', '訪', '宣', 'と', 'こ']) { // 問う: うて/うた
  add(`${k}うて`, `${k}う`, TE, v5, 'te-form');
  add(`${k}うた`, `${k}う`, TA, v5, 'past');
}
add('して', 'する', TE, vs, 'te-form');
add('した', 'する', TA, vs, 'past');
add('きて', 'くる', TE, vk, 'te-form');
add('きた', 'くる', TA, vk, 'past');
add('来て', '来る', TE, vk, 'te-form');
add('来た', '来る', TA, vk, 'past');
add('たら', 'た', TA | TE | v1 | v5 | adjI, TA, 'conditional');
add('だら', 'だ', TA | TE | v1 | v5 | adjI, TA, 'conditional');
add('たり', 'た', TA | TE | v1 | v5 | adjI, TA, 'tari');
add('だり', 'だ', TA | TE | v1 | v5 | adjI, TA, 'tari');

// ---- auxiliaries built on the te-form (the auxiliary itself conjugates, so it chains)
for (const [aux, te] of [
  ['ている', 'て'], ['てる', 'て'], ['でいる', 'で'], ['でる', 'で'],
  ['てしまう', 'て'], ['でしまう', 'で'], ['ておく', 'て'], ['でおく', 'で'],
  ['てください', 'て'], ['でください', 'で']
] as const) {
  add(aux, te, v1 | v5, TE, 'te-aux');
}
for (const [aux, te] of [
  ['ちゃう', 'て'], ['じゃう', 'で'], ['ちまう', 'て'], ['じまう', 'で'], ['とく', 'て'], ['どく', 'で']
] as const) {
  add(aux, te, v5, TE, 'contracted te-aux');
}

// ---- negative (ない behaves as an i-adjective, so chaining reuses ADJI)
add('ない', 'る', adjI, v1, 'negative');
for (const [u, , a] of GODAN) add(`${a}ない`, u, adjI, v5, 'negative');
add('しない', 'する', adjI, vs, 'negative');
add('せない', 'する', adjI, vs, 'negative');
add('さない', 'する', adjI, vs, 'negative');
add('こない', 'くる', adjI, vk, 'negative');
add('来ない', '来る', adjI, vk, 'negative');
add('ない', 'ある', adjI, v5, 'negative');
add('なかった', 'ない', TA | adjI, adjI, 'past');
for (const f of ['ないで', 'なくて', 'なければ', 'なきゃ', 'なくちゃ', 'なくては', 'なくても']) {
  add(f, 'ない', 0, adjI, 'negative form');
}
for (const f of ['ず', 'ずに']) add(f, 'ない', 0, adjI, 'literary negative');
for (const f of ['ぬ', 'ん']) {
  add(f, 'る', 0, v1, 'literary negative');
  for (const [u, , a] of GODAN) add(`${a}${f}`, u, 0, v5, 'literary negative');
  add(`せ${f}`, 'する', 0, vs, 'literary negative');
  add(`こ${f}`, 'くる', 0, vk, 'literary negative');
}

// ---- masu-stem and polite
for (const f of ['ます', 'ません', 'ました', 'ませんでした', 'ましょう', 'まして', 'なさい']) {
  add(f, '', v1 | v5 | vs | vk | vz | adjI | MASU, MASU, f.startsWith('な') ? 'imperative' : 'polite');
}
add('', 'る', MASU, v1, 'masu stem');
for (const [u, i] of GODAN) add(i, u, MASU, v5, 'masu stem');
// honorific v5aru verbs: masu-stem い instead of り
for (const [stem, dict] of [
  ['ください', 'くださる'], ['下さい', '下さる'], ['いらっしゃい', 'いらっしゃる'],
  ['おっしゃい', 'おっしゃる'], ['仰い', '仰る'], ['なさい', 'なさる'], ['ござい', 'ござる']
] as const) {
  add(stem, dict, MASU, v5, 'masu stem');
}
add('し', 'する', MASU, vs, 'masu stem');
add('き', 'くる', MASU, vk, 'masu stem');
add('来', '来る', MASU, vk, 'masu stem');
add('じる', 'ずる', v1, vz, 'zuru');
add('じ', 'ずる', MASU, vz, 'zuru');

// ---- potential / passive / causative / causative-passive (results conjugate as ichidan)
add('られる', 'る', v1, v1, 'potential or passive');
add('れる', 'る', v1, v1, 'potential');
add('させる', 'る', v1, v1, 'causative');
add('される', 'する', v1, vs, 'passive');
add('さす', 'る', v5, v1, 'short causative');
add('さす', 'する', v5, vs, 'short causative');
add('させる', 'する', v1, vs, 'causative');
add('こられる', 'くる', v1, vk, 'potential or passive');
add('これる', 'くる', v1, vk, 'potential');
add('こさせる', 'くる', v1, vk, 'causative');
add('来られる', '来る', v1, vk, 'potential or passive');
add('来れる', '来る', v1, vk, 'potential');
add('来させる', '来る', v1, vk, 'causative');
for (const [u, , a, e] of GODAN) {
  add(`${e}る`, u, v1, v5, 'potential');
  add(`${a}れる`, u, v1, v5, 'passive');
  add(`${a}せる`, u, v1, v5, 'causative');
  add(`${a}す`, u, v5, v5, 'short causative');
  add(`${a}される`, u, v1, v5, 'causative-passive');
}

// ---- volitional, imperative, conditional
add('よう', 'る', 0, v1, 'volitional');
add('ろ', 'る', 0, v1, 'imperative');
add('よ', 'る', 0, v1, 'imperative');
add('れば', 'る', 0, v1, 'conditional');
add('しよう', 'する', 0, vs, 'volitional');
add('しろ', 'する', 0, vs, 'imperative');
add('せよ', 'する', 0, vs, 'imperative');
add('すれば', 'する', 0, vs, 'conditional');
add('こよう', 'くる', 0, vk, 'volitional');
add('こい', 'くる', 0, vk, 'imperative');
add('くれば', 'くる', 0, vk, 'conditional');
add('来よう', '来る', 0, vk, 'volitional');
add('来い', '来る', 0, vk, 'imperative');
add('来れば', '来る', 0, vk, 'conditional');
for (const [u, , , e, o] of GODAN) {
  add(`${o}う`, u, 0, v5, 'volitional');
  add(e, u, 0, v5, 'imperative');
  add(`${e}ば`, u, 0, v5, 'conditional');
}

// ---- desire, appearance, excess (verb side; the results are masu-stems)
add('たい', '', adjI, MASU, 'want to');
add('たがる', '', v5, MASU, 'want to');
add('そう', '', 0, MASU, 'looks like');
add('すぎる', '', v1, MASU, 'too much');
add('過ぎる', '', v1, MASU, 'too much');

// ---- i-adjectives
add('かった', 'い', TA, adjI, 'past');
add('くない', 'い', adjI, adjI, 'negative');
add('くて', 'い', adjI, adjI, 'te-form');
add('く', 'い', adjI, adjI, 'adverbial');
add('ければ', 'い', adjI, adjI, 'conditional');
add('さ', 'い', adjI, adjI, 'noun');
add('そう', 'い', adjI, adjI, 'looks like');
add('さそう', 'い', adjI, adjI, 'looks like');
add('すぎる', 'い', v1, adjI, 'too much');
add('過ぎる', 'い', v1, adjI, 'too much');
// よい/いい share a stem: よ-forms may belong to either headword
const YOI_FORMS: ReadonlyArray<readonly [string, string]> = [
  ['よかった', 'past'],
  ['よくない', 'negative'],
  ['よくて', 'te-form'],
  ['よく', 'adverbial'],
  ['よければ', 'conditional'],
  ['よさ', 'noun'],
  ['よさそう', 'looks like']
];
for (const [f, reason] of YOI_FORMS) {
  add(f, 'いい', f === 'よかった' ? TA : adjI, adjI, reason);
}

// ---- noun + する
add('する', '', vs, vs, 'suru');

export function rulesMask(rulesText: string): number {
  let mask = 0;
  for (const r of rulesText.split(' ')) {
    if (r === 'v1') mask |= v1;
    else if (r === 'v5') mask |= v5;
    else if (r === 'vs') mask |= vs;
    else if (r === 'vk') mask |= vk;
    else if (r === 'vz') mask |= vz;
    else if (r === 'adj-i') mask |= adjI;
  }
  return mask;
}

export function katakanaToHiragana(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    out += (c >= 0x30a1 && c <= 0x30f6) || c === 0x30fd || c === 0x30fe
      ? String.fromCodePoint(c - 0x60)
      : ch;
  }
  return out;
}

export function deinflect(source: string): Candidate[] {
  const out: Candidate[] = [{ text: source, type: 0, reasons: [] }];
  if (source === '') return out;
  const seen = new Set<string>([`${source}\u00000`]);
  let frontier = out.slice();
  for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
    const next: Candidate[] = [];
    for (const cand of frontier) {
      for (const [from, to, requires, yields, reason] of rules) {
        if (cand.type !== 0 && (cand.type & requires) === 0) continue;
        if (!cand.text.endsWith(from)) continue;
        const text = cand.text.slice(0, cand.text.length - from.length) + to;
        if (text === '') continue;
        const key = `${text}\0${yields}`;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ text, type: yields, reasons: [...cand.reasons, reason] });
      }
    }
    frontier = next;
    for (const c of next) if (c.type & RECORD_MASK) out.push(c);
  }
  return out;
}

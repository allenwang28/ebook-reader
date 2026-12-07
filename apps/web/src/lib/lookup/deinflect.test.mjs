// node --experimental-strip-types --test src/lib/lookup/deinflect.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RULE, deinflect, katakanaToHiragana, rulesMask } from './deinflect.ts';

function has(source, text, rule) {
  const c = deinflect(source).find((x) => x.text === text && x.type === RULE[rule]);
  assert.ok(c, `${source} -> ${text} (${rule})`);
  assert.ok(c.reasons.length > 0, `${source} -> ${text} has reasons`);
}

test('original text first, type 0, no reasons', () => {
  const [first] = deinflect('食べた');
  assert.deepEqual(first, { text: '食べた', type: 0, reasons: [] });
});

test('verbs', () => {
  has('食べた', '食べる', 'v1');
  has('飲んだ', '飲む', 'v5');
  has('飲んでる', '飲む', 'v5');
  has('行けない', '行ける', 'v1');
  has('行けない', '行く', 'v5');
  has('行った', '行く', 'v5');
  has('行った', '行う', 'v5');
  has('いって', 'いく', 'v5');
  has('させられた', 'する', 'vs');
  has('させられた', 'させる', 'v1');
  has('食べさせられなかった', '食べる', 'v1');
  has('食べちゃった', '食べる', 'v1');
  has('食べませんでした', '食べる', 'v1');
  has('言わずに', '言う', 'v5');
  has('飲まされた', '飲む', 'v5');
  has('ください', 'くださる', 'v5');
});

test('more verb forms', () => {
  has('書いた', '書く', 'v5');
  has('泳いで', '泳ぐ', 'v5');
  has('話して', '話す', 'v5');
  has('待った', '待つ', 'v5');
  has('死んで', '死ぬ', 'v5');
  has('遊んだ', '遊ぶ', 'v5');
  has('取った', '取る', 'v5');
  has('問うた', '問う', 'v5');
  has('食べます', '食べる', 'v1');
  has('飲みました', '飲む', 'v5');
  has('食べましょう', '食べる', 'v1');
  has('食べよう', '食べる', 'v1');
  has('飲もう', '飲む', 'v5');
  has('食べろ', '食べる', 'v1');
  has('飲め', '飲む', 'v5');
  has('食べられる', '食べる', 'v1');
  has('飲ませる', '飲む', 'v5');
  has('飲ます', '飲む', 'v5');
  has('飲まれる', '飲む', 'v5');
  has('食べれば', '食べる', 'v1');
  has('飲めば', '飲む', 'v5');
  has('食べたら', '食べる', 'v1');
  has('飲んだり', '飲む', 'v5');
  has('食べたくなかった', '食べる', 'v1');
  has('食べている', '食べる', 'v1');
  has('食べていました', '食べる', 'v1');
  has('飲んじゃう', '飲む', 'v5');
  has('食べてしまう', '食べる', 'v1');
  has('書いておく', '書く', 'v5');
  has('書いとく', '書く', 'v5');
  has('食べなさい', '食べる', 'v1');
  has('食べすぎる', '食べる', 'v1');
  has('食べそう', '食べる', 'v1');
  has('食べず', '食べる', 'v1');
  has('知らん', '知る', 'v5');
  has('食べなければ', '食べる', 'v1');
  has('食べないで', '食べる', 'v1');
  has('食べなくて', '食べる', 'v1');
});

test('adjectives', () => {
  has('高く', '高い', 'adjI');
  has('高くて', '高い', 'adjI');
  has('高くなかった', '高い', 'adjI');
  has('高かった', '高い', 'adjI');
  has('高ければ', '高い', 'adjI');
  has('高そう', '高い', 'adjI');
  has('高すぎる', '高い', 'adjI');
  has('冷たさ', '冷たい', 'adjI');
  has('よかった', 'よい', 'adjI');
  has('よかった', 'いい', 'adjI');
  has('かっこよかった', 'かっこよい', 'adjI');
  has('かっこよかった', 'かっこいい', 'adjI');
  has('よくない', 'いい', 'adjI');
});

test('よ-forms of いい carry their grammatical reason', () => {
  const cases = {
    よかった: ['past'],
    よくない: ['negative'],
    よくて: ['te-form'],
    よく: ['adverbial'],
    よければ: ['conditional'],
    よさ: ['noun'],
    よさそう: ['looks like'],
    かっこよかった: ['past']
  };
  for (const [form, reasons] of Object.entries(cases)) {
    const target = form.replace(/^(かっこ)?よ.*$/, '$1いい');
    const c = deinflect(form).find((x) => x.text === target && x.type === RULE.adjI);
    assert.ok(c, `${form} -> ${target}`);
    assert.deepEqual(c.reasons, reasons, form);
  }
});

test('irregulars', () => {
  has('しました', 'する', 'vs');
  has('しない', 'する', 'vs');
  has('すれば', 'する', 'vs');
  has('勉強した', '勉強', 'vs');
  has('勉強します', '勉強', 'vs');
  has('愛さない', '愛する', 'vs');
  has('愛される', '愛する', 'vs');
  has('来た', '来る', 'vk');
  has('きた', 'くる', 'vk');
  has('こない', 'くる', 'vk');
  has('こられる', 'くる', 'vk');
  has('こさせる', 'くる', 'vk');
  has('来ます', '来る', 'vk');
  has('信じた', '信ずる', 'vz');
});

test('invariants', () => {
  for (const s of ['食べさせられなかった', 'よかった', '勉強しませんでした', 'ください', 'あ']) {
    const out = deinflect(s);
    const keys = out.map((c) => `${c.text}\0${c.type}`);
    assert.equal(new Set(keys).size, keys.length, s);
    for (const c of out.slice(1)) {
      assert.notEqual(c.type, 0, s);
      assert.ok(c.text.length > 0);
      assert.ok(c.reasons.length <= 6);
    }
  }
  assert.deepEqual(deinflect('').map((c) => c.text), ['']);
});

test('no overgeneration', () => {
  const lacks = (src, text, rule) =>
    assert.ok(!deinflect(src).some((c) => c.text === text && c.type === RULE[rule]), `${src} -> ${text}`);
  lacks('なって', 'なく', 'v5');
  lacks('かった', 'かく', 'v5');
  lacks('とって', 'とく', 'v5');
  lacks('ない', 'なる', 'v5');
  lacks('いい', 'いる', 'v5');
  lacks('あまい', 'あまる', 'v5');
  lacks('はやい', 'はやる', 'v5');
  lacks('しぬ', 'する', 'vs');
  lacks('買うた', '買う', 'v5');
});

test('regression positives', () => {
  has('食べさす', '食べる', 'v1');
  has('食べさした', '食べる', 'v1');
  has('食べてます', '食べる', 'v1');
  has('食べてます', '食べてる', 'v1');
  has('行って', '行く', 'v5');
  has('逝った', '逝く', 'v5');
  has('いらっしゃいます', 'いらっしゃる', 'v5');
  has('下さい', '下さる', 'v5');
  has('しません', 'する', 'vs');
  has('せぬ', 'する', 'vs');
  has('食べぬ', '食べる', 'v1');
  has('知らぬ', '知る', 'v5');
  has('愛さず', '愛する', 'vs');
  has('食べさせた', '食べる', 'v1');
});

test('katakana and masks', () => {
  assert.equal(katakanaToHiragana('メンドクサイ'), 'めんどくさい');
  assert.equal(katakanaToHiragana('コーヒー'), 'こーひー');
  assert.equal(rulesMask('v5 vs'), RULE.v5 | RULE.vs);
  assert.equal(rulesMask('old kanji'), 0);
  assert.equal(rulesMask(''), 0);
  assert.equal(rulesMask('adj-i'), RULE.adjI);
});

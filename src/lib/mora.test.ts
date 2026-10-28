import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countMora, nonKanaCharacters, TANKA_PATTERN } from './mora.ts';

test('counts one mora per plain kana', () => {
	assert.equal(countMora('さくら'), 3);
	assert.equal(countMora('サクラ'), 3);
	assert.equal(countMora(''), 0);
});

test('yōon: small ゃゅょ merge with the preceding kana', () => {
	assert.equal(countMora('きょう'), 2); // kyo-u
	assert.equal(countMora('しゃしん'), 3); // sha-shi-n
	assert.equal(countMora('りゅう'), 2); // ryu-u
	assert.equal(countMora('キャンプ'), 3); // kya-n-pu
});

test('small vowels ぁぃぅぇぉ (and katakana forms) merge with the preceding kana', () => {
	assert.equal(countMora('ファン'), 2); // fa-n
	assert.equal(countMora('ティー'), 2); // ti-ー
	assert.equal(countMora('ウォーク'), 3); // wo-ー-ku
	assert.equal(countMora('ふぁいる'), 3);
});

test('sokuon: small っ/ッ counts as its own mora', () => {
	assert.equal(countMora('がっこう'), 4); // ga-っ-ko-u
	assert.equal(countMora('きって'), 3);
	assert.equal(countMora('ベッド'), 3);
});

test('ん/ン counts as its own mora', () => {
	assert.equal(countMora('ほん'), 2);
	assert.equal(countMora('しんぶん'), 4);
	assert.equal(countMora('パン'), 2);
});

test('long-vowel mark ー counts as its own mora', () => {
	assert.equal(countMora('コーヒー'), 4); // ko-ー-hi-ー
	assert.equal(countMora('らーめん'), 4);
});

test('combinations of yōon, っ, ん and ー', () => {
	assert.equal(countMora('ちょっと'), 3); // cho-っ-to
	assert.equal(countMora('しゅっぱつ'), 4); // shu-っ-pa-tsu
	assert.equal(countMora('ジューン'), 3); // ju-ー-n
	assert.equal(countMora('きょうと'), 3); // kyo-u-to
});

test('ignores spaces and punctuation', () => {
	assert.equal(countMora('あき の　かぜ、'), 5);
	assert.equal(countMora('「ゆき」。'), 2);
});

test('scores a classic tanka at 5-7-5-7-7', () => {
	// Wakayama Bokusui, in historical kana.
	const lines = ['しらとりは', 'かなしからずや', 'そらのあを', 'うみのあをにも', 'そまずただよふ'];
	assert.deepEqual(lines.map(countMora), [...TANKA_PATTERN]);
});

test('flags characters that are not kana', () => {
	assert.deepEqual(nonKanaCharacters('あきの田の'), ['田']);
	assert.deepEqual(nonKanaCharacters('ちょっと ー、。'), []);
	assert.deepEqual(nonKanaCharacters('akiの'), ['a', 'k', 'i']);
});

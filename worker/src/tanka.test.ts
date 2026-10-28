import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTanka } from './tanka.ts';

const lines = Array.from({ length: 5 }, (_, i) => ({ ja: `行${i}`, kana: `ぎょう${i}` }));
const translation = ['one', 'two', 'three', 'four', 'five'];
const valid = { lines, translation, note: 'A note.' };

test('parses a valid tanka', () => {
	assert.deepEqual(parseTanka(JSON.stringify(valid)), valid);
});

test('extracts JSON from a markdown fence or preamble', () => {
	assert.deepEqual(parseTanka('Sure! Here it is:\n```json\n' + JSON.stringify(valid) + '\n```'), valid);
});

test('drops unknown fields and trims whitespace', () => {
	const messy = {
		lines: lines.map((l) => ({ ...l, ja: ` ${l.ja} `, extra: 'x' })),
		translation,
		script: '<script>alert(1)</script>',
	};
	assert.deepEqual(parseTanka(JSON.stringify(messy)), { lines, translation });
});

test('treats the note as optional and drops an invalid one', () => {
	assert.deepEqual(parseTanka(JSON.stringify({ lines, translation })), { lines, translation });
	assert.deepEqual(parseTanka(JSON.stringify({ lines, translation, note: 42 })), { lines, translation });
});

test('rejects the wrong shape', () => {
	for (const bad of [
		{ lines: lines.slice(0, 4), translation },
		{ lines: [...lines, lines[0]], translation },
		{ lines, translation: translation.slice(0, 3) },
		{ lines, translation: [...translation.slice(0, 4), ''] },
		{ lines: [...lines.slice(0, 4), { ja: '行' }], translation },
		{ lines: [...lines.slice(0, 4), { ja: '行', kana: 'あ'.repeat(61) }], translation },
		{ lines: [...lines.slice(0, 4), 'just a string'], translation },
	]) {
		assert.equal(parseTanka(JSON.stringify(bad)), null, JSON.stringify(bad));
	}
});

test('rejects non-JSON and non-string content', () => {
	for (const bad of ['', 'no json here', '{"lines": [', '[]', null, undefined, 42]) {
		assert.equal(parseTanka(bad), null);
	}
});

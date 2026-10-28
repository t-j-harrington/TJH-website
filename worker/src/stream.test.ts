import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEvents, writingProgress } from './stream.ts';

/** A body delivered in the given pieces, to check lines split across network chunks. */
const body = (...pieces: string[]) =>
	new ReadableStream<Uint8Array>({
		start(controller) {
			for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
			controller.close();
		},
	});

const collect = async (stream: ReadableStream<Uint8Array>) => {
	const out = [];
	for await (const event of readEvents(stream)) out.push(event);
	return out;
};

test('yields data payloads and skips comments and blank lines', async () => {
	const events = await collect(body(': OPENROUTER PROCESSING\n\ndata: {"model":"a"}\n\ndata: {"model":"b"}\n\n'));
	assert.deepEqual(events, [{ model: 'a' }, { model: 'b' }]);
});

test('reassembles lines split across chunks, including multi-byte characters', async () => {
	const line = 'data: {"choices":[{"delta":{"content":"秋の風"}}]}\n\n';
	const bytes = new TextEncoder().encode(line);
	const split = new ReadableStream<Uint8Array>({
		start(controller) {
			// Split inside the UTF-8 bytes of 秋.
			controller.enqueue(bytes.slice(0, 37));
			controller.enqueue(bytes.slice(37));
			controller.close();
		},
	});
	assert.deepEqual(await collect(split), [{ choices: [{ delta: { content: '秋の風' } }] }]);
});

test('stops at [DONE] and skips malformed lines', async () => {
	const events = await collect(body('data: {"model":"a"}\n', 'data: {broken\n', 'data: [DONE]\n', 'data: {"model":"after"}\n'));
	assert.deepEqual(events, [{ model: 'a' }]);
});

test('estimates writing progress from partial JSON', () => {
	assert.deepEqual(writingProgress(''), { linesWritten: 0, translating: false });
	assert.deepEqual(writingProgress('{"lines":[{"ja":"秋の風","kana":"あきのかぜ"},{"ja":"終電'), {
		linesWritten: 1,
		translating: false,
	});
	// A reading still being written doesn't count.
	assert.equal(writingProgress('{"lines":[{"ja":"秋","kana":"あきの').linesWritten, 0);
	assert.deepEqual(writingProgress('…"kana":"a"},{"kana":"b"},{"kana":"c"},{"kana":"d"},{"kana":"e"}],"translation":["Au'), {
		linesWritten: 5,
		translating: true,
	});
});

import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { type ApiResponse, type Env, type StreamEvent } from './index.ts';
import { checkRateLimit, RateLimiter, RATE_LIMIT, RATE_WINDOW_MS } from './rate-limit.ts';

const ORIGIN = 'https://tjharrington.co.uk';
const KEY = 'sk-or-test-secret';
const MODEL = 'some-lab/some-model:free';

const TANKA = {
	lines: [
		{ ja: '秋の風', kana: 'あきのかぜ' },
		{ ja: '終電の窓に', kana: 'しゅうでんのまどに' },
		{ ja: '映る顔', kana: 'うつるかお' },
		{ ja: '知らない人の', kana: 'しらないひとの' },
		{ ja: 'ような私', kana: 'ようなわたし' },
	],
	translation: ['Autumn wind', 'in the last train’s window', 'a face', 'like a stranger’s', 'is mine'],
	note: 'The window doubles as a mirror.',
};

/** An Env whose rate limiter is a real RateLimiter per IP, backed by in-memory storage. */
function makeEnv(): Env {
	const limiters = new Map<string, RateLimiter>();
	const storageFor = () => {
		const data = new Map<string, unknown>();
		return {
			get: async (key: string) => data.get(key),
			put: async (key: string, value: unknown) => void data.set(key, value),
			setAlarm: async () => {},
			deleteAll: async () => data.clear(),
		};
	};
	return {
		OPENROUTER_API_KEY: KEY,
		MODEL: 'google/gemma-4-31b-it:free, openrouter/free',
		MAX_TOKENS: '4000',
		TEMPERATURE: '0.7',
		ALLOWED_ORIGINS: `${ORIGIN}, http://localhost:4321`,
		SITE_URL: ORIGIN,
		RATE_LIMITER: {
			idFromName: (name: string) => name,
			get: (ip: string) => {
				if (!limiters.has(ip)) limiters.set(ip, new RateLimiter({ storage: storageFor() } as unknown as DurableObjectState));
				return limiters.get(ip);
			},
		} as unknown as DurableObjectNamespace,
	};
}

function request(body: unknown, { origin = ORIGIN, ip = '203.0.113.1', method = 'POST', path = '/tanka' } = {}) {
	return new Request(`https://tanka-api.tjharrington.co.uk${path}`, {
		method,
		headers: { Origin: origin, 'CF-Connecting-IP': ip, 'Content-Type': 'application/json' },
		body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
	});
}

/** A server-sent events body like OpenRouter's, starting with its keep-alive comment. */
const sseBody = (chunks: unknown[], done = true) =>
	': OPENROUTER PROCESSING\n\n' +
	chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') +
	(done ? 'data: [DONE]\n\n' : '');

const sse = (chunks: unknown[]) => new Response(sseBody(chunks), { headers: { 'Content-Type': 'text/event-stream' } });

/** Chunks that stream `reasoning` then `content` a few characters at a time, then finish. */
function modelChunks({ reasoning = '', content = '', finish = 'stop', model = MODEL } = {}) {
	const pieces = (text: string) => text.match(/[\s\S]{1,12}/g) ?? [];
	return [
		...pieces(reasoning).map((r) => ({ model, choices: [{ delta: { reasoning: r } }] })),
		...pieces(content).map((c) => ({ model, choices: [{ delta: { content: c } }] })),
		{
			model,
			choices: [{ delta: {}, finish_reason: finish }],
			usage: { completion_tokens: 900, completion_tokens_details: { reasoning_tokens: 600 } },
		},
	];
}

let env: Env;
let upstreamCalls: { url: string; init: RequestInit }[];
let upstream: () => Promise<Response>;
let pending: Promise<unknown>[];
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
const realFetch = globalThis.fetch;

beforeEach(() => {
	env = makeEnv();
	upstreamCalls = [];
	pending = [];
	upstream = async () => sse(modelChunks({ content: JSON.stringify(TANKA) }));
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		upstreamCalls.push({ url, init });
		return upstream();
	}) as typeof fetch;
});

afterEach(() => {
	globalThis.fetch = realFetch;
});

/** Calls the worker. For streamed responses, also returns the events and the final result. */
async function call(req: Request) {
	const res = await worker.fetch(req, env, ctx);
	const text = await res.text();
	await Promise.all(pending);
	if (res.headers.get('Content-Type')?.includes('ndjson')) {
		const events = text.trim().split('\n').map((line) => JSON.parse(line) as StreamEvent);
		const last = events.at(-1);
		assert.equal(last?.type, 'result', 'stream must end with a result');
		return { res, text, events, result: (last as { result: ApiResponse }).result, body: null };
	}
	return { res, text, events: [] as StreamEvent[], result: null, body: text ? JSON.parse(text) : null };
}

const reasonOf = (result: ApiResponse | null) => (result && !result.ok ? result.reason : null);
const messageOf = (result: ApiResponse | null) => (result && !result.ok ? result.message : '');

test('streams a validated tanka, the model that wrote it and its token usage', async () => {
	const { res, result, events } = await call(request({ prompt: 'the last train home' }));
	assert.equal(res.status, 200);
	assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
	assert.deepEqual(events[0], { type: 'model', model: MODEL });
	assert.deepEqual(result, {
		ok: true,
		tanka: TANKA,
		model: MODEL,
		usage: { completionTokens: 900, reasoningTokens: 600 },
	});
});

test('reports thinking, then writing progress, passing the reasoning text through', async () => {
	const reasoning = 'The frog sees only a circle of sky. Summer, so use 夏. ';
	upstream = async () => sse(modelChunks({ reasoning, content: JSON.stringify(TANKA) }));
	const { events } = await call(request({ prompt: 'a frog in a well' }));
	const progress = events.flatMap((e) => (e.type === 'progress' ? [e] : []));
	assert.equal(progress[0].phase, 'thinking');
	assert.equal(progress.map((e) => e.reasoning).join(''), reasoning);
	assert.equal(progress.at(-1)?.phase, 'translating');
	assert.equal(progress.at(-1)?.linesWritten, 5);
});

test('sends the key, models, limits and stream flag to OpenRouter but never back to the browser', async () => {
	const { text } = await call(request({ prompt: 'the last train home' }));
	assert.equal(upstreamCalls.length, 1);
	const { url, init } = upstreamCalls[0];
	assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
	assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${KEY}`);
	const sent = JSON.parse(init.body as string);
	assert.deepEqual(sent.models, ['google/gemma-4-31b-it:free', 'openrouter/free']);
	assert.deepEqual(sent.reasoning, { effort: 'none' });
	assert.equal(sent.stream, true);
	assert.equal(sent.max_tokens, 4000);
	assert.equal(sent.temperature, 0.7);
	assert.deepEqual(sent.response_format, { type: 'json_object' });
	assert.match(sent.messages[1].content, /the last train home/);
	assert.ok(!text.includes(KEY));
});

test('rejects requests from other origins', async () => {
	const { res, body } = await call(request({ prompt: 'hi' }, { origin: 'https://evil.example' }));
	assert.equal(res.status, 403);
	assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
	assert.equal(body.reason, 'forbidden');
	assert.equal(upstreamCalls.length, 0);
});

test('answers CORS preflight for allowed origins', async () => {
	const { res } = await call(request(null, { method: 'OPTIONS' }));
	assert.equal(res.status, 204);
	assert.match(res.headers.get('Access-Control-Allow-Methods') ?? '', /POST/);
});

test('rejects unknown paths and non-POST methods', async () => {
	assert.equal((await call(request({ prompt: 'hi' }, { path: '/' }))).res.status, 404);
	assert.equal((await call(request(null, { method: 'GET' }))).res.status, 405);
});

for (const [name, body, pattern] of [
	['empty prompt', { prompt: '   ' }, /few words/],
	['prompt over 200 characters', { prompt: 'あ'.repeat(201) }, /under 200/],
	['missing prompt', { text: 'hi' }, /didn’t look right/],
	['malformed JSON', '{"prompt":', /didn’t look right/],
	['oversized body', { prompt: 'a'.repeat(5000) }, /under 200/],
] as const) {
	test(`rejects ${name} without calling the model or using up the rate limit`, async () => {
		const { res, body: json } = await call(request(body));
		assert.equal(res.status, 400);
		assert.equal(json.reason, 'invalid_input');
		assert.match(json.message, pattern);
		assert.equal(upstreamCalls.length, 0);
	});
}

test('accepts exactly 200 characters, counting emoji as one each', async () => {
	assert.equal((await call(request({ prompt: '🌸'.repeat(200) }))).result?.ok, true);
});

test(`allows ${RATE_LIMIT} requests per IP, then returns 429 with Retry-After`, async () => {
	for (let i = 0; i < RATE_LIMIT; i++) {
		assert.equal((await call(request({ prompt: `poem ${i}` }))).result?.ok, true);
	}
	const { res, body } = await call(request({ prompt: 'one more' }));
	assert.equal(res.status, 429);
	assert.equal(body.reason, 'rate_limited');
	assert.match(body.message, /Try again in about 10 minutes/);
	assert.ok(Number(res.headers.get('Retry-After')) > 590);
	assert.equal(upstreamCalls.length, RATE_LIMIT);

	// A different IP has its own allowance.
	assert.equal((await call(request({ prompt: 'hi' }, { ip: '198.51.100.7' }))).result?.ok, true);
});

// Failures before streaming starts: a plain JSON 503.
const beforeStream: [string, () => Promise<Response>][] = [
	['OpenRouter returns 429 (free quota used up)', async () => new Response('{"error":{"code":429,"message":"Rate limit exceeded: free-models-per-day"}}', { status: 429 })],
	['OpenRouter returns 500', async () => new Response('Internal Server Error', { status: 500 })],
	['OpenRouter returns 502 from a provider', async () => new Response('{"error":{"message":"Provider returned error"}}', { status: 502 })],
	['the request times out before OpenRouter responds', async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }],
	['the network fails', async () => { throw new TypeError('fetch failed'); }],
];

for (const [name, response] of beforeStream) {
	test(`returns the friendly "busy" fallback when ${name}`, async () => {
		upstream = response;
		const { res, text, body } = await call(request({ prompt: 'rain' }));
		assert.equal(res.status, 503);
		assert.equal(body.reason, 'busy');
		assert.match(body.message, /busy or out of quota/);
		assert.doesNotMatch(text, /Rate limit exceeded|Internal Server Error|Provider|timeout/i);
		assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
	});
}

// Failures after streaming starts: a `result` event at the end of the stream.
test('ends the stream with "busy" when OpenRouter sends an error chunk mid-stream', async () => {
	upstream = async () =>
		sse([{ model: MODEL, choices: [{ delta: { reasoning: 'Hmm' } }] }, { error: { code: 502, message: 'Provider disconnected' } }]);
	const { result, text } = await call(request({ prompt: 'rain' }));
	assert.equal(reasonOf(result), 'busy');
	assert.doesNotMatch(text, /Provider disconnected/);
});

test('ends the stream with "timeout" when the model is still going at the time limit', async () => {
	upstream = async () => {
		let sent = false;
		return new Response(
			new ReadableStream({
				pull(controller) {
					if (sent) {
						controller.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
						return;
					}
					sent = true;
					const chunk = { model: MODEL, choices: [{ delta: { reasoning: 'Thinking…' } }] };
					controller.enqueue(new TextEncoder().encode(sseBody([chunk], false)));
				},
			}),
		);
	};
	const { result, events } = await call(request({ prompt: 'rain' }));
	assert.deepEqual(events[0], { type: 'model', model: MODEL });
	assert.equal(reasonOf(result), 'timeout');
	assert.match(messageOf(result), /still going after 2 minutes/);
});

test('explains when the model spent the whole token budget thinking', async () => {
	upstream = async () => sse(modelChunks({ reasoning: 'Let me think about frogs. '.repeat(20), finish: 'length' }));
	const { result } = await call(request({ prompt: 'rain' }));
	assert.equal(reasonOf(result), 'bad_output');
	assert.match(messageOf(result), /whole token budget thinking/);
});

const badOutputs: [string, () => Response][] = [
	['prose instead of JSON', () => sse(modelChunks({ content: 'Here is a lovely tanka about rain!' }))],
	['four lines', () => sse(modelChunks({ content: JSON.stringify({ ...TANKA, lines: TANKA.lines.slice(0, 4) }) }))],
	['a missing reading', () => sse(modelChunks({ content: JSON.stringify({ ...TANKA, lines: [{ ja: '秋' }, ...TANKA.lines.slice(1)] }) }))],
	['no content at all', () => sse(modelChunks({}))],
	['a body that is not a stream', () => new Response('<html>oops</html>')],
];

for (const [name, response] of badOutputs) {
	test(`ends the stream with "bad output" when the model returns ${name}`, async () => {
		upstream = async () => response();
		const { result } = await call(request({ prompt: 'rain' }));
		assert.equal(reasonOf(result), 'bad_output');
		assert.match(messageOf(result), /not with a usable tanka/);
	});
}

test('checkRateLimit slides the window', () => {
	const start = 1_000_000;
	let hits: number[] = [];
	for (let i = 0; i < RATE_LIMIT; i++) {
		const result = checkRateLimit(hits, start + i * 1000);
		assert.ok(result.allowed);
		hits = result.hits;
	}
	const blocked = checkRateLimit(hits, start + 5000);
	assert.deepEqual(blocked, { allowed: false, retryAfter: RATE_WINDOW_MS / 1000 - 5 });
	// Once the first hit ages out, one more is allowed.
	assert.ok(checkRateLimit(hits, start + RATE_WINDOW_MS).allowed);
});

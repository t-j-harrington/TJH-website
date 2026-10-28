// Proxy between the tanka generator on tjharrington.co.uk and OpenRouter. It holds the API key so the browser never
// sees it, validates input, rate-limits per IP, and turns every upstream failure into a friendly message.
import { RATE_LIMIT } from './rate-limit.ts';
import { readEvents, writingProgress } from './stream.ts';
import { MAX_PROMPT_LENGTH, parseTanka, SYSTEM_PROMPT, userMessage, type Tanka } from './tanka.ts';

// The Durable Object class must be exported from the entry module. Nothing else non-default can be: workerd treats
// every named export as an entrypoint.
export { RateLimiter } from './rate-limit.ts';

export interface Env {
	OPENROUTER_API_KEY: string;
	/** Comma-separated OpenRouter model IDs, tried in order. `openrouter/free` routes to whichever free model is available. */
	MODEL: string;
	MAX_TOKENS: string;
	TEMPERATURE: string;
	/** Comma-separated origins allowed to call the proxy. */
	ALLOWED_ORIGINS: string;
	/** Sent to OpenRouter as HTTP-Referer, for its app attribution. */
	SITE_URL: string;
	RATE_LIMITER: DurableObjectNamespace;
}

export type FailureReason =
	| 'invalid_input'
	| 'rate_limited'
	| 'busy'
	| 'timeout'
	| 'bad_output'
	| 'forbidden'
	| 'not_found';

export interface Usage {
	completionTokens: number;
	reasoningTokens: number;
}

export type ApiResponse =
	| { ok: true; tanka: Tanka; model: string | null; usage: Usage | null }
	| { ok: false; reason: FailureReason; message: string };

/**
 * Once the model starts answering, the proxy responds with newline-delimited JSON: a `model` event when OpenRouter
 * says which model it picked, `progress` events (at most every PROGRESS_INTERVAL_MS) while it thinks and writes, and
 * a final `result`. Errors before that point (bad input, rate limits, OpenRouter refusing the request) are plain JSON
 * responses with an error status instead.
 */
export type StreamEvent =
	| { type: 'model'; model: string }
	| {
			type: 'progress';
			phase: 'thinking' | 'writing' | 'translating';
			/** Reasoning text since the previous progress event. */
			reasoning: string;
			linesWritten: number;
	  }
	| { type: 'result'; result: ApiResponse };

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
// Streaming keeps the connection alive, so this can be long enough for a free reasoning model to finish.
const UPSTREAM_TIMEOUT_MS = 120_000;
const PROGRESS_INTERVAL_MS = 300;
const MAX_BODY_BYTES = 2_000;

const MESSAGES = {
	empty: 'Type a few words for the poem to be about.',
	tooLong: `Keep it under ${MAX_PROMPT_LENGTH} characters. A tanka is only 31 mora, after all.`,
	malformed: 'That request didn’t look right. Try again from the form.',
	busy: 'The free models are busy or out of quota for today. Try again later, or read on to see how it works.',
	badOutput:
		'The model replied, but not with a usable tanka. Free models do that sometimes. Try again, or read on to see how it works.',
	timeout: `The model was still going after ${UPSTREAM_TIMEOUT_MS / 60_000} minutes, so the request was stopped. Try again, and you may get a faster model.`,
	tokenBudget:
		'The model spent its whole token budget thinking and never finished the poem. Try again, and you may get a different model.',
	forbidden: 'This endpoint only answers requests from tjharrington.co.uk.',
	notFound: 'Not found.',
};

const rateLimitedMessage = (retryAfterSeconds: number): string => {
	const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
	return `That’s ${RATE_LIMIT} poems in 10 minutes, which is the limit while this runs on free models. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
};

function corsHeaders(origin: string | null, env: Env): Record<string, string> | null {
	const allowed = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim());
	if (!origin || !allowed.includes(origin)) return null;
	return {
		'Access-Control-Allow-Origin': origin,
		'Access-Control-Allow-Methods': 'POST, OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type',
		'Access-Control-Max-Age': '86400',
		Vary: 'Origin',
	};
}

function respond(status: number, body: ApiResponse, headers: Record<string, string> = {}): Response {
	return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

const fail = (reason: FailureReason, message: string): ApiResponse => ({ ok: false, reason, message });

async function isRateLimited(ip: string, env: Env): Promise<{ limited: false } | { limited: true; retryAfter: number }> {
	const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(ip));
	const result = (await (await stub.fetch('https://rate-limiter/hit', { method: 'POST' })).json()) as
		| { allowed: true }
		| { allowed: false; retryAfter: number };
	return result.allowed ? { limited: false } : { limited: true, retryAfter: result.retryAfter };
}

/** Returns the trimmed prompt, or an error message to show the reader. */
async function readPrompt(request: Request): Promise<{ prompt: string } | { error: string }> {
	const text = await request.text();
	if (text.length > MAX_BODY_BYTES) return { error: MESSAGES.tooLong };
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return { error: MESSAGES.malformed };
	}
	const prompt = (body as { prompt?: unknown } | null)?.prompt;
	if (typeof prompt !== 'string') return { error: MESSAGES.malformed };
	const trimmed = prompt.trim();
	if (!trimmed) return { error: MESSAGES.empty };
	// Count characters, not UTF-16 code units, so emoji and rarer kanji count as one each.
	if ([...trimmed].length > MAX_PROMPT_LENGTH) return { error: MESSAGES.tooLong };
	return { prompt: trimmed };
}

/** Calls OpenRouter with streaming on. Returns the open stream, or a failure if OpenRouter refused the request. */
async function callOpenRouter(prompt: string, env: Env, signal: AbortSignal): Promise<Response | null> {
	try {
		const upstream = await fetch(OPENROUTER_URL, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
				'Content-Type': 'application/json',
				'HTTP-Referer': env.SITE_URL,
				'X-Title': 'TJHarrington tanka generator',
			},
			body: JSON.stringify({
				// MODEL can be a comma-separated list: OpenRouter tries each in turn if the previous one is unavailable.
				models: env.MODEL.split(',').map((m) => m.trim()),
				messages: [
					{ role: 'system', content: SYSTEM_PROMPT },
					{ role: 'user', content: userMessage(prompt) },
				],
				max_tokens: Number(env.MAX_TOKENS),
				temperature: Number(env.TEMPERATURE),
				response_format: { type: 'json_object' },
				// Turn thinking off. Reasoning tokens count against max_tokens, and free reasoning models spent whole budgets
				// (up to 4,000 tokens, two minutes) thinking without writing a line. 14 of the 16 free models allow this; the
				// two that require reasoning reject it, so OpenRouter falls through to another model.
				reasoning: { effort: 'none' },
				stream: true,
			}),
			signal,
		});
		if (upstream.ok && upstream.body) return upstream;
		console.log('upstream error', upstream.status, (await upstream.text().catch(() => '')).slice(0, 500));
	} catch (error) {
		console.log('upstream fetch failed', String(error));
	}
	return null;
}

/** Relays an OpenRouter stream to the browser as StreamEvents, ending with the validated result. */
async function relay(upstream: Response, writable: WritableStream<Uint8Array>, abort: AbortController): Promise<void> {
	const writer = writable.getWriter();
	const encoder = new TextEncoder();
	let clientGone = false;
	const send = async (event: StreamEvent) => {
		if (clientGone) return;
		try {
			await writer.write(encoder.encode(JSON.stringify(event) + '\n'));
		} catch {
			// The reader cancelled or closed the page: stop paying for tokens nobody will see.
			clientGone = true;
			abort.abort();
		}
	};

	let model: string | null = null;
	let content = '';
	let reasoning = '';
	let finishReason: string | null = null;
	let usage: Usage | null = null;
	let lastProgress = 0;

	const sendProgress = async () => {
		const { linesWritten, translating } = writingProgress(content);
		const phase = translating ? 'translating' : content ? 'writing' : 'thinking';
		await send({ type: 'progress', phase, reasoning, linesWritten });
		reasoning = '';
		lastProgress = Date.now();
	};

	let result: ApiResponse | null = null;
	try {
		for await (const chunk of readEvents(upstream.body!)) {
			// OpenRouter reports provider failures after the stream has started as an error chunk.
			if (chunk.error) {
				console.log('upstream stream error', JSON.stringify(chunk.error).slice(0, 500));
				result = fail('busy', MESSAGES.busy);
				break;
			}
			if (!model && chunk.model) {
				model = chunk.model;
				await send({ type: 'model', model });
			}
			const choice = chunk.choices?.[0];
			reasoning += choice?.delta?.reasoning ?? '';
			content += choice?.delta?.content ?? '';
			finishReason = choice?.finish_reason ?? finishReason;
			if (chunk.usage) {
				usage = {
					completionTokens: chunk.usage.completion_tokens ?? 0,
					reasoningTokens: chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0,
				};
			}
			if ((reasoning || content) && Date.now() - lastProgress >= PROGRESS_INTERVAL_MS) await sendProgress();
			if (clientGone) return;
		}
	} catch (error) {
		if (clientGone) return;
		const timedOut = error instanceof Error && error.name === 'TimeoutError';
		console.log('upstream stream failed', model, String(error));
		result = timedOut ? fail('timeout', MESSAGES.timeout) : fail('busy', MESSAGES.busy);
	}

	if (!result) {
		await sendProgress();
		const tanka = parseTanka(content);
		if (tanka) {
			result = { ok: true, tanka, model, usage };
		} else {
			console.log('invalid output', model, finishReason, content.slice(0, 500));
			const ranOut = finishReason === 'length' && !content.trim();
			result = fail('bad_output', ranOut ? MESSAGES.tokenBudget : MESSAGES.badOutput);
		}
	}
	await send({ type: 'result', result });
	await writer.close().catch(() => {});
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const cors = corsHeaders(request.headers.get('Origin'), env);
		const url = new URL(request.url);

		if (url.pathname !== '/tanka') return respond(404, fail('not_found', MESSAGES.notFound), cors ?? {});
		if (!cors) return respond(403, fail('forbidden', MESSAGES.forbidden));
		if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
		if (request.method !== 'POST') return respond(405, fail('not_found', MESSAGES.notFound), { ...cors, Allow: 'POST, OPTIONS' });

		const input = await readPrompt(request);
		if ('error' in input) return respond(400, fail('invalid_input', input.error), cors);

		// Checked after validation so typos and empty submissions don't use up the reader's allowance.
		const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
		const rate = await isRateLimited(ip, env);
		if (rate.limited) {
			return respond(429, fail('rate_limited', rateLimitedMessage(rate.retryAfter)), {
				...cors,
				'Retry-After': String(rate.retryAfter),
			});
		}

		const abort = new AbortController();
		const upstream = await callOpenRouter(
			input.prompt,
			env,
			AbortSignal.any([abort.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
		);
		if (!upstream) return respond(503, fail('busy', MESSAGES.busy), cors);

		const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
		ctx.waitUntil(relay(upstream, writable, abort));
		return new Response(readable, {
			headers: { ...cors, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
		});
	},
};

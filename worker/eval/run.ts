// Runs the prompts in prompts.json through the real Worker code (in Node, against the real OpenRouter API) and saves
// one JSON record per prompt in results/. Resumable: prompts that already have a result are skipped, and the run stops
// cleanly when the free daily quota (50 requests) runs out, so it can be continued the next day.
//
// Usage, from worker/: npm run eval -- --run <name> [--limit 10]. Results go in results/<name>/, so runs with
// different settings can be compared with `npm run eval:summary`.
//
// The per-IP rate limiter is replaced with one that always allows, so this doesn't need Wrangler and doesn't add a
// bypass to the deployed Worker. Everything else (models, validation, streaming) is exactly what the site uses.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import worker, { type ApiResponse, type Env, type StreamEvent } from '../src/index.ts';
import { countMora, nonKanaCharacters, TANKA_PATTERN } from '../../src/lib/mora.ts';

const here = import.meta.dirname;
const DELAY_BETWEEN_RUNS_MS = 4_000; // Stays well under OpenRouter's 20 free requests a minute.

const { values: args } = parseArgs({ options: { run: { type: 'string' }, limit: { type: 'string' } } });
const runName = args.run ?? '';
if (!/^[a-z0-9-]+$/.test(runName)) {
	console.error('Name the run with --run <name> (lowercase letters, digits and hyphens), e.g. --run baseline.');
	process.exit(1);
}
const resultsDir = join(here, 'results', runName);

/** wrangler.jsonc vars plus the key from .dev.vars. Comments are stripped line by line (no URLs contain //). */
async function loadEnv(): Promise<Env> {
	const jsonc = await readFile(join(here, '../wrangler.jsonc'), 'utf8');
	const config = JSON.parse(jsonc.replace(/^\s*\/\/.*$/gm, ''));
	const devVars = await readFile(join(here, '../.dev.vars'), 'utf8');
	const key = devVars.match(/^OPENROUTER_API_KEY=(.+)$/m)?.[1]?.trim();
	if (!key) throw new Error('No OPENROUTER_API_KEY in worker/.dev.vars');
	return {
		...config.vars,
		OPENROUTER_API_KEY: key,
		ALLOWED_ORIGINS: 'http://eval.local',
		RATE_LIMITER: {
			idFromName: (name: string) => name,
			get: () => ({ fetch: async () => Response.json({ allowed: true }) }),
		} as unknown as DurableObjectNamespace,
	};
}

/** Free-model requests left today, from OpenRouter's key endpoint (which doesn't use any). */
async function remainingToday(key: string): Promise<{ used: number; remaining: number }> {
	const res = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${key}` } });
	const { data } = (await res.json()) as { data: { free_model_daily_requests: { used: number; remaining: number } } };
	return data.free_model_daily_requests;
}

/** Calls the Worker the way the page does, recording events, timings and the Worker's own log lines. */
async function generate(prompt: string, env: Env) {
	const logs: string[] = [];
	const originalLog = console.log;
	console.log = (...parts: unknown[]) => void logs.push(parts.map(String).join(' '));

	const pending: Promise<unknown>[] = [];
	const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
	const started = performance.now();
	let firstModelEventMs: number | null = null;
	let firstWritingMs: number | null = null;
	let reasoningChars = 0;
	let httpStatus = 0;
	let result: ApiResponse | null = null;

	try {
		const res = await worker.fetch(
			new Request('http://eval.local/tanka', {
				method: 'POST',
				headers: { Origin: 'http://eval.local', 'Content-Type': 'application/json', 'CF-Connecting-IP': 'eval' },
				body: JSON.stringify({ prompt }),
			}),
			env,
			ctx,
		);
		httpStatus = res.status;
		if (res.headers.get('Content-Type')?.includes('ndjson')) {
			const text = await res.text();
			for (const line of text.split('\n').filter(Boolean)) {
				const event = JSON.parse(line) as StreamEvent;
				// Events arrive as one body here, so per-event timings would be meaningless; only totals are recorded.
				if (event.type === 'model') firstModelEventMs ??= Math.round(performance.now() - started);
				if (event.type === 'progress') {
					reasoningChars += event.reasoning.length;
					if (event.phase !== 'thinking') firstWritingMs ??= Math.round(performance.now() - started);
				}
				if (event.type === 'result') result = event.result;
			}
		} else {
			result = (await res.json()) as ApiResponse;
		}
		await Promise.all(pending);
	} finally {
		console.log = originalLog;
	}
	return { result, httpStatus, durationMs: Math.round(performance.now() - started), reasoningChars, logs };
}

function moraAnalysis(lines: { kana: string }[]) {
	return lines.map(({ kana }, i) => {
		const count = countMora(kana);
		const nonKana = nonKanaCharacters(kana);
		return { target: TANKA_PATTERN[i], count, nonKana, matches: count === TANKA_PATTERN[i] && !nonKana.length };
	});
}

/** The model that answered and its raw output, recovered from the Worker's "invalid output" log line. */
function failureDetails(logs: string[]) {
	const line = logs.find((l) => l.startsWith('invalid output '));
	if (!line) return null;
	const [, , model, finishReason, ...rest] = line.split(' ');
	return { model, finishReason, rawContent: rest.join(' ') };
}

const prompts = JSON.parse(await readFile(join(here, 'prompts.json'), 'utf8')) as string[];
await mkdir(resultsDir, { recursive: true });
const done = new Set((await readdir(resultsDir)).filter((f) => f.endsWith('.json')).map((f) => Number(f.slice(0, 3))));
const todo = prompts.map((prompt, i) => ({ id: i + 1, prompt })).filter(({ id }) => !done.has(id));
const limit = args.limit ? Number(args.limit) : Infinity;

const env = await loadEnv();
console.log(`${done.size} of ${prompts.length} already done. Models: ${env.MODEL}, max_tokens ${env.MAX_TOKENS}.`);

let ran = 0;
for (const { id, prompt } of todo) {
	if (ran >= limit) break;
	const quota = await remainingToday(env.OPENROUTER_API_KEY);
	if (quota.remaining <= 0) {
		console.log(`Daily free quota used up (${quota.used} used). Run again after midnight UTC to continue.`);
		break;
	}

	const run = await generate(prompt, env);
	// Out of daily quota mid-run: don't record it, so the prompt is retried next time.
	if (run.logs.some((l) => /free-models-per-day/i.test(l))) {
		console.log(`#${id}: hit the daily free quota. Run again after midnight UTC to continue.`);
		break;
	}

	const result = run.result;
	const tanka = result?.ok ? result.tanka : null;
	const mora = tanka ? moraAnalysis(tanka.lines) : null;
	const record = {
		id,
		run: runName,
		prompt,
		ranAt: new Date().toISOString(),
		config: { models: env.MODEL.split(',').map((m) => m.trim()), maxTokens: Number(env.MAX_TOKENS), temperature: Number(env.TEMPERATURE) },
		httpStatus: run.httpStatus,
		durationMs: run.durationMs,
		ok: result?.ok ?? false,
		failureReason: result && !result.ok ? result.reason : null,
		model: result?.ok ? result.model : failureDetails(run.logs)?.model ?? null,
		usage: result?.ok ? result.usage : null,
		reasoningChars: run.reasoningChars,
		tanka,
		mora,
		moraLinesMatching: mora ? mora.filter((m) => m.matches).length : null,
		perfectPattern: mora ? mora.every((m) => m.matches) : false,
		failure: result?.ok ? null : failureDetails(run.logs),
		workerLogs: run.logs,
	};
	await writeFile(join(resultsDir, `${String(id).padStart(3, '0')}.json`), JSON.stringify(record, null, '\t') + '\n');

	const outcome = record.ok
		? `ok, ${record.moraLinesMatching}/5 lines on pattern${record.perfectPattern ? ' ✓' : ''}`
		: `failed: ${record.failureReason}`;
	console.log(`#${id} ${(record.durationMs / 1000).toFixed(1)}s ${record.model ?? '?'} ${outcome}  (${prompt})`);
	ran++;
	await new Promise((r) => setTimeout(r, DELAY_BETWEEN_RUNS_MS));
}
console.log(`Ran ${ran} this time. ${done.size + ran} of ${prompts.length} done.`);

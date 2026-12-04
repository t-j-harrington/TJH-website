// Summarises and compares eval runs in results/<run>/. Usage, from worker/:
//   npm run eval:summary                       # every run, side by side
//   npm run eval:summary -- baseline           # one run in detail, including per-model results
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

interface Record {
	id: number;
	ok: boolean;
	failureReason: string | null;
	model: string | null;
	durationMs: number;
	usage: { completionTokens: number; reasoningTokens: number } | null;
	mora: { target: number; count: number; matches: boolean; nonKana: string[] }[] | null;
	moraLinesMatching: number | null;
	perfectPattern: boolean;
	failure: { finishReason?: string; rawContent?: string } | null;
	workerLogs: string[];
}

const resultsDir = join(import.meta.dirname, 'results');
const requested = process.argv.slice(2);
const runs = requested.length
	? requested
	: (await readdir(resultsDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();

async function load(run: string): Promise<Record[]> {
	const dir = join(resultsDir, run);
	const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
	return Promise.all(files.map(async (f) => JSON.parse(await readFile(join(dir, f), 'utf8'))));
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');
const count = (rs: Record[], test: (r: Record) => boolean) => {
	const n = rs.filter(test).length;
	return `${n} (${pct(n, rs.length)})`;
};
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const touchedMandatoryReasoning = (r: Record) => r.workerLogs.some((l) => /reasoning is mandatory/i.test(l));

/** Why a run failed, in more detail than the Worker's own three reasons. */
export function failureCategory(r: Record): string | null {
	if (r.ok) return null;
	if (r.failureReason === 'timeout') return 'timed out';
	if (r.failureReason === 'busy') {
		return touchedMandatoryReasoning(r) ? 'busy: model requires reasoning' : 'busy: no model available';
	}
	const raw = r.failure?.rawContent?.trim() ?? '';
	if (r.failure?.finishReason === 'length' && !raw) return 'ran out of tokens thinking';
	if (!raw.startsWith('{')) return 'reply was not JSON';
	let data: { lines?: unknown[]; translation?: unknown[] };
	try {
		data = JSON.parse(raw);
	} catch {
		return r.failure?.finishReason === 'length' ? 'JSON cut off at token limit' : 'invalid JSON';
	}
	if (data.lines?.length !== 5) return 'wrong number of lines';
	if (data.translation?.length !== 5) return 'wrong number of translation lines';
	return 'other validation failure';
}

function overview(rs: Record[]) {
	const ok = rs.filter((r) => r.ok);
	return {
		runs: rs.length,
		validTanka: count(rs, (r) => r.ok),
		'perfect 5-7-5-7-7': count(rs, (r) => r.perfectPattern),
		'avg lines on pattern': ok.length ? (ok.reduce((n, r) => n + (r.moraLinesMatching ?? 0), 0) / ok.length).toFixed(1) : '–',
		'median time': seconds(median(rs.map((r) => r.durationMs))),
		'median tokens': median(ok.map((r) => r.usage?.completionTokens ?? 0)),
		models: new Set(rs.map((r) => r.model).filter(Boolean)).size,
	};
}

function moraByLine(rs: Record[]) {
	return Object.fromEntries(
		[0, 1, 2, 3, 4].map((i) => {
			const lines = rs.flatMap((r) => (r.mora ? [r.mora[i]] : []));
			const kana = lines.filter((l) => !l.nonKana.length);
			return [
				`line ${i + 1} (${lines[0]?.target ?? '?'})`,
				{
					'on target': pct(lines.filter((l) => l.matches).length, lines.length),
					'too short': kana.filter((l) => l.count < l.target).length,
					'too long': kana.filter((l) => l.count > l.target).length,
					'reading not kana': lines.length - kana.length,
				},
			];
		}),
	);
}

const data = new Map<string, Record[]>();
for (const run of runs) data.set(run, await load(run));

console.log('Overview');
console.table(Object.fromEntries([...data].map(([run, rs]) => [run, overview(rs)])));

const categories = [...new Set([...data.values()].flat().map(failureCategory).filter((c) => c !== null))].sort();
console.log('Failures by cause');
console.table(
	Object.fromEntries(
		categories.map((c) => [c, Object.fromEntries([...data].map(([run, rs]) => [run, rs.filter((r) => failureCategory(r) === c).length]))]),
	),
);

for (const [run, rs] of data) {
	console.log(`\n── ${run} ──`);
	const byModel = new Map<string, Record[]>();
	for (const r of rs) byModel.set(r.model ?? '(no model answered)', [...(byModel.get(r.model ?? '(no model answered)') ?? []), r]);
	console.log('By model');
	console.table(
		Object.fromEntries(
			[...byModel]
				.sort((a, b) => b[1].length - a[1].length)
				.map(([m, mrs]) => {
					const { runs, validTanka, ...rest } = overview(mrs);
					return [m, { runs, validTanka, 'perfect 5-7-5-7-7': rest['perfect 5-7-5-7-7'], 'avg lines on pattern': rest['avg lines on pattern'], 'median time': rest['median time'] }];
				}),
		),
	);
	console.log('Mora by line (valid tanka only)');
	console.table(moraByLine(rs));
}

// Per-IP sliding-window rate limit, stored in a Durable Object.

export const RATE_LIMIT = 5;
export const RATE_WINDOW_MS = 10 * 60 * 1000;

/** Sliding-window check. Returns the hits to store if allowed, or how long to wait if not. */
export function checkRateLimit(
	hits: number[],
	now: number,
): { allowed: true; hits: number[] } | { allowed: false; retryAfter: number } {
	const recent = hits.filter((t) => now - t < RATE_WINDOW_MS);
	if (recent.length >= RATE_LIMIT) {
		return { allowed: false, retryAfter: Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000) };
	}
	return { allowed: true, hits: [...recent, now] };
}

/**
 * One instance per client IP (see `idFromName` in index.ts), so each IP's request log is stored and updated in one place.
 * Workers' built-in rate-limit binding only supports 10- or 60-second windows, hence a Durable Object.
 */
export class RateLimiter {
	storage: DurableObjectStorage;

	constructor(state: DurableObjectState) {
		this.storage = state.storage;
	}

	async fetch(): Promise<Response> {
		const now = Date.now();
		const result = checkRateLimit((await this.storage.get<number[]>('hits')) ?? [], now);
		if (result.allowed) {
			await this.storage.put('hits', result.hits);
			// Clear this IP's record once its latest hit has aged out, so idle IPs don't keep storage around.
			await this.storage.setAlarm(now + RATE_WINDOW_MS);
		}
		return Response.json(result.allowed ? { allowed: true } : result);
	}

	async alarm(): Promise<void> {
		await this.storage.deleteAll();
	}
}

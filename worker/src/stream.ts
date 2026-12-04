// Reading OpenRouter's streamed (server-sent events) responses. Kept free of Workers APIs so it can be unit tested with
// plain Node.

/** One parsed `data:` line from OpenRouter's stream. Only the fields the proxy uses. */
export interface StreamChunk {
	model?: string;
	error?: unknown;
	choices?: { delta?: { content?: string | null; reasoning?: string | null }; finish_reason?: string | null }[];
	usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
}

/**
 * Yields each JSON `data:` payload in a server-sent events stream, until `data: [DONE]` or the end of the body.
 * Comment lines (OpenRouter sends `: OPENROUTER PROCESSING` as a keep-alive) and unparseable lines are skipped.
 */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamChunk> {
	const reader = body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = '';
	while (true) {
		const { value, done } = await reader.read();
		if (done) return;
		buffer += value;
		let newline: number;
		while ((newline = buffer.indexOf('\n')) !== -1) {
			const line = buffer.slice(0, newline).trim();
			buffer = buffer.slice(newline + 1);
			if (!line.startsWith('data:')) continue;
			const data = line.slice(5).trim();
			if (data === '[DONE]') return;
			try {
				yield JSON.parse(data) as StreamChunk;
			} catch {
				// A malformed line isn't worth failing the whole poem over; validation catches any real damage.
			}
		}
	}
}

/**
 * How far through the tanka the model's partial JSON has got: the number of lines with a finished reading, and
 * whether it has started the translation. Only an estimate for showing progress; the final output is validated
 * properly by parseTanka.
 */
export function writingProgress(partial: string): { linesWritten: number; translating: boolean } {
	const linesWritten = Math.min(5, (partial.match(/"kana"\s*:\s*"[^"]*"/g) ?? []).length);
	return { linesWritten, translating: partial.includes('"translation"') };
}

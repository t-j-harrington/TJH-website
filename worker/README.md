# tanka-proxy

Cloudflare Worker behind the tanka generator (`src/content/docs/projects/tanka-generator.mdx`). It keeps the
OpenRouter API key out of the browser, validates prompts, rate-limits each IP to 5 requests per 10 minutes (a
SQLite-backed Durable Object), validates the model's JSON, and turns every upstream failure into a friendly message.

Responses are streamed: once OpenRouter starts answering, the Worker sends newline-delimited JSON events (which model
picked up the request, thinking and writing progress, then the validated result) so the page can show progress. See
`StreamEvent` in `src/index.ts`. Errors before that point are plain JSON with an error status.

This is a separate package from the Astro site, with its own `package.json`. Run the commands below from `worker/`.

## Local development

```sh
npm install
cp .dev.vars.example .dev.vars   # then add your OpenRouter key
npm run dev                      # http://localhost:8787/tanka
```

In another terminal, run `npm run dev` at the repo root. In dev mode the site calls `http://localhost:8787/tanka`.

## Tests

```sh
npm test            # handler, validation, rate limiting and forced upstream errors (mocked)
npm run typecheck
```

## Deploy

```sh
npx wrangler login
npx wrangler secret put OPENROUTER_API_KEY
npm run deploy
```

On deploy, Wrangler creates the `tanka-api.tjharrington.co.uk` custom domain, because the site's DNS is on Cloudflare.
The production site calls `https://tanka-api.tjharrington.co.uk/tanka`.

## Configuration

These are set in `wrangler.jsonc` under `vars`:

- `MODEL`: comma-separated OpenRouter model IDs, tried in order when one is unavailable. The default puts Gemma 4
  first (multilingual, and it doesn't reason unless asked) and `openrouter/free` last. Keep every entry `:free` (or a
  router of free models) to stay free; a cheap paid model can go here instead.
- `MAX_TOKENS`, `TEMPERATURE`: generation limits. `MAX_TOKENS` includes hidden reasoning tokens, so keep it well
  above the ~250 tokens a tanka needs. Reasoning is switched off (`reasoning: { effort: "none" }`) for models that allow
  it, and requests time out after two minutes.
- `ALLOWED_ORIGINS`: comma-separated origins allowed to call the proxy.

Logs (`npx wrangler tail`, or the dashboard) record upstream errors and rejected model output. Prompts are not logged.

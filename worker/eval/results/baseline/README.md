# Baseline run: retrospective

100 prompts, run on 29 October (1–51) and 10 November 2026 (52–100), with the same code and settings throughout.

- **Models:** `google/gemma-4-31b-it:free`, then `google/gemma-4-26b-a4b-it:free`, then `openrouter/free` (any free
  model) as the last resort.
- **Settings:** `max_tokens` 4,000, temperature 0.7, reasoning switched off (`effort: "none"`).
- **Retry:** when a model rejected that because it requires reasoning, the Worker retried once with reasoning allowed.

## Results

| | |
| --- | --- |
| Valid tanka | 61 of 100 |
| Perfect 5-7-5-7-7 | 3 of 100 |
| Average lines on pattern, per valid tanka | 1.3 of 5 |
| Median time | 5.1 s |

## What went wrong

**1. The free router, not the prompts, caused most failures (29 of 39).** Gemma answered once in 100 runs, most likely
because Google's free pool was rate-limited, so nearly every request went to `openrouter/free`. That picks any free
model at random, including ones that can't do this job:

- **Safety classifier (5 runs).** `nvidia/nemotron-3.5-content-safety:free` isn't a writing model. It answered "User
  Safety: safe" every time.
- **Models that require reasoning (30 runs reached one).** They reject `reasoning: none`, so OpenRouter refuses the
  whole request instead of trying another model.

**2. The retry made it worse.** Retrying with reasoning allowed sent the request back to the router, which usually
picked a *different* model. That model then reasoned without limit:

- **Retries:** 26 runs were retried, and only 3 of them produced a tanka.
- **Token budget:** all 18 "ran out of tokens thinking" failures came from retries.
- **Mid-stream errors:** 4 more runs got the same "reasoning is mandatory" error mid-stream, which the retry didn't
  catch.

Runs that never reached a mandatory-reasoning model succeeded 58 times out of 70 (83%). Runs that did succeeded 3 times
out of 30 (10%).

**3. Some models just produce bad output (10 failures).** 6 invalid JSON, 1 cut off at the token limit, 1 with the
wrong number of lines and 3 with the wrong number of translation lines. In one, Nemotron Lightning returned Bashō's
古池や haiku word for word for "The frog leaps the old pond suddenly".

**4. The mora pattern is the hard part, even when the JSON is fine.** Only 3 valid tanka hit 5-7-5-7-7. Misses
overshoot about four times as often as they fall short: 174 lines too long, 43 too short. The counter was
spot-checked against the failures and is right: 田んぼの稲 刈る音や really is 11 mora for a 5-mora line. Two models
stood out:

- **Nemotron Ultra:** 12 of 12 valid, 2.8 lines on pattern on average, and 2 of the 3 perfect poems.
- **Gemma 4 31B:** wrote the third perfect poem (#83), in its only run, entirely in kana.

## Fix tried next

The next run is `curated-models`:

- **Explicit model list:** `openrouter/free` is replaced with the three free models that did best here and allow
  reasoning to be switched off: Nemotron Ultra, Nemotron Super VL and Nemotron Lightning. Three is OpenRouter's limit
  for a fallback list. Gemma is left out because it answered only once in 100 runs.
- **No retry:** removed, since no model in the list requires reasoning.
- **Everything else unchanged:** prompts, system prompt, `max_tokens` and temperature, so the comparison isolates the
  model choice.

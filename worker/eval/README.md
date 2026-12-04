# Tanka generator eval

Runs 100 fixed prompts through the tanka generator and records whether each one produces a valid tanka, and how
close it gets to the 5-7-5-7-7 pattern.

- `prompts.json`: 100 prompts in the form "{Subject} {verbs} the {noun} {adverbially}", such as "The frog leaps the
  old pond suddenly".
- `run.ts`: sends each prompt through the real Worker code (`src/index.ts`), running in Node against the real
  OpenRouter API, and saves one record per prompt to `results/<run>/NNN.json`. The only difference from production is that
  the per-visitor rate limit is switched off.
- `summarise.ts`: compares runs side by side, with failures broken down by cause, then per model for each run.
- `results/<run>/README.md`: notes on what each run tested and what it found. Start with `results/baseline/`.

```sh
npm run eval -- --run curated-models              # from worker/; needs OPENROUTER_API_KEY in .dev.vars
npm run eval -- --run curated-models --limit 10   # run at most 10
npm run eval:summary                              # every run, side by side
npm run eval:summary -- baseline                  # one run
```

The free tier allows 50 requests a day, so a full run takes several days. `run.ts` checks the remaining quota before
each prompt, stops when it reaches zero, and skips prompts that already have a result. Run it again after midnight UTC
to continue with the same `--run` name. To rerun a prompt, delete its result file.

To test a change, give it a new run name and change one thing at a time (models, system prompt, `max_tokens`), so the
comparison shows what that change did.

## Record fields

| Field | Meaning |
| --- | --- |
| `ok` | The Worker returned a valid tanka: 5 lines, each with `ja` and `kana`, and 5 lines of translation. |
| `failureReason` | `busy` (OpenRouter refused or failed), `timeout`, or `bad_output` (the model's reply failed validation). |
| `failure.rawContent` | For `bad_output`, what the model actually returned. |
| `model` | The model that answered. Null when no model answered. |
| `durationMs` | Time to the final result. |
| `usage` | Completion tokens, and how many of them were hidden reasoning. |
| `mora` | Per line: counted mora (from `src/lib/mora.ts`), target, any non-kana in the reading, and whether it matches. |
| `perfectPattern` | All five lines match 5-7-5-7-7. |
| `workerLogs` | The Worker's own log lines during the run, such as upstream errors and retries. |
| `config` | Models, `max_tokens` and temperature at the time of the run. Code changes between runs aren't recorded, so check the git history when comparing runs from different days. |

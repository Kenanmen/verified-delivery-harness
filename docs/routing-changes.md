# Routing changes

Each change to which model does which job, why it was made, and what the records show it gained.
Figures come from `evidence/live-runs/model-calls.jsonl` (every model call attempt, from 2026-12-19
10:57 UTC; the harness had no call log before that) and from `ledger/`.

Routing lives in `src/models.ts` (`DEFAULT_ROUTING`); any role can be overridden with
`MODEL_<ROLE>` in `.env`. Each role has a chain: the first model is tried, then the next on failure.

## 1. Free tiers: request-size routing and pacing (commits eb3e949 to c7cd7f9)

Why: Groq refused large requests (429, the request's max_tokens counts toward its per-minute limit)
and Gemini answered 503 "high demand". The client now estimates each request's size, skips a model
whose limit it would exceed, paces calls under each per-minute limit, and gives an overloaded model
5 tries before moving down the chain.

## 2. The examiner never uses the builder's models; the arbiter uses neither

Why: the brief asks that the checks are written by a different model from the one that writes the
code, so the builder cannot grade its own work. `src/models.ts` enforces this in code, whatever
`.env` says. Gain: an independent check of the builder; in Larkspur run 2 the gate caught the
builder's first versions (2 and 3 fix rounds before passing, `ledger/larkspur-pantry-db62cbd4.jsonl`).

## 3. Paid models through OpenRouter (commit 7827f5a, 2026-12-19 14:41 UTC)

Why: Larkspur run 1 (`ledger/larkspur-pantry-aca6d099.jsonl`) built with free models: the builder
(gemini-3.5-flash-lite) left the gate at 4 of 18 checks after 3 fix rounds, so nothing was released,
and free OpenRouter and NVIDIA models were often failing or slow. The course provided a paid
OpenRouter key. New routing: discovery gpt-5.4-mini, writer gemini-3.5-flash, builder
claude-sonnet-5.5, examiner gpt-5.4, app claude-haiku-5.5, arbiter deepseek-v4-flash; the free
models stay as fallbacks.

What the call log shows (attempts before and after the restart with this commit, about 14:45 UTC):

| Provider | Attempts | Failed | Median successful call |
|---|---|---|---|
| before: groq (free) | 34 | 0 (0%) | 776 ms |
| before: gemini (free) | 45 | 1 (2%) | 2,607 ms |
| before: nvidia (free) | 55 | 6 (10%) | 89,501 ms |
| before: openrouter (free models) | 17 | 12 (70%) | 46,138 ms |
| after: openrouter (paid) | 135 | 3 (2%) | 2,377 ms |

What the ledger shows: Larkspur run 2's first build passed the gate 19 of 19 after 2 fix rounds
(170,803 builder tokens, 529 s), and its change passed 15 of 15 (143,849 tokens, 353 s); run 1's
build never passed (122,163 tokens, 924 s). The money cost of the paid calls is not measured by the
harness (see CLAIMS.md).

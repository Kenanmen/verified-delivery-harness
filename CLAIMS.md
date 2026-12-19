# Claims

What this repository claims, the file behind each claim, and what is weak or missing.
Every figure is computed from a file here; `npm run export` regenerates `ledger/`, `conversations/`,
`deliveries/`, `molds/`, `checks-records/`, `gate-records/`, `evidence/`, RELEASES.md and RESULTS.md
from the harness's own records.

## Claims

1. **The harness builds products with models, end to end, with no client-specific code.**
   Larkspur Pantry run 2 (`01a28ed8-20a8-7210-9447-4e7d83daa4d0`): interview, mold, checks, build,
   gate, commit, deploy, deliveries and a change live. Files: `ledger/larkspur-pantry-db62cbd4.jsonl`,
   `conversations/larkspur-pantry-db62cbd4.jsonl`, `molds/larkspur-pantry-db62cbd4.json`,
   `checks-records/larkspur-pantry-db62cbd4/`, `gate-records/larkspur-pantry-db62cbd4/`,
   RELEASES.md (1.0.0 at 15:29 UTC, 1.1.0 at 15:53 UTC). The same code built the three generic
   contract-check shops on 2026-12-19 (`ledger/contract-check-shop-{fe9f5338,da773be4,78c6760b}.jsonl`).
2. **The gate is strict.** A version is released only when every check passes. Larkspur run 1
   (`ledger/larkspur-pantry-aca6d099.jsonl`): 4 of 18 checks after 3 fix rounds, not released.
   Run 2: 19 of 19 (first build), 15 of 15 (change). Gate records: `gate-records/`.
3. **Every delivery was answered once and in time in Larkspur run 2.** Sim Hours scored
   exactly_once 100 (312 of 312) and availability 100 (312 of 312); `docs/debriefs/larkspur-run-2.md`.
   Our side: `deliveries/01a28ed8-20a8-7210-9447-4e7d83daa4d0.jsonl` and RESULTS.md (per delivery).
4. **The change went live without dropping deliveries** (blue-green, `src/deploy.ts`): the
   deliveries file shows which version served each delivery; RELEASES.md shows 1.1.0 live at 15:53 UTC.
5. **Repositories and issues are made by the harness's own identity**, a GitHub App
   (`src/github.ts`, `src/builder.ts`), not a personal account; each commit names its issue and run
   (commit hashes in RELEASES.md).
6. **Routing changes and their effect:** `docs/routing-changes.md`, from `evidence/live-runs/model-calls.jsonl`.

## Disclosures (what is weak, missing or not what it may look like)

- **The Dec 16 runs were not built by models.** Halden Trail (`halden-trail-*`) and the first three
  contract-check shops (`contract-check-shop-25b47a59`, `-936d0a95`, `-678ea9ab`) used the earlier
  template path: fixed questions, a template builder and fixed checks. Their ledger rows say so
  (`fixed-questions`, `template-builder`, `fixed-checks`, model `none`). Only the Dec 19 runs used the
  model pipeline described in DESIGN.md.
- **Cost is in tokens only.** The ledger's `cost_usd` is 0 because the harness does not price model
  calls; it is not the real cost. Runs up to Larkspur run 1 used free tiers; Larkspur run 2 used paid
  OpenRouter models on the course key, whose money cost is not measured here. Sim Hours also did not
  measure cost (no model gateway).
- **The model-call log starts at 2026-12-19 10:57 UTC.** Earlier runs have ledger tokens but no
  per-call log.
- **Larkspur run 2 got most complaint cases wrong** (outcome_correctness 21, change 53;
  `docs/debriefs/larkspur-run-2.md`). Root cause: the practice systems were empty during the build,
  so the probe saw no order records; the mold writer then invented a default meal price (€10.00,
  default D3 in `molds/larkspur-pantry-db62cbd4.json`) and the builder guessed field names, so refunds
  used the wrong amount. Fix in commit 663b065: values from the client's data are read from the real
  record at run time (`ctx.extract` in `templates/frame/frame.ts`) and defaults may not invent amounts.
  This fix has not yet been proven in a graded run unless a later run is listed in RELEASES.md.
- **The interview repeated questions.** Sim Hours counted 80 questions for a budget of 54: 41 were
  retries of `ask_person` calls that timed out while Sim Hours was slow (`evidence/live-runs/world-calls.jsonl`:
  `ask_person` lines with attempt 1 or more). Fixed in commit 663b065 (a question is never resent after a timeout). Discovery found
  5 of 7 hidden requirements.
- **Three contract-check changes on 2026-12-19 did not reach `report_change_live`.** They were built,
  gated and switched, but the runs had ended first, so they are not in RELEASES.md.
- **The bakery end-to-end test** (`npm run e2e:bakery`) is our own fake client, not a Sim Hours world.
- **A teammate's hand-off notes** were read for comparison only; no code or text from them is used.

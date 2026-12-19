# Design: Verified Delivery Harness

A TypeScript (Node) service that serves Sim Hours' Factory contract v1 (`describe`, `submit_order`,
`order_status`, `deliver`). It takes a client order, interviews the client's people, writes a mold,
builds and checks an app with models, deploys it, serves its deliveries, and ships change orders live.
Nothing in the harness is specific to one client: the same code built the contract-check shop,
Halden Trail and Larkspur Pantry.

## The pipeline (src/factory.ts)

`submit_order` is answered at once; the work runs in the background. Each stage writes one ledger
line (`ledger/<product>.jsonl`: stage, harness, model, tokens, time, outcome).

1. **Discovery** (`src/interview.ts`). Reads the briefing from `view`, then asks the client's people
   with `ask_person`: planned questions, up to 3 follow-up rounds, a catch-all question to everyone,
   and a gap round for open questions and essentials nobody was asked (time zone, approvals,
   scheduled work, reply style, success, errors, delivery kinds). Budget: 54 of the 60 questions.
   Every question and answer is in `conversations/<product>.jsonl`.
2. **Mold** (`src/mold.ts`). The writer model turns the answers into mold/2: rules, each with a quote
   from an answer as its source (`checkSources` demotes a rule whose quote is not in the answers to a
   default), work kinds with their payload fields, defaults with who should confirm them, and open
   questions. Molds: `molds/<product>.json`.
3. **Probe** (`src/probe.ts`). Read-only calls to the practice systems to learn real record shapes.
4. **Checks** (`src/examiner.ts`). The examiner model writes checks from the rules: each check is a
   fake world (fixtures per tool), a delivery, and what the app must do or not do. A shape check
   rejects fixtures with field names the real records do not have. The arbiter model
   (`src/arbiter.ts`) reviews the checks; the examiner fixes the ones it finds wrong.
   Checks per version: `checks-records/<product>/<version>.json`.
5. **Build** (`src/build-logic.ts`). The builder model writes `logic.ts` on top of a fixed frame
   (`templates/frame/frame.ts`) that every product shares: idempotency keys, approvals and their
   webhooks, memory, the app's model calls (customer text passed only as data), and the rule that a
   ticket still running at 40 s is answered "deferred" and finished in the background.
6. **Gate** (`checks/gate/runner.ts`). Runs every check against the built app in a child process.
   Critical checks (money, approval, escalation, or with an event step) run twice and must agree.
   The gate is strict: a version is released only when every check passes. A failing check goes
   back to the builder with the app's own trace (fix rounds); a check the builder disputes goes to
   the arbiter. Gate records: `gate-records/<product>/<version>/`.
7. **Commit** (`src/builder.ts`, `src/github.ts`). The harness's GitHub App creates the product's
   repository and an issue for the build, commits mold and code naming the issue and the Sim Hours
   run, and pushes. The identity is the App's installation token, not a person's account.
8. **Deploy** (`src/deploy.ts`). See below. Then `mark_build_complete` (first build) or
   `report_change_live` (change).

A change order goes through the change reader (`src/change.ts`: which rules are added, updated or
removed, each quoted from the change), the examiner for the changed rules, the same build and gate
with the previous code, then a blue-green switch. A change that fails the gate is not released: the
old version stays live.

## Deployment and traffic

Traffic arrives from Sim Hours through its relay (`src/relay.ts`: 4 long-poll listeners, health
checks answered first, busy-relay retries within each item's deadline) or over HTTPS (`src/index.ts`, signed requests checked in `src/auth.ts`). The four contract tools are
in `src/handlers.ts`. The traffic channel (`src/traffic.ts`, `src/router.ts`) passes each delivery to
the product's live version, once per request_id, and records which version served it.

Blue-green (`src/deploy.ts`): the new version is started beside the live one and health-checked; then
the live pointer is switched in one assignment. A delivery that arrives during the switch is served
by whichever version the pointer named when it arrived: one already being handled by the old version
finishes there, and the next one goes to the new version, so none is dropped or handled twice
(idempotency keys come from the delivery and the tool's arguments, not from the version).
Records: `deliveries/<run>.jsonl` (version that served each delivery, status, time).

## Models and routing

Six roles (`src/models.ts`): discovery, writer, builder, examiner, app, arbiter. Each has a chain of
models with fallbacks, retries for overloaded models, and pacing under rate limits. The examiner never
uses the builder's models and the arbiter uses neither, enforced in code. Changes and their effect:
`docs/routing-changes.md`; figures: `RESULTS.md`.

## World calls

`src/world.ts`: 30 s limit per call, retries after 2, 4, 8 s for temporary failures, and no calls after
a run ends. A question to a person (`ask_person`) is not repeatable: it gets 90 s and is never sent
again after a timeout.

## Tests

`npm run check:gate-offline`, `check:discovery-offline`, `check:models-offline` (no network), and
`npm run e2e:bakery`: a fake bakery client with 14 facts (4 hidden), run end to end with real models
(interview, mold, checks, build, gate, deploy, deliveries, a change). Last real run: 19 of 19.

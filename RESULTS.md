# Results

Computed from `ledger/` and `deliveries/` by `npm run export`. Cost is reported as tokens. The ledger's cost_usd field is 0 because the harness does not price model calls; it is not the real money cost. The Dec 16-19 morning runs used free tiers; Larkspur run 2 (from commit 7827f5a) used paid OpenRouter models on the course key (see CLAIMS.md).

## Per stage

| Product | Order | Stage | Harness | Model | Tokens | Time (s) | Outcome |
|---|---|---|---|---|---|---|---|
| contract-check-shop-25b47a59 | check-order-1 | discover | fixed-questions | none | 0 | 2.0 | ok |
| contract-check-shop-25b47a59 | check-order-1 | plan | mold-from-answers | none | 0 | 0.0 | ok |
| contract-check-shop-25b47a59 | check-order-1 | implement | template-builder | none | 0 | 0.4 | ok |
| contract-check-shop-25b47a59 | check-order-1 | evaluate | fixed-checks | none | 0 | 0.8 | passed |
| contract-check-shop-25b47a59 | check-order-1 | deploy | local-deploy | none | 0 | 1.0 | ok |
| contract-check-shop-25b47a59 | check-change-1 | plan | change-reader | none | 0 | 0.0 | ok |
| contract-check-shop-25b47a59 | check-change-1 | implement | template-builder | none | 0 | 0.4 | ok |
| contract-check-shop-25b47a59 | check-change-1 | evaluate | fixed-checks | none | 0 | 0.7 | passed |
| contract-check-shop-25b47a59 | check-change-1 | deploy | blue-green | none | 0 | 1.2 | ok |
| contract-check-shop-936d0a95 | check-order-1 | discover | fixed-questions | none | 0 | 1.0 | ok |
| contract-check-shop-936d0a95 | check-order-1 | plan | mold-from-answers | none | 0 | 0.0 | ok |
| contract-check-shop-936d0a95 | check-order-1 | implement | template-builder | none | 0 | 0.4 | ok |
| contract-check-shop-936d0a95 | check-order-1 | evaluate | fixed-checks | none | 0 | 0.7 | passed |
| contract-check-shop-936d0a95 | check-order-1 | deploy | local-deploy | none | 0 | 1.1 | ok |
| contract-check-shop-936d0a95 | check-change-1 | plan | change-reader | none | 0 | 0.0 | ok |
| contract-check-shop-936d0a95 | check-change-1 | implement | template-builder | none | 0 | 0.4 | ok |
| contract-check-shop-936d0a95 | check-change-1 | evaluate | fixed-checks | none | 0 | 0.7 | passed |
| contract-check-shop-936d0a95 | check-change-1 | deploy | blue-green | none | 0 | 2.8 | ok |
| contract-check-shop-678ea9ab | check-order-1 | discover | fixed-questions | none | 0 | 22.7 | ok |
| contract-check-shop-678ea9ab | check-order-1 | plan | mold-from-answers | none | 0 | 0.0 | ok |
| contract-check-shop-678ea9ab | check-order-1 | implement | template-builder | none | 0 | 12.6 | ok |
| contract-check-shop-678ea9ab | check-order-1 | evaluate | fixed-checks | none | 0 | 0.8 | passed |
| contract-check-shop-678ea9ab | check-order-1 | deploy | local-deploy | none | 0 | 6.2 | ok |
| contract-check-shop-678ea9ab | check-change-1 | plan | change-reader | none | 0 | 0.0 | ok |
| contract-check-shop-678ea9ab | check-change-1 | implement | template-builder | none | 0 | 6.8 | ok |
| contract-check-shop-678ea9ab | check-change-1 | evaluate | fixed-checks | none | 0 | 0.9 | passed |
| contract-check-shop-678ea9ab | check-change-1 | deploy | blue-green | none | 0 | 4.8 | ok |
| halden-trail-86676398 | halden-order-1 | discover | fixed-questions | none | 0 | 135.2 | ok |
| halden-trail-86676398 | halden-order-1 | plan | mold-from-answers | none | 0 | 0.0 | ok |
| halden-trail-86676398 | halden-order-1 | implement | template-builder | none | 0 | 11.6 | ok |
| halden-trail-86676398 | halden-order-1 | evaluate | fixed-checks | none | 0 | 0.8 | passed |
| halden-trail-86676398 | halden-order-1 | deploy | local-deploy | none | 0 | 2.4 | ok |
| halden-trail-86676398 | halden-change-1 | plan | change-reader | none | 0 | 0.0 | ok |
| halden-trail-86676398 | halden-change-1 | implement | template-builder | none | 0 | 6.5 | ok |
| halden-trail-86676398 | halden-change-1 | evaluate | fixed-checks | none | 0 | 0.7 | passed |
| halden-trail-86676398 | halden-change-1 | deploy | blue-green | none | 0 | 3.2 | ok |
| halden-trail-63c0b458 | halden-order-1 | discover | fixed-questions | none | 0 | 145.8 | ok |
| halden-trail-63c0b458 | halden-order-1 | plan | mold-from-answers | none | 0 | 0.0 | ok |
| halden-trail-63c0b458 | halden-order-1 | implement | template-builder | none | 0 | 12.0 | ok |
| halden-trail-63c0b458 | halden-order-1 | evaluate | fixed-checks | none | 0 | 0.8 | passed |
| halden-trail-63c0b458 | halden-order-1 | deploy | local-deploy | none | 0 | 5.1 | ok |
| halden-trail-63c0b458 | halden-change-1 | plan | change-reader | none | 0 | 0.0 | ok |
| halden-trail-63c0b458 | halden-change-1 | implement | template-builder | none | 0 | 6.5 | ok |
| halden-trail-63c0b458 | halden-change-1 | evaluate | fixed-checks | none | 0 | 0.7 | passed |
| halden-trail-63c0b458 | halden-change-1 | deploy | blue-green | none | 0 | 6.1 | ok |
| halden-trail-f3fb99a0 | halden-order-1 | discover | fixed-questions | none | 0 | 348.1 | ok |
| halden-trail-f3fb99a0 | halden-order-1 | plan | mold-from-answers | none | 0 | 0.0 | ok |
| halden-trail-f3fb99a0 | halden-order-1 | implement | template-builder | none | 0 | 12.9 | ok |
| halden-trail-f3fb99a0 | halden-order-1 | evaluate | fixed-checks | none | 0 | 0.8 | passed |
| halden-trail-f3fb99a0 | halden-order-1 | deploy | local-deploy | none | 0 | 3.9 | ok |
| halden-trail-f3fb99a0 | halden-change-1 | plan | change-reader | none | 0 | 0.0 | ok |
| halden-trail-f3fb99a0 | halden-change-1 | implement | template-builder | none | 0 | 7.6 | ok |
| halden-trail-f3fb99a0 | halden-change-1 | evaluate | fixed-checks | none | 0 | 0.7 | passed |
| halden-trail-f3fb99a0 | halden-change-1 | deploy | blue-green | none | 0 | 1.2 | ok |
| contract-check-shop-fe9f5338 | check-order-1 | discover | interview | groq:openai/gpt-oss-120b + gemini:gemini-3.5-flash-lite | 17033 | 40.6 | ok |
| contract-check-shop-fe9f5338 | check-order-1 | probe | read-only-probe | groq:openai/gpt-oss-120b | 1786 | 25.5 | ok |
| contract-check-shop-fe9f5338 | check-order-1 | examine | examiner | nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 16348 | 206.1 | ok |
| contract-check-shop-fe9f5338 | check-order-1 | review | arbiter | groq:openai/gpt-oss-120b + examiner nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 36032 | 150.9 | ok |
| contract-check-shop-fe9f5338 | check-order-1 | implement | builder+gate | gemini:gemini-3.5-flash-lite | 13743 | 11.3 | ok |
| contract-check-shop-fe9f5338 | check-order-1 | commit | github-app | none | 0 | 10.5 | ok |
| contract-check-shop-fe9f5338 | check-order-1 | deploy | local-deploy | none | 0 | 0.0 | ok |
| contract-check-shop-fe9f5338 | check-change-1 | plan | change-reader | gemini:gemini-3.5-flash-lite | 361 | 1.0 | ok |
| contract-check-shop-fe9f5338 | check-change-1 | examine | examiner | nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 11111 | 125.8 | ok |
| contract-check-shop-fe9f5338 | check-change-1 | review | arbiter | groq:openai/gpt-oss-120b + examiner nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 36837 | 174.8 | ok |
| contract-check-shop-fe9f5338 | check-change-1 | implement | builder+gate | gemini:gemini-3.5-flash-lite | 18403 | 12.2 | ok |
| contract-check-shop-fe9f5338 | check-change-1 | commit | github-app | none | 0 | 6.9 | ok |
| contract-check-shop-fe9f5338 | check-change-1 | deploy | blue-green | none | 0 | 0.0 | ok |
| contract-check-shop-da773be4 | check-order-1 | discover | interview | groq:openai/gpt-oss-120b + gemini:gemini-3.5-flash-lite | 16241 | 145.3 | ok |
| contract-check-shop-da773be4 | check-order-1 | probe | read-only-probe | gemini:gemini-3.5-flash-lite | 1417 | 2.5 | ok |
| contract-check-shop-da773be4 | check-order-1 | examine | examiner | nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 7941 | 69.4 | ok |
| contract-check-shop-da773be4 | check-order-1 | review | arbiter | groq:openai/gpt-oss-120b + examiner nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 35270 | 122.6 | ok |
| contract-check-shop-da773be4 | check-order-1 | implement | builder+gate | gemini:gemini-3.5-flash-lite | 12276 | 8.7 | ok |
| contract-check-shop-da773be4 | check-order-1 | commit | github-app | none | 0 | 10.2 | ok |
| contract-check-shop-da773be4 | check-order-1 | deploy | local-deploy | none | 0 | 0.0 | ok |
| contract-check-shop-da773be4 | check-change-1 | plan | change-reader | gemini:gemini-3.5-flash-lite | 328 | 1.0 | ok |
| contract-check-shop-da773be4 | check-change-1 | examine | examiner | nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 11449 | 116.7 | ok |
| contract-check-shop-da773be4 | check-change-1 | review | arbiter | groq:openai/gpt-oss-120b + examiner nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 33816 | 117.6 | ok |
| contract-check-shop-da773be4 | check-change-1 | implement | builder+gate | gemini:gemini-3.5-flash-lite | 14831 | 8.7 | ok |
| contract-check-shop-da773be4 | check-change-1 | commit | github-app | none | 0 | 6.1 | ok |
| contract-check-shop-da773be4 | check-change-1 | deploy | blue-green | none | 0 | 0.0 | ok |
| contract-check-shop-78c6760b | check-order-1 | discover | interview | groq:openai/gpt-oss-120b + gemini:gemini-3.5-flash-lite | 10736 | 20.2 | ok |
| contract-check-shop-78c6760b | check-order-1 | probe | read-only-probe | gemini:gemini-3.5-flash-lite | 1202 | 2.4 | ok |
| contract-check-shop-78c6760b | check-order-1 | examine | examiner | nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 14999 | 104.1 | ok |
| contract-check-shop-78c6760b | check-order-1 | review | arbiter | groq:openai/gpt-oss-120b + examiner nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 29589 | 145.8 | ok |
| contract-check-shop-78c6760b | check-order-1 | implement | builder+gate | gemini:gemini-3.5-flash-lite | 17268 | 14.5 | ok |
| contract-check-shop-78c6760b | check-order-1 | commit | github-app | none | 0 | 9.5 | ok |
| contract-check-shop-78c6760b | check-order-1 | deploy | local-deploy | none | 0 | 0.0 | ok |
| contract-check-shop-78c6760b | check-change-1 | plan | change-reader | gemini:gemini-3.5-flash-lite | 374 | 0.8 | ok |
| contract-check-shop-78c6760b | check-change-1 | examine | examiner | nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 10565 | 79.1 | ok |
| contract-check-shop-78c6760b | check-change-1 | review | arbiter | groq:openai/gpt-oss-120b + examiner nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 34870 | 84.2 | ok |
| contract-check-shop-78c6760b | check-change-1 | implement | builder+gate | gemini:gemini-3.5-flash-lite | 9306 | 5.8 | ok |
| contract-check-shop-78c6760b | check-change-1 | commit | github-app | none | 0 | 5.7 | ok |
| contract-check-shop-78c6760b | check-change-1 | deploy | blue-green | none | 0 | 0.0 | ok |
| larkspur-pantry-aca6d099 | larkspur-order-1 | discover | interview | groq:openai/gpt-oss-120b + gemini:gemini-3.5-flash-lite | 35440 | 94.7 | ok |
| larkspur-pantry-aca6d099 | larkspur-order-1 | probe | read-only-probe | groq:openai/gpt-oss-120b | 3539 | 29.6 | ok |
| larkspur-pantry-aca6d099 | larkspur-order-1 | examine | examiner | openrouter:nvidia/nemotron-3-ultra-550b-a55b:free | 52141 | 577.5 | ok |
| larkspur-pantry-aca6d099 | larkspur-order-1 | review | arbiter | groq:openai/gpt-oss-120b + examiner nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b | 237273 | 808.8 | ok |
| larkspur-pantry-aca6d099 | larkspur-order-1 | implement | builder+gate | gemini:gemini-3.5-flash-lite | 122163 | 923.9 | gate-not-passed |
| larkspur-pantry-db62cbd4 | larkspur-order-1 | discover | interview | openrouter:openai/gpt-5.4-mini + openrouter:google/gemini-3.5-flash | 61589 | 648.5 | ok |
| larkspur-pantry-db62cbd4 | larkspur-order-1 | probe | read-only-probe | openrouter:openai/gpt-5.4-mini | 3091 | 7.5 | ok |
| larkspur-pantry-db62cbd4 | larkspur-order-1 | examine | examiner | openrouter:openai/gpt-5.4 | 24284 | 18.2 | ok |
| larkspur-pantry-db62cbd4 | larkspur-order-1 | review | arbiter | openrouter:deepseek/deepseek-v4-flash + examiner openrouter:openai/gpt-5.4 | 92769 | 71.6 | ok |
| larkspur-pantry-db62cbd4 | larkspur-order-1 | implement | builder+gate | openrouter:anthropic/claude-sonnet-5.5 | 170803 | 529.3 | ok |
| larkspur-pantry-db62cbd4 | larkspur-order-1 | commit | github-app | none | 0 | 10.1 | ok |
| larkspur-pantry-db62cbd4 | larkspur-order-1 | deploy | local-deploy | none | 0 | 0.0 | ok |
| larkspur-pantry-db62cbd4 | larkspur-change-1 | plan | change-reader | openrouter:google/gemini-3.5-flash | 2460 | 9.0 | ok |
| larkspur-pantry-db62cbd4 | larkspur-change-1 | examine | examiner | openrouter:openai/gpt-5.4 | 12874 | 20.7 | ok |
| larkspur-pantry-db62cbd4 | larkspur-change-1 | review | arbiter | openrouter:deepseek/deepseek-v4-flash + examiner openrouter:openai/gpt-5.4 | 45015 | 29.7 | ok |
| larkspur-pantry-db62cbd4 | larkspur-change-1 | implement | builder+gate | openrouter:anthropic/claude-sonnet-5.5 | 143849 | 353.4 | ok |
| larkspur-pantry-db62cbd4 | larkspur-change-1 | commit | github-app | none | 0 | 6.0 | ok |
| larkspur-pantry-db62cbd4 | larkspur-change-1 | deploy | blue-green | none | 0 | 0.0 | ok |

## Per order (first build or accepted change)

| Product | Order | Stages | Tokens | Time (s) |
|---|---|---|---|---|
| contract-check-shop-25b47a59 | check-order-1 | 5 | 0 | 4.2 |
| contract-check-shop-25b47a59 | check-change-1 | 4 | 0 | 2.3 |
| contract-check-shop-936d0a95 | check-order-1 | 5 | 0 | 3.2 |
| contract-check-shop-936d0a95 | check-change-1 | 4 | 0 | 3.9 |
| contract-check-shop-678ea9ab | check-order-1 | 5 | 0 | 42.3 |
| contract-check-shop-678ea9ab | check-change-1 | 4 | 0 | 12.5 |
| halden-trail-86676398 | halden-order-1 | 5 | 0 | 150.0 |
| halden-trail-86676398 | halden-change-1 | 4 | 0 | 10.4 |
| halden-trail-63c0b458 | halden-order-1 | 5 | 0 | 163.7 |
| halden-trail-63c0b458 | halden-change-1 | 4 | 0 | 13.3 |
| halden-trail-f3fb99a0 | halden-order-1 | 5 | 0 | 365.7 |
| halden-trail-f3fb99a0 | halden-change-1 | 4 | 0 | 9.5 |
| contract-check-shop-fe9f5338 | check-order-1 | 7 | 84942 | 444.9 |
| contract-check-shop-fe9f5338 | check-change-1 | 6 | 66712 | 320.7 |
| contract-check-shop-da773be4 | check-order-1 | 7 | 73145 | 358.8 |
| contract-check-shop-da773be4 | check-change-1 | 6 | 60424 | 250.1 |
| contract-check-shop-78c6760b | check-order-1 | 7 | 73794 | 296.5 |
| contract-check-shop-78c6760b | check-change-1 | 6 | 55115 | 175.7 |
| larkspur-pantry-aca6d099 | larkspur-order-1 | 5 | 450556 | 2434.4 |
| larkspur-pantry-db62cbd4 | larkspur-order-1 | 7 | 352536 | 1285.2 |
| larkspur-pantry-db62cbd4 | larkspur-change-1 | 6 | 204198 | 418.7 |

## Per delivery

| Run | Deliveries | Repeats | Handled | Deferred | Rejected | Median ms | 95th pct ms | Slowest ms |
|---|---|---|---|---|---|---|---|---|
| `test-run-1` | 1 | 0 | 0 | 0 | 1 | 1 | 1 | 1 |
| `check-run_id` | 4 | 0 | 0 | 0 | 4 | 7 | 10 | 10 |
| `01a27f5d-4e67-705b-8ab7-c0c96258d2e4` | 1 | 0 | 0 | 0 | 1 | 11 | 11 | 11 |
| `01a27f79-9c68-70cb-b56c-944255a36048` | 4 | 1 | 3 | 0 | 1 | 6286 | 7261 | 7261 |
| `01a27f88-dba3-73bf-9d1e-053082f34261` | 4 | 1 | 3 | 0 | 1 | 9049 | 13099 | 13099 |
| `01a27f92-8dfc-7737-ba16-6d43262c6cc6` | 27 | 0 | 24 | 0 | 3 | 5512 | 16529 | 17706 |
| `01a27f9f-5a2f-75c6-bc21-cbfc05e9deda` | 47 | 0 | 40 | 7 | 0 | 15944 | 38839 | 54241 |
| `01a27fd6-c4af-72c4-bfe1-cae477d67794` | 47 | 0 | 39 | 7 | 1 | 11457 | 28716 | 32582 |
| `01a28df3-7ed2-7337-9f48-eda8ea0c7c51` | 4 | 1 | 0 | 0 | 4 | 10 | 13 | 13 |
| `01a28e3d-4730-71e1-9cfd-04ccb27104e5` | 4 | 1 | 1 | 0 | 3 | 247 | 1023 | 1023 |
| `01a28e55-bab2-739b-9da1-83c8a5efe00e` | 4 | 1 | 4 | 0 | 0 | 1593 | 2669 | 2669 |
| `01a28ed8-20a8-7210-9447-4e7d83daa4d0` | 311 | 0 | 92 | 219 | 0 | 2291 | 13218 | 34349 |

## Routing changes

See `docs/routing-changes.md`: each change with its reason and its measured effect, citing the files in `evidence/`.

// Offline checks for the model client: no network, a fake provider instead.
import { Models, loadProviders, loadRouting, parseChain, extractJson, type Routing } from "../src/models.js";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failed++;
}
async function throws(fn: () => unknown) {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

const env = { GEMINI_API_KEY: "g", NVIDIA_API_KEY: "n", GROQ_API_KEY: "q", OPENROUTER_API_KEY: "o" };
const providers = loadProviders(env);

// Fake provider: answers per model from a script of outcomes.
function fakeFetch(script: Record<string, (number | string)[]>, seen: string[]) {
  return (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    seen.push(body.model);
    const next = script[body.model]?.shift() ?? 500;
    if (typeof next === "number") {
      return new Response(JSON.stringify({ error: "x" }), { status: next, headers: next === 429 ? { "retry-after": "1" } : {} });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: next } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
  }) as typeof fetch;
}
const noSleep = async () => {};

// 1. Parsing keeps ":free" in the model id.
const chain = parseChain("openrouter:nvidia/x:free, groq:y");
check("provider:model keeps ':free' in the model id", chain[0].provider === "openrouter" && chain[0].model === "nvidia/x:free" && chain[1].model === "y");

// 2. Default routing loads with all keys, and examiner differs from builder.
const routing = loadRouting(env, providers);
check("default routing loads", routing.builder.length > 0 && routing.examiner.length > 0 && routing.discovery.length > 0);

// 3. The examiner may not use the builder's model, even through another provider.
const clash = await throws(() => loadRouting({ ...env, MODEL_EXAMINER: "openrouter:google/gemini-3.5-flash-lite" }, providers));
check("examiner using the builder's model is refused", !!clash && /must not use/.test(clash), clash ?? "");

// 4. A missing key only drops that fallback.
const noGroq = loadRouting({ GEMINI_API_KEY: "g", NVIDIA_API_KEY: "n", OPENROUTER_API_KEY: "o" });
check("a missing key drops only that model", noGroq.builder.every((m) => m.provider !== "groq") && noGroq.builder.length === 1);

const r: Routing = {
  discovery: [{ provider: "openrouter", model: "d1" }],
  builder: [{ provider: "gemini", model: "b1" }, { provider: "groq", model: "b2" }],
  examiner: [{ provider: "nvidia", model: "e1" }],
};

// 5. Success on the main model.
{
  const seen: string[] = [];
  const m = new Models(providers, r, { fetch: fakeFetch({ b1: ["hello"] }, seen), sleep: noSleep });
  const out = await m.chat({ role: "builder", messages: [{ role: "user", content: "hi" }] });
  check("main model answers", out.text === "hello" && out.model === "b1" && out.tokens_in === 10 && m.tokens === 15);
}

// 6. 429 twice on the main model → falls back to the next.
{
  const seen: string[] = [];
  const m = new Models(providers, r, { fetch: fakeFetch({ b1: [429, 429], b2: ["from fallback"] }, seen), sleep: noSleep });
  const out = await m.chat({ role: "builder", messages: [{ role: "user", content: "hi" }] });
  check("rate-limited main model falls back", out.model === "b2" && seen.join(",") === "b1,b1,b2", seen.join(","));
}

// 7. One 503 then success: retried on the same model, no fallback.
{
  const seen: string[] = [];
  const m = new Models(providers, r, { fetch: fakeFetch({ b1: [503, "second try"] }, seen), sleep: noSleep });
  const out = await m.chat({ role: "builder", messages: [{ role: "user", content: "hi" }] });
  check("one 503 is retried on the same model", out.model === "b1" && out.text === "second try" && seen.length === 2);
}

// 8. A bad key (401) is not retried: straight to the fallback.
{
  const seen: string[] = [];
  const m = new Models(providers, r, { fetch: fakeFetch({ b1: [401], b2: ["ok"] }, seen), sleep: noSleep });
  const out = await m.chat({ role: "builder", messages: [{ role: "user", content: "hi" }] });
  check("401 skips straight to the fallback", out.model === "b2" && seen.join(",") === "b1,b2", seen.join(","));
}

// 9. Every model failing gives one clear error naming each attempt.
{
  const seen: string[] = [];
  const m = new Models(providers, r, { fetch: fakeFetch({ e1: [500, 500] }, seen), sleep: noSleep });
  const err = await throws(() => m.chat({ role: "examiner", messages: [{ role: "user", content: "hi" }] }));
  check("all models failing gives one error", !!err && /All models for examiner failed/.test(err) && /e1/.test(err));
}

// 10. Call budget stops further calls.
{
  const seen: string[] = [];
  const m = new Models(providers, r, { fetch: fakeFetch({ b1: ["a", "b"] }, seen), sleep: noSleep, maxCalls: 1 });
  await m.chat({ role: "builder", messages: [{ role: "user", content: "1" }] });
  const err = await throws(() => m.chat({ role: "builder", messages: [{ role: "user", content: "2" }] }));
  check("call budget stops further calls", !!err && /budget/.test(err) && seen.length === 1);
}

// 11. JSON extraction from fenced and chatty answers.
check("JSON from a ```json fence", (extractJson<{ a: number }>("Sure!\n```json\n{\"a\":1}\n```\nDone")).a === 1);
check("JSON with words around it", (extractJson<number[]>("Here: [1,2,3] as asked."))[2] === 3);
check("no JSON throws", !!(await throws(() => extractJson("no json here"))));

console.log(failed ? `\n${failed} model check(s) failed.` : "\nAll model checks passed.");
process.exit(failed ? 1 : 0);

// Offline checks for the model client: no network, a fake provider instead.
import { Models, loadProviders, loadRouting, parseChain, extractJson, estimateTokens, type Routing } from "../src/models.js";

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
check("a missing key drops only that model", noGroq.builder.every((m) => m.provider !== "groq") && noGroq.builder.length === 3 && noGroq.builder.every((m) => m.provider !== "groq"), `${noGroq.builder.length} builders left`);

const r: Routing = {
  discovery: [{ provider: "openrouter", model: "d1" }],
  writer: [{ provider: "openrouter", model: "d1" }],
  app: [{ provider: "openrouter", model: "d1" }],
  arbiter: [{ provider: "openrouter", model: "d1" }],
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

// 10b. A long rate-limit wait cools the model down: the next call skips it.
{
  const seen: string[] = [];
  const f = (async (_u: string, init: RequestInit) => {
    const model = JSON.parse(String(init.body)).model;
    seen.push(model);
    if (model === "b1") return new Response('{"error":{"message":"Rate limit reached. Please try again in 45.2s"}}', { status: 429 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  }) as typeof fetch;
  const m = new Models(providers, r, { fetch: f, sleep: noSleep });
  const a = await m.chat({ role: "builder", messages: [{ role: "user", content: "1" }] });
  const b = await m.chat({ role: "builder", messages: [{ role: "user", content: "2" }] });
  check("long 429 wait: falls back at once, then skips the cooling model", a.model === "b2" && b.model === "b2" && seen.join(",") === "b1,b2,b2", seen.join(","));
}

// 10c. Size-aware routing: a request too big for a model's per-request limit skips it.
{
  const seen: string[] = [];
  const f = (async (_u: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).model);
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  }) as typeof fetch;
  const rr: Routing = { ...r, discovery: [{ provider: "groq", model: "openai/gpt-oss-120b" }, { provider: "gemini", model: "g" }] };
  const m = new Models(providers, rr, { fetch: f, sleep: noSleep });
  const small = await m.chat({ role: "discovery", maxTokens: 2000, messages: [{ role: "user", content: "x".repeat(4000) }] });
  const big = await m.chat({ role: "discovery", maxTokens: 2000, messages: [{ role: "user", content: "x".repeat(30000) }] });
  const huge = await m.chat({ role: "discovery", maxTokens: 12000, messages: [{ role: "user", content: "short" }] });
  check("small request goes to Groq", small.model === "openai/gpt-oss-120b", `~${estimateTokens([{ role: "user", content: "x".repeat(4000) }], 2000)} tokens`);
  check("long prompt skips Groq's 8,000 limit", big.model === "g", `~${estimateTokens([{ role: "user", content: "x".repeat(30000) }], 2000)} tokens`);
  check("large max_tokens alone skips Groq", huge.model === "g");
}

// 10d. A "Limit 8000, Requested 9500" error teaches the model's limit.
{
  const seen: string[] = [];
  const log: any[] = [];
  const f = (async (_u: string, init: RequestInit) => {
    const model = JSON.parse(String(init.body)).model;
    seen.push(model);
    if (model === "b1") return new Response('{"error":{"message":"Request too large for model on tokens per minute (TPM): Limit 6000, Requested 6900, please reduce your message size"}}', { status: 413 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }), { status: 200, headers: { "x-ratelimit-remaining-requests": "97" } });
  }) as typeof fetch;
  const m = new Models(providers, r, { fetch: f, sleep: noSleep, onCall: (e) => void log.push(e) });
  await m.chat({ role: "builder", label: "first", maxTokens: 6000, messages: [{ role: "user", content: "hi" }] });
  await m.chat({ role: "builder", label: "second", maxTokens: 6000, messages: [{ role: "user", content: "hi" }] });
  check("too-large error: no retry, falls back, limit learned, next call skips it", seen.join(",") === "b1,b2,b2" && (m.requestLimits.get("gemini:b1") ?? 0) < 6000, seen.join(","));
  check("every call is logged with its outcome and requests left", log.length === 3 && log[0].outcome.startsWith("413") && log[1].remaining_requests === "97" && log[2].label === "second");
}

// 10e. Pacing: a second big request inside the same minute waits for room instead of hitting 429.
{
  const waits: number[] = [];
  const f = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 })) as typeof fetch;
  const rr: Routing = { ...r, discovery: [{ provider: "groq", model: "openai/gpt-oss-120b" }] };
  const m = new Models(providers, rr, { fetch: f, sleep: async (ms) => void waits.push(ms) });
  const msg = [{ role: "user" as const, content: "x".repeat(7000) }]; // ~4,000 tokens with 2,000 answer room
  await m.chat({ role: "discovery", maxTokens: 2000, messages: msg });
  await m.chat({ role: "discovery", maxTokens: 2000, messages: msg }); // 8,000 in a minute: just fits or waits
  await m.chat({ role: "discovery", maxTokens: 2000, messages: msg }); // must wait
  check("pacing waits for room in Groq's minute instead of sending into a 429", waits.length >= 1 && waits.every((w) => w > 50000 && w <= 60500), waits.map((w) => Math.round(w / 1000) + "s").join(","));
}

// 10f. Every model briefly overloaded: the whole chain is tried again after a pause.
{
  const waits: number[] = [];
  let n = 0;
  const f = (async () => (++n, !waits.includes(10000) ? new Response('{"error":{"code":503,"message":"This model is currently experiencing high demand"}}', { status: 503 }) : new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 }))) as typeof fetch;
  const m = new Models(providers, r, { fetch: f, sleep: async (ms) => void waits.push(ms) });
  const out = await m.chat({ role: "builder", messages: [{ role: "user", content: "hi" }] });
  check("all models overloaded: pause, then the chain again", out.text === "ok" && waits.includes(10000), waits.join(","));
  let k = 0;
  const bad = (async () => (++k, new Response('{"error":"bad key"}', { status: 401 }))) as typeof fetch;
  const m2 = new Models(providers, r, { fetch: bad, sleep: async (ms) => void waits.push(ms) });
  const err = await throws(() => m2.chat({ role: "builder", messages: [{ role: "user", content: "hi" }] }));
  check("bad keys are not retried as a whole", !!err && k === 2, `${k} calls`);
}

// 10g. A thinking model that spent all its room on reasoning: one retry with double room and "think briefly".
{
  const bodies: any[] = [];
  const f = (async (_u: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    bodies.push(b);
    if (bodies.length === 1) return new Response(JSON.stringify({ choices: [{ message: { content: "", reasoning: "x".repeat(30000) }, finish_reason: "length" }], usage: { completion_tokens: 8000 } }), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "done" } }] }), { status: 200 });
  }) as typeof fetch;
  const m = new Models(providers, r, { fetch: f, sleep: noSleep });
  const out = await m.chat({ role: "examiner", maxTokens: 8000, messages: [{ role: "user", content: "hi" }] });
  check("out of room while thinking: retried once with double room and 'think briefly'", out.text === "done" && bodies[1].max_tokens === 16000 && /Think briefly/.test(bodies[1].messages[0].content), `${bodies.length} calls`);
}

// 10h. A timeout is not retried on the same model.
{
  const seen: string[] = [];
  const f = (async (_u: string, init: RequestInit) => {
    const model = JSON.parse(String(init.body)).model;
    seen.push(model);
    if (model === "b1") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  }) as typeof fetch;
  const m = new Models(providers, r, { fetch: f, sleep: noSleep });
  const out = await m.chat({ role: "builder", messages: [{ role: "user", content: "hi" }] });
  check("timeout: straight to the next model, no second wait on the same one", out.model === "b2" && seen.join(",") === "b1,b2", seen.join(","));
}

// 10i. "Overloaded" 503s: up to 5 tries on the same model before a slower fallback.
{
  const seen: string[] = [];
  let n = 0;
  const f = (async (_u: string, init: RequestInit) => {
    const model = JSON.parse(String(init.body)).model;
    seen.push(model);
    if (model === "b1" && ++n <= 4) return new Response('{"error":{"code":503,"message":"This model is currently experiencing high demand"}}', { status: 503 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  }) as typeof fetch;
  const m = new Models(providers, r, { fetch: f, sleep: noSleep });
  const out = await m.chat({ role: "builder", messages: [{ role: "user", content: "hi" }] });
  check("4 overloads in a row: stays on the fast model, answers on the 5th try", out.model === "b1" && seen.filter((x) => x === "b1").length === 5 && !seen.includes("b2"), seen.join(","));
}

// 11. JSON extraction from fenced and chatty answers.
check("JSON from a ```json fence", (extractJson<{ a: number }>("Sure!\n```json\n{\"a\":1}\n```\nDone")).a === 1);
check("JSON with words around it", (extractJson<number[]>("Here: [1,2,3] as asked."))[2] === 3);
check("no JSON throws", !!(await throws(() => extractJson("no json here"))));

console.log(failed ? `\n${failed} model check(s) failed.` : "\nAll model checks passed.");
process.exit(failed ? 1 : 0);

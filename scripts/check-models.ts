// Live check, run on your Mac (it needs the internet and your keys in .env):
//   npm run check:models
// 1. Lists the models each provider offers that match the ones we route to,
//    so a wrong model id shows up here and not in the middle of a run.
// 2. Sends a short "hello" to EVERY model in every role's chain, main and fallbacks.
import { loadProviders, loadRouting, Models, type ModelRef } from "../src/models.js";

const providers = loadProviders();
const routing = loadRouting(process.env, providers);
console.log("Providers with a key:", Object.keys(providers).join(", ") || "none");
for (const [role, chain] of Object.entries(routing)) {
  console.log(`${role.padEnd(9)} → ${chain.map((m) => `${m.provider}:${m.model}`).join("  then  ")}`);
}

console.log("\n== Do the routed model ids exist? ==");
for (const p of Object.values(providers)) {
  try {
    const res = await fetch(`${p.baseUrl}/models`, { headers: { authorization: `Bearer ${p.apiKey}` }, signal: AbortSignal.timeout(20000) });
    const data: any = await res.json().catch(() => ({}));
    const ids: string[] = (data?.data ?? data?.models ?? []).map((m: any) => String(m.id ?? m.name ?? "").replace(/^models\//, ""));
    const wanted = Object.values(routing).flat().filter((m) => m.provider === p.name);
    for (const w of wanted) console.log(`${ids.includes(w.model) ? "found  " : "MISSING"}  ${p.name}:${w.model}`);
    if (wanted.some((w) => !ids.includes(w.model))) {
      const hint = ids.filter((id) => /nemotron|gemini|gpt-oss|llama|qwen|deepseek|:free/i.test(id)).slice(0, 25);
      console.log(`   ${p.name} offers (${ids.length} total), e.g.: ${hint.join(", ")}`);
    }
  } catch (e) {
    console.log(`ERROR  ${p.name}: could not list models (${e instanceof Error ? e.message : e})`);
  }
}

console.log("\n== Hello to every routed model ==");
let failed = 0;
const done = new Set<string>();
for (const [role, chain] of Object.entries(routing)) {
  for (const ref of chain as ModelRef[]) {
    const k = `${ref.provider}:${ref.model}`;
    if (done.has(k)) continue;
    done.add(k);
    // A one-model routing so this tests exactly this model, with no fallback.
    const one = new Models(providers, { discovery: [ref], writer: [ref], builder: [ref], examiner: [ref], app: [ref], arbiter: [ref] });
    try {
      const r = await one.chat({ role: "builder", messages: [{ role: "user", content: 'Reply with exactly: {"hello":"world"}' }], json: true, maxTokens: 2000, timeoutMs: 90000 });
      console.log(`PASS  ${role.padEnd(9)} ${k}  ${r.ms} ms  ${r.tokens_out} tokens out  "${r.text.trim().slice(0, 40)}"`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${role.padEnd(9)} ${k}  ${e instanceof Error ? e.message.slice(0, 300) : e}`);
    }
  }
}
console.log(failed ? `\n${failed} model(s) failed. Paste this output to Claude.` : "\nEvery routed model answered.");
process.exit(failed ? 1 : 0);

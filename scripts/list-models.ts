// Lists the models each provider offers with your keys (run on your Mac):
//   npm run list:models
import { loadProviders } from "../src/models.js";
const want = /gpt-oss|qwen|coder|deepseek|llama-4|llama-3\.3|kimi|glm|mistral|devstral|nemotron|gemini|minimax/i;
for (const p of Object.values(loadProviders())) {
  try {
    const res = await fetch(`${p.baseUrl}/models`, { headers: { authorization: `Bearer ${p.apiKey}` }, signal: AbortSignal.timeout(20000) });
    const data: any = await res.json();
    const ids: string[] = (data?.data ?? data?.models ?? []).map((m: any) => String(m.id ?? m.name ?? "").replace(/^models\//, ""));
    const shown = ids.filter((id) => want.test(id) && (p.name !== "openrouter" || id.endsWith(":free")));
    console.log(`\n== ${p.name} (${ids.length} models; ${shown.length} shown) ==\n${shown.sort().join("\n")}`);
  } catch (e) {
    console.log(`\n== ${p.name}: could not list (${e instanceof Error ? e.message : e})`);
  }
}

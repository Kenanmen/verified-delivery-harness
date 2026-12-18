// Live discovery test (run on your Mac: needs your model keys):
//   npm run check:discovery
// Real models interview the fake bakery's people. Scores how many of the 14
// facts were found (4 are hidden) and whether the mold kept them.
import { mkdir, writeFile } from "node:fs/promises";
import { interview } from "../src/interview.js";
import { Models } from "../src/models.js";
import { bakeryWorld, REQUEST, scoreDiscovery } from "../checks/fake-clients/bakery.js";

await mkdir("data/test", { recursive: true });
const calls: any[] = [];
const models = Models.fromEnv(process.env, (e) => void calls.push(e));
const world = bakeryWorld();
const started = Date.now();
const log: any[] = [];
const r = await interview({
  world, models, request: REQUEST, clientName: "Brightwell Bakery", productId: "bakery-test", version: "1.0.0",
  record: async (e) => void log.push(e), log: (m) => console.log(m),
});
const secs = Math.round((Date.now() - started) / 1000);
await mkdir("data/test", { recursive: true });
await writeFile("data/test/bakery-mold.json", JSON.stringify(r.mold, null, 2));
await writeFile("data/test/bakery-conversation.json", JSON.stringify(log, null, 2));

const score = scoreDiscovery(r.answers, r.mold);
console.log("\nfact          hidden  found  in mold");
for (const s of score) console.log(`${s.id.padEnd(13)} ${s.hidden ? "yes   " : "      "}  ${s.found ? "yes  " : "NO   "}  ${s.in_mold ? "yes" : "NO"}`);
const found = score.filter((s) => s.found).length, kept = score.filter((s) => s.in_mold).length;
const hidden = score.filter((s) => s.hidden), hiddenFound = hidden.filter((s) => s.found).length;
console.log(`\nFound ${found}/${score.length} facts (hidden: ${hiddenFound}/${hidden.length}); mold kept ${kept}/${score.length}.`);
console.log(`${r.answers.length} questions, ${r.mold.rules.length} rules, ${r.mold.defaults.length} defaults, ${r.mold.open_questions.length} open questions.`);
console.log(`Models: ${r.use.models.join(", ")}; ${r.use.calls} calls, ${r.use.tokens} tokens; ${secs} s.`);
await writeFile("data/test/model-calls.json", JSON.stringify(calls, null, 2));
console.log("\nModel calls (each attempt):");
for (const c of calls) console.log(`  ${c.provider}:${c.model.split("/").pop()}  ~${c.est_tokens} tok est  ${c.tokens_in}+${c.tokens_out} used  ${Math.round(c.ms / 1000)}s  ${String(c.outcome).slice(0, 90)}${c.remaining_requests ? `  (Groq requests left today: ${c.remaining_requests})` : ""}`);
if (r.notes.length) console.log(`Notes: ${r.notes.join(" | ")}`);
console.log("Mold: data/test/bakery-mold.json  Conversation: data/test/bakery-conversation.json");

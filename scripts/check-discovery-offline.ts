// Offline checks for model-driven discovery: a scripted model, the fake bakery.
import { interview, similar, uncoveredEssentials } from "../src/interview.js";
import { Models, type Routing } from "../src/models.js";
import { checkSources, factsIn, missingFacts, normalizeMold, quoteMatches } from "../src/mold.js";
import { bakeryWorld, REQUEST } from "../checks/fake-clients/bakery.js";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};

// --- unit checks on the mold helpers ---
check("quote matching is loose but real", quoteMatches("custom cakes need 48 hours notice", "Custom cakes need at least 48 hours' notice before pickup.") && !quoteMatches("refunds over $500 need approval", "Custom cakes need 48 hours."));
check("facts are found", ["$120", "50%", "72 hours", "#bakery-approvals", "2pm", "thursdays"].every((f) => factsIn("Orders over $120 need a 50% deposit; 72 hours; #bakery-approvals; after 2pm; not Thursdays.").includes(f)), factsIn("Orders over $120 need a 50% deposit; 72 hours; #bakery-approvals; after 2pm; not Thursdays.").join("|"));

check("near-duplicate questions are recognised", similar("Which refunds need approval, and above what amount?", "Above what amount do refunds need approval?") && !similar("Which refunds need approval?", "What time zone do you use?"));

const un = uncoveredEssentials(["How do you measure success?", "Which refunds need approval?", "What happens when the system is down?", "Which messages should go to a teamchat channel?"]);
check("essentials not yet asked are found", un.some((t) => /person/.test(t)) && un.some((t) => /time zone/.test(t)) && !un.some((t) => /approval/.test(t)), un.length + " uncovered");

// --- the interview, with a scripted model ---
const prompts: string[] = [];
const scripted = (async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body));
  const prompt: string = body.messages.map((m: any) => m.content).join("\n");
  prompts.push(prompt);
  let out: any = { questions: [] };
  if (prompt.includes("appear nowhere in the draft")) {
    out = {
      summary: "Bakery order desk",
      rules: [
        { id: "R1", text: "Custom cakes need 48 hours notice.", category: "decision", applies_to: ["order.created"], source: { kind: "answer", ref: "A2", quote: "Custom cakes need at least 48 hours" } },
        { id: "R2", text: "Orders over $120 need a 50% deposit.", category: "money", applies_to: ["order.created"], source: { kind: "answer", ref: "A3", quote: "Orders over $120 need a 50% deposit" } },
      ],
      work: [{ kind: "order.created", description: "new order", steps: ["R1", "R2"] }],
      success: [{ text: "80% of orders confirmed without staff", source: { kind: "answer", ref: "A1" } }],
    };
  } else if (prompt.includes("Write the mold")) {
    out = {
      summary: "Bakery order desk",
      rules: [
        { id: "R1", text: "Custom cakes need 48 hours notice.", category: "decision", applies_to: ["order.created"], source: { kind: "answer", ref: "A2", quote: "Custom cakes need at least 48 hours" } },
        { id: "R9", text: "Refunds over $999 need the CEO.", category: "approval", applies_to: ["all"], source: { kind: "answer", ref: "A99", quote: "CEO" } },
      ],
      work: [{ kind: "order.created", description: "new order", steps: ["R1"] }],
      success: [{ text: "80% of orders confirmed without staff", source: { kind: "answer", ref: "A1" } }],
    };
  } else if (prompt.includes("Plan the next questions")) {
    out = { questions: [
      { persona_id: "ana", question: "Which refunds need approval, and above what amount?" },
      { persona_id: "ana", question: "Which refunds need approval, and above what amount?" }, // duplicate
      { persona_id: "nobody", question: "Who are you?" }, // unknown person
      { persona_id: "leo", question: "x".repeat(700) }, // too long: cut to 500
      ...Array.from({ length: 80 }, (_, i) => ({ persona_id: "raj", question: `What is your rule for alpha${i} beta${i}?` })), // over budget
      { persona_id: "ana", question: "Above what amount do refunds need approval?" }, // near-duplicate of the first
    ] };
  } else if (prompt.includes("Find what is still open")) {
    out = { done: true, questions: [] };
  }
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }), { status: 200 });
}) as typeof fetch;

const routing: Routing = { discovery: [{ provider: "groq", model: "fake" }], writer: [{ provider: "groq", model: "fake" }], app: [{ provider: "groq", model: "fake" }], arbiter: [{ provider: "groq", model: "fake" }], builder: [{ provider: "gemini", model: "b" }], examiner: [{ provider: "nvidia", model: "e" }] };
const models = new Models({ groq: { name: "groq", baseUrl: "http://x", apiKey: "k" } }, routing, { fetch: scripted, sleep: async () => {} });
const world = bakeryWorld();
const recorded: any[] = [];
const r = await interview({ world, models, request: REQUEST, clientName: "Brightwell Bakery", productId: "bakery-1", version: "1.0.0", record: async (e) => void recorded.push(e) });

check("suggested questions asked first", r.answers.slice(0, 4).every((a) => a.round === "suggested"), r.answers.slice(0, 4).map((a) => a.round).join(","));
check("never more than 54 questions (limit 60)", world.asks() <= 54, `${world.asks()} asked`);
check("duplicates and near-duplicates asked once", r.answers.filter((a) => /refunds need approval/.test(a.question)).length === 1);
check("unknown person skipped", !r.answers.some((a) => a.persona_id === "nobody"));
check("long question cut to 500", r.answers.every((a) => a.question.length <= 500));
check("budget filled (54 less room for catch-all follow-ups) when the model plans many questions", world.asks() >= 48, `${world.asks()} asked`);
check("catch-all still asked to everyone after a full plan", r.answers.filter((a) => a.round === "catch-all").length === 4, `${r.answers.filter((a) => a.round === "catch-all").length} catch-all`);
check("answers have ids A1..An in order", r.answers.every((a, i) => a.id === `A${i + 1}`));
check("every question and answer recorded", recorded.filter((e) => e.type === "ask_person").length === r.answers.length);
check("missing facts trigger a revision", prompts.some((p) => p.includes("appear nowhere in the draft")));
check("gap round asks the open questions", prompts.some((p) => p.includes("still has these gaps")));
check("gap round includes essentials nobody was asked about", prompts.some((p) => p.includes("still has these gaps") && p.includes("Nobody has been asked yet: Which time zone")));
check("corrected mold kept (has the deposit rule)", r.mold.rules.some((x) => /\$120/.test(x.text)));
check("still-missing facts listed as open questions", r.mold.open_questions.length > 0, `${r.mold.open_questions.length} open`);
check("services filled from the world's tools", r.mold.services.some((s) => s.tool === "orders_confirm") && !r.mold.services.some((s) => s.tool === "ask_person"));
check("model use counted", r.use.calls >= 3 && r.use.tokens > 0, `${r.use.calls} calls, ${r.use.tokens} tokens`);

// --- source checking demotes an unsupported rule ---
const ev = { answers: r.answers, docs: [], request: REQUEST };
const bad = normalizeMold({ rules: [{ id: "R9", text: "Refunds over $999 need the CEO.", source: { kind: "answer", ref: "A99", quote: "CEO" } }] }, { product_id: "p", client_name: "c", mold_version: "1", request: REQUEST, people: [], sources: { questions_asked: 0, docs: [], change_orders: [] } });
const c = checkSources(bad, ev);
check("rule with a made-up source becomes a default", c.demoted.includes("R9") && c.mold.rules.length === 0 && c.mold.defaults.some((d) => d.decision.includes("R9")));
check("missingFacts finds facts the mold lost", missingFacts(c.mold, ev).length > 0);

// --- every writer model down: the answers are kept as a basic mold ---
{
  const down = (async (_u: string, init: RequestInit) => {
    const prompt = JSON.parse(String(init.body)).messages.map((m: any) => m.content).join("\n");
    if (prompt.includes("Write the mold")) return new Response('{"error":{"message":"This model is currently experiencing high demand"}}', { status: 503 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"questions":[],"done":true}' } }] }), { status: 200 });
  }) as typeof fetch;
  const m2 = new Models({ groq: { name: "groq", baseUrl: "http://x", apiKey: "k" } }, routing, { fetch: down, sleep: async () => {} });
  const r2 = await interview({ world: bakeryWorld(), models: m2, request: REQUEST, clientName: "Brightwell Bakery", productId: "bakery-2", version: "1.0.0", record: async () => {} });
  check("writer down: no crash, answers kept as rules with sources", r2.mold.rules.length > 0 && r2.mold.rules.every((x) => x.source.kind === "answer") && r2.notes.some((n) => n.includes("mold draft failed")), `${r2.mold.rules.length} rules`);
}

console.log(failed ? `\n${failed} discovery check(s) failed.` : "\nAll discovery checks passed.");
process.exit(failed ? 1 : 0);

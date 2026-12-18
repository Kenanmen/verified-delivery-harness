// Offline checks for the gate: strict (every check must pass), and a wrong check
// is settled by the arbiter and fixed by the examiner, never by the builder.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildWithGate } from "../src/build-logic.js";
import { Models, loadProviders, loadRouting } from "../src/models.js";
import { LOGIC, scriptedFetch } from "../checks/fake-clients/bakery-scripted.js";
import { TOOLS } from "../checks/fake-clients/bakery.js";
import type { Check } from "../checks/gate/runner.js";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};
const fake = { GEMINI_API_KEY: "x", NVIDIA_API_KEY: "x", GROQ_API_KEY: "x", OPENROUTER_API_KEY: "x" };
const providers = loadProviders(fake);
const models = new Models(providers, loadRouting(fake, providers), { fetch: scriptedFetch(), sleep: async () => {} });
const mold: any = { format: "mold/2", summary: "bakery", work: [{ kind: "order.created", description: "", steps: [] }], rules: [{ id: "R5", text: "Orders over $120 need a 50% deposit.", category: "money", applies_to: ["all"], source: { kind: "answer", ref: "A3" } }], replies: { style: "", signature: null }, defaults: [], success: [] };
const order = { order_id: "X1", customer_id: "C-1", items: [{ kind: "custom_cake", qty: 1, price_cents: 15000 }], total_cents: 15000, pickup_at: "2027-03-05T10:00:00-08:00", status: "new", deposit_paid_cents: 0 };
const good: Check = { id: "C1", title: "50% deposit", rules: ["R5"], critical: true, virtual_now: "2027-03-01T09:00:00-08:00", world: { orders_get: { returns: order }, kitchen_capacity: { returns: { custom_cakes_booked: 0 } } }, steps: [{ deliver: { kind: "order.created", payload: { order_id: "X1" } }, expect: { calls: [{ tool: "payments_charge_deposit", args: { amount: 7500 } }] } }] };
const wrong: Check = { ...good, id: "C2", title: "wrong: expects the whole price as deposit", steps: [{ deliver: { kind: "order.created", payload: { order_id: "X1" } }, expect: { calls: [{ tool: "payments_charge_deposit", args: { amount: 15000 } }] } }] };
const record = (log: any[]) => async (e: Record<string, unknown>) => void log.push(e);
const root = path.resolve(".");

// 1. Strict gate: one failing check means not passed (no 80% rule).
{
  const log: any[] = [];
  const work = await mkdtemp(path.join(tmpdir(), "gate-"));
  const r = await buildWithGate({ harnessRoot: root, workDir: work, gateDir: path.join(work, "gate"), checks: [good, wrong], mold, tools: TOOLS, samples: "", models, rounds: 1, record: record(log) });
  check("strict: 1 of 2 checks failing blocks the gate", !r.score.gate_passed && r.score.passed === 1 && r.score.total === 2, `${r.score.passed}/${r.score.total}`);
  check("same code from the builder stops the fix rounds early", log.some((e) => e.type === "builder_no_change"));
}
// 2. A disputed check, ruled wrong by the arbiter, is fixed by the examiner; the gate then passes.
{
  const log: any[] = [];
  const work = await mkdtemp(path.join(tmpdir(), "gate-"));
  let asked = 0;
  const r = await buildWithGate({
    harnessRoot: root, workDir: work, gateDir: path.join(work, "gate"), checks: [good, wrong], mold, tools: TOOLS, samples: "", models, rounds: 3, record: record(log),
    dispute: async (c) => (asked++, c.id === "C2" ? { ...good, id: "C2", title: "fixed by the examiner" } : null),
  });
  check("a check failing twice goes to dispute, once", asked === 1, `${asked} disputes`);
  check("after the examiner's fix the gate passes on the same code", r.score.gate_passed && r.checks.find((c) => c.id === "C2")?.title === "fixed by the examiner");
  check("the builder's code was never changed for the check", r.code === LOGIC.trim() + "\n" || r.code.includes("DEPOSIT_OVER = 12000"));
}
// 3. If the arbiter sides with the check, it stays and the gate stays closed.
{
  const work = await mkdtemp(path.join(tmpdir(), "gate-"));
  const r = await buildWithGate({ harnessRoot: root, workDir: work, gateDir: path.join(work, "gate"), checks: [good, wrong], mold, tools: TOOLS, samples: "", models, rounds: 2, record: async () => {}, dispute: async () => null });
  check("arbiter sides with the check: gate stays closed", !r.score.gate_passed);
}
console.log(failed ? `\n${failed} gate check(s) failed.` : "\nAll gate checks passed.");
process.exit(failed ? 1 : 0);

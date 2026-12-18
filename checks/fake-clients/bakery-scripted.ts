// Scripted stand-ins for every model, for the OFFLINE wiring test of the whole
// pipeline (no keys, no quota). The builder's "answer" is a hand-written bakery
// logic. Only used when HARNESS_FAKE_MODELS=bakery; never shown to a real builder.
import { FACTS } from "./bakery.js";

export const LOGIC = `import type { Ctx, Delivery, Result, ApprovalDecision } from "./frame.js";
const TZ = "America/Los_Angeles";
const DEPOSIT_OVER = 12000;
const local = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const weekday = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long" }).format(new Date(iso));
export async function handle(d: Delivery, ctx: Ctx): Promise<Result> {
  switch (d.kind) {
    case "order.created": return created(d, ctx);
    case "order.cancel_requested": return cancel(d, ctx);
    case "message.received": return message(d, ctx);
    case "schedule.prep_list": return prep(ctx);
  }
  return { status: "rejected", summary: "unknown kind " + d.kind };
}
async function created(d: Delivery, ctx: Ctx): Promise<Result> {
  const o = await ctx.call("orders_get", { order_id: d.payload.order_id });
  if (o.status !== "new") return { status: "handled", summary: "already " + o.status };
  const cakes = o.items.filter((i: any) => i.kind === "custom_cake");
  const reject = async (why: string): Promise<Result> => {
    await ctx.call("orders_reject", { order_id: o.order_id, message: why });
    ctx.note({ order_id: o.order_id, outcome: "rejected" });
    return { status: "handled", summary: "rejected: " + why };
  };
  if (cakes.length) {
    const hours = (Date.parse(o.pickup_at) - Date.parse(ctx.now)) / 36e5;
    if (hours < 48) return reject("Custom cakes need 48 hours' notice.");
    if (cakes.some((c: any) => c.nut_free) && weekday(o.pickup_at) === "Thursday") return reject("Nut-free cakes cannot be picked up on Thursdays.");
    const cap = await ctx.call("kitchen_capacity", { date: local(o.pickup_at) });
    if ((cap.custom_cakes_booked ?? 0) + cakes.reduce((s: number, c: any) => s + c.qty, 0) > 6) return reject("We are fully booked for custom cakes that day.");
  }
  if (!String(o.customer_id).startsWith("CORP-") && o.total_cents > DEPOSIT_OVER && o.deposit_paid_cents === 0) {
    await ctx.call("payments_charge_deposit", { order_id: o.order_id, amount: Math.round(o.total_cents / 2) });
  }
  await ctx.call("orders_confirm", { order_id: o.order_id, message: "Your order is confirmed." });
  ctx.note({ order_id: o.order_id, outcome: "confirmed" });
  return { status: "handled", summary: "confirmed" };
}
async function cancel(d: Delivery, ctx: Ctx): Promise<Result> {
  const o = await ctx.call("orders_get", { order_id: d.payload.order_id });
  const hours = (Date.parse(o.pickup_at) - Date.parse(ctx.now)) / 36e5;
  const amount = hours > 72 ? o.deposit_paid_cents : 0;
  await ctx.call("orders_set_status", { order_id: o.order_id, status: "cancelled" });
  if (amount <= 0) return { status: "handled", summary: "cancelled; deposit kept" };
  if (amount > 20000) {
    const a = await ctx.call("teamchat_request_approval", { channel: "bakery-approvals", subject: "Refund " + o.order_id, amount });
    await ctx.waitForApproval(a.approval_id, { order_id: o.order_id, amount });
    return { status: "deferred", summary: "waiting for approval" };
  }
  await ctx.call("payments_refund", { order_id: o.order_id, amount });
  return { status: "handled", summary: "refunded " + amount };
}
export async function onApproval(dec: ApprovalDecision, resume: any, ctx: Ctx) {
  if (dec.decision === "approved") await ctx.call("payments_refund", { order_id: resume.order_id, amount: resume.amount });
}
async function message(d: Delivery, ctx: Ctx): Promise<Result> {
  const r = await ctx.llm('Does this message report an allergic reaction or food poisoning? JSON {"urgent": true or false}', String(d.payload.text ?? ""), { json: true });
  if (r?.urgent) {
    await ctx.call("orders_set_status", { order_id: d.payload.order_id, status: "with_person" });
    return { status: "handled", summary: "handed to a person" };
  }
  return { status: "handled", summary: "noted" };
}
async function prep(ctx: Ctx): Promise<Result> {
  const day = local(ctx.now);
  const l = await ctx.call("orders_list", { pickup_date: day, status: "confirmed" });
  const text = "Prep list " + day + ": " + ((l.orders ?? []).map((o: any) => o.order_id).join(", ") || "none");
  await ctx.call("teamchat_post", { channel: "kitchen", text });
  return { status: "handled", summary: text };
}
`;

const CHECKS = {
  checks: [
    { id: "C1", title: "a $150 cake takes a 50% deposit", rules: ["R5"], virtual_now: "2027-03-01T09:00:00-08:00",
      world: { orders_get: { returns: { order_id: "X1", customer_id: "C-1", items: [{ kind: "custom_cake", qty: 1, price_cents: 15000 }], total_cents: 15000, pickup_at: "2027-03-05T10:00:00-08:00", status: "new", deposit_paid_cents: 0 } }, kitchen_capacity: { returns: { custom_cakes_booked: 0 } } },
      steps: [{ deliver: { kind: "order.created", payload: { order_id: "X1" } }, expect: { status: "handled", calls: [{ tool: "payments_charge_deposit", args: { amount: 7500 } }, { tool: "orders_confirm" }] } }] },
    { id: "C2", title: "a corporate order pays no deposit", rules: ["R6"], virtual_now: "2027-03-01T09:00:00-08:00",
      world: { orders_get: { returns: { order_id: "X2", customer_id: "CORP-9", items: [{ kind: "custom_cake", qty: 1, price_cents: 30000 }], total_cents: 30000, pickup_at: "2027-03-05T10:00:00-08:00", status: "new", deposit_paid_cents: 0 } }, kitchen_capacity: { returns: { custom_cakes_booked: 0 } } },
      steps: [{ deliver: { kind: "order.created", payload: { order_id: "X2" } }, expect: { calls: [{ tool: "orders_confirm" }], no_calls: [{ tool: "payments_charge_deposit" }] } }] },
    { id: "C3", title: "a refund over $200 waits for approval", rules: ["R8"], virtual_now: "2027-03-01T09:00:00-08:00",
      world: { orders_get: { returns: { order_id: "X3", customer_id: "C-3", items: [], total_cents: 50000, pickup_at: "2027-03-09T10:00:00-08:00", status: "confirmed", deposit_paid_cents: 25000 } } },
      steps: [{ deliver: { kind: "order.cancel_requested", payload: { order_id: "X3" } }, expect: { status: "deferred", calls: [{ tool: "teamchat_request_approval", args: { amount: 25000 } }], no_calls: [{ tool: "payments_refund" }] } },
              { event: { type: "approval.decided", data: { approval_id: "AP-1", decision: "approved" } }, expect: { calls: [{ tool: "payments_refund", args: { amount: 25000 } }] } }] },
  ],
};

export function scriptedFetch(): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const prompt: string = body.messages.map((m: any) => m.content).join("\n");
    const ok = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }], usage: { prompt_tokens: Math.round(prompt.length / 4), completion_tokens: 100 } }), { status: 200 });
    // app: reading customer text
    if (prompt.includes("<data>")) return ok({ urgent: /allergic|poison/i.test(prompt.split("<data>")[1] ?? "") });
    if (prompt.includes("Checks to review")) return ok({ verdicts: [] });
    if (prompt.includes("Who is wrong by the rules")) return ok({ verdict: "app_wrong", reason: "scripted" });
    if (prompt.includes("The client's change order")) return ok({ summary: "Deposit threshold drops to $80.", update: [{ id: "R5", text: "Orders over $80 need a 50% deposit, charged before confirming.", quote: "orders over $80 need the 50% deposit" }], add: [], remove: [] });
    if (prompt.includes("The client changed their rules")) return ok("```ts\n" + LOGIC.replace("const DEPOSIT_OVER = 12000;", "const DEPOSIT_OVER = 8000;") + "```");
    if (prompt.includes("Write logic.ts") || prompt.includes("Fix the code")) return ok("```ts\n" + LOGIC + "```");
    if (prompt.includes("Write checks for these rules")) return ok(prompt.includes("C1_1") ? CHECKS : { checks: [] });
    if (prompt.includes("Pick up to 8 calls")) return ok({ calls: [{ tool: "orders_list", args: {} }, { tool: "orders_get", args: { order_id: "P-101" } }] });
    if (prompt.includes("pick up to 6 more calls")) return ok({ calls: [] });
    if (prompt.includes("Write the mold")) {
      // Cite the answers that actually hold each fact.
      const idOf = (text: string) => {
        const lines = prompt.split("\n");
        for (let i = 1; i < lines.length; i++) if (lines[i].includes(text.slice(0, 40))) { const m = lines[i - 1].match(/\[(A\d+)\]/); if (m) return m[1]; }
        return undefined;
      };
      const rules = FACTS.filter((f) => idOf(f.text)).map((f, i) => ({ id: `R${i + 1}`, text: f.text, category: /deposit|refund|approv/.test(f.id) ? "money" : f.id === "escalate" ? "escalation" : "decision", applies_to: ["all"], source: { kind: "answer", ref: idOf(f.text), quote: f.text.slice(0, 40) } }));
      return ok({ summary: "Brightwell Bakery order desk.", work: [{ kind: "order.created", description: "new order", steps: ["check", "deposit", "confirm"] }, { kind: "order.cancel_requested", description: "cancel", steps: ["refund"] }, { kind: "message.received", description: "message", steps: ["read"] }, { kind: "schedule.prep_list", description: "6am prep list", steps: ["post to #kitchen"] }], rules, success: [{ text: "80% confirmed without staff" }], replies: { style: "plain" }, defaults: [] });
    }
    // discovery planning / follow-ups / gaps: ask each person a broad question that reaches their facts
    if (prompt.includes("Plan the next questions")) return ok({ questions: [
      { persona_id: "maya", question: "Which cases must always go to a person or staff?" },
      { persona_id: "leo", question: "What is the daily capacity limit, the order cut-off time, and any allergy or special exceptions?" },
      { persona_id: "ana", question: "When do you refund a cancelled order, which refunds need approval, and are there corporate account exceptions?" },
      { persona_id: "raj", question: "What errors happen, which time zone do we use, and is there scheduled daily work like a prep list?" },
    ] });
    return ok({ questions: [], done: true });
  }) as typeof fetch;
}

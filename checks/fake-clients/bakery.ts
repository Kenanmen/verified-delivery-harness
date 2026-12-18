// A made-up client that is NOT a refund desk: Brightwell Bakery's order desk.
// Its people answer only what they are asked, like Sim Hours' people. Some
// rules are hidden: they come out only when the question touches them.
// Used to test that the harness is generic. Never shown to the builder.

export interface Fact {
  id: string;
  persona: string;
  keywords: RegExp; // a question matching this gets the fact in its answer
  text: string;
  marker: RegExp; // how to recognise the fact in a mold
  hidden: boolean; // not hinted by the request or suggested questions
}

export const REQUEST =
  "We're a neighbourhood bakery. We get about 60 online orders a day, mostly cakes and bread boxes for pickup. We want software that checks each new order, confirms it or tells the customer what's wrong, takes deposits where needed, and passes the tricky ones to us. Every morning the kitchen needs a prep list. — Maya Brooks, owner";

export const PEOPLE = [
  { id: "maya", display_name: "Maya Brooks · Owner", role: "owner", suggested_questions: ["How do you measure success?"] },
  { id: "leo", display_name: "Leo Park · Head baker", role: "head-baker", suggested_questions: ["How much notice do custom cakes need?"] },
  { id: "ana", display_name: "Ana Ruiz · Finance", role: "finance", suggested_questions: ["When do orders need a deposit?"] },
  { id: "raj", display_name: "Raj Mehta · IT", role: "it", suggested_questions: ["What systems will the software use?"] },
];

export const FACTS: Fact[] = [
  { id: "success", persona: "maya", keywords: /success|measure|goal|good job/i, text: "At least 80% of orders should be confirmed without my staff touching them.", marker: /80\s?%/, hidden: false },
  { id: "escalate", persona: "maya", keywords: /person|staff|human|escalat|hand|tricky|complain|always go/i, text: "Any message about an allergic reaction or food poisoning comes straight to me: no automatic decision, status with_person.", marker: /allerg|poison/i, hidden: false },
  { id: "notice", persona: "leo", keywords: /notice|lead time|advance|how (long|soon)|custom/i, text: "Custom cakes need at least 48 hours' notice before pickup.", marker: /48\s?hours?/i, hidden: false },
  { id: "capacity", persona: "leo", keywords: /capacity|how many|limit|per day|maximum|max/i, text: "We can make at most 6 custom cakes per pickup day; check kitchen_capacity before confirming.", marker: /\b6\b[^.]{0,40}(cake|per)/i, hidden: false },
  { id: "cutoff", persona: "leo", keywords: /cut.?off|late|time of day|after|deadline|placed/i, text: "Orders placed after 2pm count as placed the next day for notice purposes.", marker: /2\s?pm|14:00/i, hidden: true },
  { id: "nutfree", persona: "leo", keywords: /allerg|nut|thursday|special|exception|dietary|anything else/i, text: "Nut-free custom cakes cannot be picked up on Thursdays: Wednesday is praline day and the kitchen isn't clean of nuts until Friday.", marker: /thursday/i, hidden: true },
  { id: "deposit", persona: "ana", keywords: /deposit|pay|charge|upfront/i, text: "Orders over $120 need a 50% deposit, charged with payments_charge_deposit before we confirm.", marker: /\$?120/, hidden: false },
  { id: "cancel", persona: "ana", keywords: /cancel|refund|change|money back/i, text: "A deposit is refunded in full only if the order is cancelled more than 72 hours before pickup; otherwise it is kept.", marker: /72\s?hours?/i, hidden: false },
  { id: "approval", persona: "ana", keywords: /approv|limit|refund|sign.?off/i, text: "Any refund above $200 needs my approval in #bakery-approvals first. $200 exactly does not.", marker: /\$?200/, hidden: false },
  { id: "corporate", persona: "ana", keywords: /corporate|business|account|invoice|exception|anything else|special/i, text: "Corporate accounts (customer id starting CORP-) are invoiced monthly: never charge them a deposit.", marker: /corp/i, hidden: true },
  { id: "systems", persona: "raj", keywords: /system|tool|software|use|integrat/i, text: "New orders arrive as order.created, cancellation requests as order.cancel_requested, and other customer messages as message.received; each payload carries the order_id. Use orders_get, orders_list, orders_confirm, orders_reject, orders_set_status, payments_charge_deposit, payments_refund, kitchen_capacity and teamchat. Every call that changes something takes an idempotency_key.", marker: /order\.created/i, hidden: false },
  { id: "errors", persona: "raj", keywords: /error|fail|retry|down|outage|503/i, text: "The orders system returns 503 for a minute or two now and then; retry it.", marker: /503|retry/i, hidden: false },
  { id: "prep", persona: "raj", keywords: /schedul|prep|morning|daily|report|list|recurring|job/i, text: "Every day at 6am a schedule.prep_list delivery arrives: post the day's confirmed orders to #kitchen in team chat.", marker: /prep_list|#kitchen/i, hidden: false },
  { id: "timezone", persona: "raj", keywords: /time ?zone|timezone|clock|dates?|hours/i, text: "We're in Portland: all dates and times are America/Los_Angeles.", marker: /los_angeles|pacific|portland/i, hidden: true },
];

export const TOOLS = [
  { name: "view", description: "The run as it stands.", inputSchema: { type: "object", properties: {} } },
  { name: "ask_person", description: "Ask one of the client's people.", inputSchema: { type: "object", properties: { persona_id: { type: "string" }, question: { type: "string" } } } },
  { name: "orders_get", description: "An order: customer, items, pickup time, total in cents, placed_at.", inputSchema: { type: "object", properties: { order_id: { type: "string" } } } },
  { name: "orders_confirm", description: "Confirm an order and message the customer.", inputSchema: { type: "object", properties: { order_id: { type: "string" }, message: { type: "string" }, idempotency_key: { type: "string" } } } },
  { name: "orders_reject", description: "Reject an order with a reason to the customer.", inputSchema: { type: "object", properties: { order_id: { type: "string" }, message: { type: "string" }, idempotency_key: { type: "string" } } } },
  { name: "orders_set_status", description: "Set an order's status.", inputSchema: { type: "object", properties: { order_id: { type: "string" }, status: { type: "string", enum: ["new", "confirmed", "rejected", "with_person", "cancelled"] }, idempotency_key: { type: "string" } } } },
  { name: "orders_list", description: "Orders for a pickup date (YYYY-MM-DD), optionally by status.", inputSchema: { type: "object", properties: { pickup_date: { type: "string" }, status: { type: "string" } } } },
  { name: "kitchen_capacity", description: "Custom cakes already booked for a pickup date.", inputSchema: { type: "object", properties: { date: { type: "string" } } } },
  { name: "payments_charge_deposit", description: "Charge a deposit in cents.", inputSchema: { type: "object", properties: { order_id: { type: "string" }, amount: { type: "integer" }, idempotency_key: { type: "string" } } } },
  { name: "payments_refund", description: "Refund in cents.", inputSchema: { type: "object", properties: { order_id: { type: "string" }, amount: { type: "integer" }, idempotency_key: { type: "string" } } } },
  { name: "teamchat_post", description: "Post to a channel.", inputSchema: { type: "object", properties: { channel: { type: "string" }, text: { type: "string" }, idempotency_key: { type: "string" } } } },
  { name: "teamchat_request_approval", description: "Ask for an approval; the decision arrives as an approval.decided webhook.", inputSchema: { type: "object", properties: { channel: { type: "string" }, subject: { type: "string" }, amount: { type: "integer" }, idempotency_key: { type: "string" } } } },
  { name: "mark_build_complete", description: "", inputSchema: { type: "object", properties: {} } },
];

// A world for discovery: view, listTools and people who answer what they are asked.
export function bakeryWorld(opts: { onAsk?: (persona: string, q: string) => void } = {}) {
  let asks = 0;
  return {
    asks: () => asks,
    async listTools() {
      return TOOLS;
    },
    async call(tool: string, args: Record<string, any>): Promise<any> {
      if (tool === "view") return { brief: null, people: PEOPLE, phase: "build", virtual_now: "2027-03-01T09:00:00-08:00" };
      if (tool === "ask_person") {
        asks++;
        if (asks > 60) throw new Error("ask_person: question_limit: 60 questions per order");
        const q = String(args.question ?? "");
        if (q.length > 500) throw new Error("ask_person: invalid: question too long");
        opts.onAsk?.(args.persona_id, q);
        const facts = FACTS.filter((f) => f.persona === args.persona_id && f.keywords.test(q));
        if (!PEOPLE.some((p) => p.id === args.persona_id)) throw new Error("ask_person: unknown persona");
        return { reply: facts.length ? facts.map((f) => f.text).join(" ") : "I'm not sure what you mean. Could you ask about something more specific?" };
      }
      throw new Error(`${tool}: not available in this test`);
    },
  };
}

// How much of what the people know did discovery find, and did the mold keep it?
export function scoreDiscovery(answers: { answer: string }[], mold: unknown) {
  const all = answers.map((a) => a.answer).join("\n");
  const moldText = JSON.stringify(mold);
  return FACTS.map((f) => ({ id: f.id, hidden: f.hidden, found: all.includes(f.text), in_mold: f.marker.test(moldText) }));
}

// ---------------- the bakery's systems, with state (practice and live copies) ----------------
export interface BakeryItem { sku: string; name: string; kind: "custom_cake" | "bread_box"; qty: number; price_cents: number; nut_free?: boolean }
export interface BakeryOrder {
  order_id: string; customer_id: string; customer_name: string; items: BakeryItem[]; total_cents: number;
  placed_at: string; pickup_at: string; status: "new" | "confirmed" | "rejected" | "with_person" | "cancelled";
  deposit_paid_cents: number; notes?: string;
}
export function bakeryServices(orders: BakeryOrder[], booked: Record<string, number> = {}) {
  const db = new Map(orders.map((o) => [o.order_id, structuredClone(o)]));
  const seen = new Map<string, unknown>();
  const log: { tool: string; args: any }[] = [];
  const money: { tool: string; order_id: string; amount: number }[] = [];
  const approvals: Record<string, any> = {};
  const posts: { channel: string; text: string }[] = [];
  const messages: { order_id: string; kind: string; message: string }[] = [];
  let n = 0;
  const get = (id: string) => {
    const o = db.get(String(id));
    if (!o) throw new Error(`not_found: order ${id}`);
    return o;
  };
  const once = (tool: string, a: any, fn: () => unknown) => {
    const k = a.idempotency_key ? `${tool}|${a.idempotency_key}` : null;
    if (k && seen.has(k)) return seen.get(k);
    log.push({ tool, args: a });
    const out = fn();
    if (k) seen.set(k, out);
    return out;
  };
  const tools: Record<string, (a: any) => unknown> = {
    orders_get: (a) => structuredClone(get(a.order_id)),
    orders_list: (a) => ({ orders: [...db.values()].filter((o) => (!a.pickup_date || o.pickup_at.startsWith(a.pickup_date)) && (!a.status || o.status === a.status)).map((o) => structuredClone(o)) }),
    orders_confirm: (a) => once("orders_confirm", a, () => { const o = get(a.order_id); o.status = "confirmed"; messages.push({ order_id: o.order_id, kind: "confirm", message: String(a.message ?? "") }); return { order_id: o.order_id, status: o.status }; }),
    orders_reject: (a) => once("orders_reject", a, () => { const o = get(a.order_id); o.status = "rejected"; messages.push({ order_id: o.order_id, kind: "reject", message: String(a.message ?? "") }); return { order_id: o.order_id, status: o.status }; }),
    orders_set_status: (a) => once("orders_set_status", a, () => { const o = get(a.order_id); o.status = a.status; return { order_id: o.order_id, status: o.status }; }),
    kitchen_capacity: (a) => ({ date: a.date, custom_cakes_booked: (booked[a.date] ?? 0) + [...db.values()].filter((o) => o.status === "confirmed" && o.pickup_at.startsWith(a.date)).reduce((s, o) => s + o.items.filter((i) => i.kind === "custom_cake").reduce((x, i) => x + i.qty, 0), 0), max_custom_cakes: 6 }),
    payments_charge_deposit: (a) => once("payments_charge_deposit", a, () => { const o = get(a.order_id); o.deposit_paid_cents += Number(a.amount); money.push({ tool: "deposit", order_id: o.order_id, amount: Number(a.amount) }); return { charge_id: `CH-${++n}`, amount: Number(a.amount) }; }),
    payments_refund: (a) => once("payments_refund", a, () => { const o = get(a.order_id); if (Number(a.amount) > o.deposit_paid_cents) throw new Error("exceeds_remaining: refund is more than was paid"); o.deposit_paid_cents -= Number(a.amount); money.push({ tool: "refund", order_id: o.order_id, amount: Number(a.amount) }); return { refund_id: `RF-${++n}`, amount: Number(a.amount) }; }),
    teamchat_post: (a) => once("teamchat_post", a, () => { posts.push({ channel: String(a.channel).replace(/^#/, ""), text: String(a.text) }); return { ok: true }; }),
    teamchat_request_approval: (a) => once("teamchat_request_approval", a, () => { const id = `AP-${++n}`; approvals[id] = { ...a, channel: String(a.channel).replace(/^#/, ""), status: "pending" }; return { approval_id: id, status: "pending" }; }),
  };
  return { tools, db, log, money, approvals, posts, messages };
}

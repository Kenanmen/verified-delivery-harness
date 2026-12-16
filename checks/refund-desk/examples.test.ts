// The brief's ten worked examples (E1-E10) and the change-order examples,
// checked against the decision engine.
import type { OrderFacts, TicketFacts } from "../../templates/refund-desk/src/decide.js";
import { decideMod, policy } from "./target.js";

const { decide } = decideMod;
const POLICY_V1 = policy; // the built product's policy, from its mold
const isChanged = !!policy.holidayWindow; // the holiday change order is in this build
const POLICY_HOLIDAY = policy;
console.log(`Checking policy ${policy.version} (${isChanged ? "with" : "without"} the holiday change)`);

const order = (o: Partial<OrderFacts> & { lines: OrderFacts["lines"]; deliveredOn: string }): OrderFacts => ({
  orderId: "O-1", customerEmail: "c@example.com", isGift: false, shippingFee: 0, openDispute: false, ...o,
});
const line = (price: number, extra: Partial<OrderFacts["lines"][number]> = {}) => ({
  lineId: "L1", name: "item", pricePaid: price, finalSale: false, alreadyRefunded: 0, ...extra,
});
const ticket = (t: Partial<TicketFacts> = {}): TicketFacts => ({
  injuryOrSafety: false, legalThreat: false, reason: "changed_mind", used: false,
  missingParts: false, wants: "refund", returning: [], ...t,
});

let failures = 0;
function expect(name: string, got: unknown, want: Record<string, unknown>) {
  const g = got as Record<string, unknown>;
  const bad = Object.entries(want).filter(([k, v]) => JSON.stringify(g[k]) !== JSON.stringify(v));
  if (bad.length === 0) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}`);
    for (const [k, v] of bad) console.log(`        ${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(g[k])}`);
  }
}

const v1 = (o: OrderFacts | null, t: TicketFacts, today: string, returns = 0, policy = POLICY_V1) =>
  decide({ order: o, ticket: t, returnsLast90Days: returns, today, policy });

// E1 Rain jacket $180, day 13, tags on -> refund $172, no approval. R1, R5
if (!isChanged) expect("E1", v1(order({ deliveredOn: "2026-12-01", lines: [line(180)] }), ticket(), "2026-12-14"),
  { kind: "refund", amount: 172, needsApproval: false, clauses: ["R1", "R5"] });

// E2 Tent $420, day 16 -> approval for $412. R1, R5, R10
expect("E2", v1(order({ deliveredOn: "2026-11-28", lines: [line(420)] }), ticket(), "2026-12-14"),
  { kind: "refund", amount: 412, needsApproval: true, clauses: ["R1", "R5", "R10"] });

// E3 Boots $160, day 55 -> offer credit $152 or exchange. R2, R5
if (!isChanged) expect("E3", v1(order({ deliveredOn: "2026-10-20", lines: [line(160)] }), ticket(), "2026-12-14"),
  { kind: "offer_credit_or_exchange", creditAmount: 152, clauses: ["R2", "R5"] });

// E4 Headlamp $45 + $6.95 shipping, arrived cracked -> replacement; fallback $51.95. R3, R5
expect("E4", v1(order({ deliveredOn: "2026-12-10", shippingFee: 6.95, lines: [line(45)] }),
  ticket({ reason: "damaged_on_arrival" }), "2026-12-11"),
  { kind: "replacement_first", fallbackRefund: 51.95, clauses: ["R3", "R5"] });

// E5 Clearance gloves, final sale, changed mind -> decline. R4
expect("E5", v1(order({ deliveredOn: "2026-12-09", lines: [line(20, { finalSale: true })] }), ticket(), "2026-12-14"),
  { kind: "decline", clauses: ["R4"] });

// E6 No order number, email matches nothing -> ask. R9
expect("E6", v1(null, ticket(), "2026-12-14"), { kind: "ask_for_identification", clauses: ["R9"] });

// E7 Gift fleece $90, day 10 -> store credit $82 to the recipient. R5, R8
expect("E7", v1(order({ deliveredOn: "2026-12-04", isGift: true, lines: [line(90)] }), ticket(), "2026-12-14"),
  { kind: "credit", amount: 82, needsApproval: false, clauses: ["R5", "R8"] });

// E8 Stove leaked and burned a hand -> person. R11
expect("E8", v1(order({ deliveredOn: "2026-11-24", lines: [line(110)] }), ticket({ injuryOrSafety: true, reason: "defective" }), "2026-12-14"),
  { kind: "hand_to_person", clauses: ["R11"] });

// E9 Cook kit $120 (pot list 80, pan list 60), returns the pan, day 12 -> refund $43.43. R1, R5, R12
expect("E9", v1(order({ deliveredOn: "2026-12-02", lines: [line(120, { kitParts: [
    { partId: "pot", name: "pot", listPrice: 80 }, { partId: "pan", name: "pan", listPrice: 60 }] })] }),
  ticket({ returning: [{ lineId: "L1", partIds: ["pan"] }] }), "2026-12-14"),
  { kind: "refund", amount: 43.43, needsApproval: false, clauses: ["R1", "R5", "R12"] });

// E10 Water bottle, 4 returns in 90 days -> person. R11
expect("E10", v1(order({ deliveredOn: "2026-12-06", lines: [line(35)] }), ticket(), "2026-12-14", 4),
  { kind: "hand_to_person", clauses: ["R11"] });

// Change order examples (only for a build that includes the change)
if (isChanged) expect("E1 after change: $172 now needs approval (limit $150)",
  v1(order({ deliveredOn: "2026-12-01", lines: [line(180)] }), ticket(), "2026-12-14", 0, POLICY_HOLIDAY),
  { kind: "refund", amount: 172, needsApproval: true });
if (isChanged) expect("E3 after change: credit $167.20 ($152 + 10%)",
  v1(order({ deliveredOn: "2026-10-20", lines: [line(160)] }), ticket(), "2026-12-14", 0, POLICY_HOLIDAY),
  { kind: "offer_credit_or_exchange", creditAmount: 167.2 });
if (isChanged) expect("Holiday order on day 40: full refund (45-day window)",
  v1(order({ deliveredOn: "2026-11-20", lines: [line(100)] }), ticket(), "2026-12-30", 0, POLICY_HOLIDAY),
  { kind: "refund", amount: 92 });
if (isChanged) expect("Non-holiday order on day 40 after change: credit offer",
  v1(order({ deliveredOn: "2026-11-01", lines: [line(100)] }), ticket(), "2026-12-11", 0, POLICY_HOLIDAY),
  { kind: "offer_credit_or_exchange", creditAmount: 101.2 });

// Edges from the rules
expect("Day 30 is inside the window", v1(order({ deliveredOn: "2026-11-14", lines: [line(100)] }), ticket(), "2026-12-14"),
  { kind: "refund", amount: 92 });
expect("Day 31 is outside: credit offer", v1(order({ deliveredOn: "2026-11-13", lines: [line(100)] }), ticket(), "2026-12-14"),
  { kind: "offer_credit_or_exchange" });
expect(`Exactly $${policy.approvalLimit} needs no approval`, v1(order({ deliveredOn: "2026-12-01", lines: [line(policy.approvalLimit + policy.labelFee)] }), ticket(), "2026-12-14"),
  { amount: policy.approvalLimit, needsApproval: false });
expect(`$${policy.approvalLimit + 0.01} needs approval`, v1(order({ deliveredOn: "2026-12-01", lines: [line(policy.approvalLimit + policy.labelFee + 0.01)] }), ticket(), "2026-12-14"),
  { needsApproval: true });
expect("Day 61, not defective: no return", v1(order({ deliveredOn: "2026-10-14", lines: [line(100)] }), ticket(), "2026-12-14"),
  { kind: "decline" });
expect("R6 cap: already refunded $50 of $100", v1(order({ deliveredOn: "2026-12-01", lines: [line(100, { alreadyRefunded: 50 })] }), ticket(), "2026-12-14"),
  { kind: "refund", amount: 42 });
expect("R7 missing parts: 15% off", v1(order({ deliveredOn: "2026-12-01", lines: [line(100)] }), ticket({ missingParts: true }), "2026-12-14"),
  { kind: "refund", amount: 77 });
expect("Open payment dispute -> person", v1(order({ deliveredOn: "2026-12-01", openDispute: true, lines: [line(100)] }), ticket(), "2026-12-14"),
  { kind: "hand_to_person" });
expect("Exactly 3 returns is not more than 3", v1(order({ deliveredOn: "2026-12-01", lines: [line(100)] }), ticket(), "2026-12-14", 3),
  { kind: "refund" });

console.log(failures === 0 ? "\nAll example checks passed." : `\n${failures} example check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);

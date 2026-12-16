// READ-ONLY dry run against a real Sim Hours run: for tickets already delivered
// to the harness, prints what the refund desk WOULD decide. It makes no change
// in the world (no replies, refunds or statuses): it only reads.
// Usage: npm run dry-run [ticket ids...]   (default: every ticket delivered so far)
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorldClient } from "../src/world.js";
import { createApp } from "../templates/refund-desk/src/app.js";

const dataDir = process.env.HARNESS_DATA_DIR ?? "./data";
const orders = readdirSync(path.join(dataDir, "orders")).filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(path.join(dataDir, "orders", f), "utf8")))
  .filter((o) => o.key && o.kind === "new_product")
  .sort((a, b) => a.received_at.localeCompare(b.received_at));
const order = orders[orders.length - 1];
if (!order) throw new Error("No order found in data/orders.");
const mold = JSON.parse(readFileSync(path.join(dataDir, "products", order.product_id, "mold.json"), "utf8"));
console.log(`Run ${order.run_id} | product ${order.product_id} | policy ${mold.policy.version}\n`);

// The deliveries Sim Hours sent for this product (ticket id, order id, virtual time).
const items = readFileSync(path.join(dataDir, "relay", "items.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  .map((r) => r.item).filter((i) => i?.tool === "deliver" && i.args?.product_id === order.product_id && i.args?.kind === "ticket.created");
const wanted = process.argv.slice(2);
const seen = new Set<string>();
const deliveries = items.filter((i) => (wanted.length === 0 || wanted.includes(i.args.payload.ticket_id)) && !seen.has(i.args.payload.ticket_id) && seen.add(i.args.payload.ticket_id));

const world = new WorldClient(order.world.mcp_url, order.world.app_token, null, "dry-run");
const names = new Set((await world.listTools()).map((t) => t.name));
const app = createApp({ version: "dry-run", policy: mold.policy, world: Object.assign(world, { toolNames: names }), stateDir: await mkdtemp(path.join(tmpdir(), "dry-")) });

for (const i of deliveries) {
  const g: any = await app.preview(i.args);
  const d = g.decision;
  const money = d?.amount ?? d?.creditAmount ?? d?.fallbackRefund;
  console.log(`${i.args.payload.ticket_id} (${i.args.payload.order_id}) day ${g.order ? Math.round((Date.parse(g.today) - Date.parse(g.order.deliveredOn)) / 864e5) : "?"}`);
  console.log(`   "${String(g.text).slice(0, 110)}"`);
  console.log(`   order: ${g.order ? `${g.order.lines.map((l: any) => `${l.name} $${l.pricePaid}${l.finalSale ? " FINAL" : ""}`).join(", ")}${g.order.isGift ? " GIFT" : ""}${g.order.openDispute ? " DISPUTE" : ""}` : "NOT FOUND"} | returns(90d): ${g.returnsCount}`);
  console.log(`   => ${d?.kind}${money !== undefined ? ` $${money}` : ""}${d?.needsApproval || d?.needsApprovalIfCredit ? " (approval)" : ""} ${d?.clauses?.join(", ") ?? ""}\n`);
}
await world.close();

// Checks submit_order and order_status against the contract:
// fast answers, same order_id = one order, unknown ids rejected.
import { readdir } from "node:fs/promises";
import path from "node:path";
import { connect } from "./fake-sim-hours.js";

const client = await connect();
const dataDir = process.env.HARNESS_DATA_DIR ?? "./data";
let allPassed = true;

function check(name: string, pass: boolean, detail = "") {
  allPassed &&= pass;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function call(name: string, args: Record<string, unknown>) {
  const started = Date.now();
  const res = await client.callTool({ name, arguments: args });
  return { ms: Date.now() - started, res, data: res.structuredContent as Record<string, unknown> | undefined };
}

const orderId = `test-order-${Date.now()}`;
const order = {
  order_id: orderId,
  run_id: "test-run-1",
  kind: "new_product",
  client_name: "Halden Trail",
  request_text: "We want software that handles returns and refunds.",
  world: { mcp_url: "https://example.invalid/mcp", factory_token: "f-tok", app_token: "a-tok", expires_at: "2026-12-31T00:00:00Z" },
  virtual_now: "2026-12-14T09:00:00Z",
};

const countOrderFiles = async () =>
  (await readdir(path.join(dataDir, "orders"))).filter((f) => f.endsWith(".json")).length;
const filesBefore = await countOrderFiles();

// 1. First submit: accepted fast.
const first = await call("submit_order", order);
check("submit_order accepted", first.data?.accepted === true);
check("submit_order answered within 10 s", first.ms < 10_000, `${first.ms} ms`);
const productId = first.data?.product_id;
check("submit_order returned a product_id", typeof productId === "string" && productId.length > 0, String(productId));

// 2. Same order again: same answer, no second order.
const again = await call("submit_order", order);
check("repeat order_id: same product_id", again.data?.product_id === productId);
check("repeat order_id: identical answer", JSON.stringify(again.data) === JSON.stringify(first.data), String(again.data?.message));

// 3. Five identical submits at the same moment: still one order.
const racingId = `race-order-${Date.now()}`;
const racing = await Promise.all(
  Array.from({ length: 5 }, () => call("submit_order", { ...order, order_id: racingId })),
);
const racingProducts = new Set(racing.map((r) => r.data?.product_id));
check("5 simultaneous repeats: one product_id", racingProducts.size === 1);
check("2 orders created on disk (not 7)", (await countOrderFiles()) - filesBefore === 2);

// 4. order_status for a known order.
const status = await call("order_status", { order_id: orderId });
check("order_status answered within 5 s", status.ms < 5_000, `${status.ms} ms`);
check("order_status gives a contract state", ["queued", "discovering", "building", "testing", "deploying", "live", "failed"].includes(String(status.data?.state)), String(status.data?.state));

// 5. order_status for an unknown order is an error.
const unknown = await call("order_status", { order_id: "no-such-order" });
check("order_status unknown id is an error", unknown.res.isError === true);

// 6. A change order without product_id is refused.
const badChange = await call("submit_order", { ...order, order_id: `bad-change-${Date.now()}`, kind: "change" });
check("change order without product_id refused", badChange.data?.accepted === false);

await client.close();
console.log(allPassed ? "\nAll order checks passed." : "\nSome order checks FAILED.");
process.exit(allPassed ? 0 : 1);

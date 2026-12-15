// Checks the deliver tool through the real front door.
// No product has a live version yet, so deliveries are rejected, honestly.
import { connect } from "./fake-sim-hours.js";

const client = await connect();
let allPassed = true;
function check(name: string, pass: boolean, detail = "") {
  allPassed &&= pass;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const deliver = async (args: Record<string, unknown>) => {
  const started = Date.now();
  const res = await client.callTool({ name: "deliver", arguments: args });
  return { ms: Date.now() - started, data: res.structuredContent as Record<string, unknown> };
};

// A product the harness has never heard of.
const unknown = await deliver({
  product_id: "no-such-product", request_id: `req-${Date.now()}`, kind: "ticket.created",
  virtual_now: "2026-12-14T09:00:00Z", payload: {},
});
check("unknown product: rejected", unknown.data.status === "rejected", String(unknown.data.summary));
check("answered within 60 s", unknown.ms < 60_000, `${unknown.ms} ms`);

// A real product (placed through submit_order) that has no live version yet.
const order = await client.callTool({
  name: "submit_order",
  arguments: {
    order_id: `deliver-test-${Date.now()}`, run_id: "test-run-1", kind: "new_product",
    client_name: "Halden Trail", request_text: "Returns desk.",
    world: { mcp_url: "https://example.invalid/mcp", factory_token: "f", app_token: "a", expires_at: "2026-12-31T00:00:00Z" },
    virtual_now: "2026-12-14T09:00:00Z",
  },
});
const productId = (order.structuredContent as Record<string, unknown>).product_id as string;
const noLive = await deliver({
  product_id: productId, request_id: `req-${Date.now()}`, kind: "ticket.created",
  virtual_now: "2026-12-14T09:00:00Z", payload: { ticket_id: "T1" },
});
check("known product, not live yet: rejected", noLive.data.status === "rejected", String(noLive.data.summary));
check("served_by_version is 'none'", noLive.data.served_by_version === "none");

await client.close();
console.log(allPassed ? "\nAll deliver checks passed." : "\nSome deliver checks FAILED.");
process.exit(allPassed ? 0 : 1);

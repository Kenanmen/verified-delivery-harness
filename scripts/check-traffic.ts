// Tests the traffic channel's exactly-once rules directly, with a fake app
// that counts how many times it is really called.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DeliveryStore } from "../src/deliveries.js";
import { TrafficChannel, type DeliveryInput, type LiveVersion, type Router } from "../src/traffic.js";

let allPassed = true;
function check(name: string, pass: boolean, detail = "") {
  allPassed &&= pass;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// A fake app: counts real calls per request_id, takes 200 ms like real work.
const calls = new Map<string, number>();
const fakeApp: LiveVersion = {
  version: "v1",
  async handle(d) {
    calls.set(d.request_id, (calls.get(d.request_id) ?? 0) + 1);
    await new Promise((r) => setTimeout(r, 200));
    return { status: "handled", summary: `handled ${d.request_id}` };
  },
};

let isLive = true;
const router: Router = {
  knowsProduct: async (id) => id === "prod-1",
  runIdFor: async () => "run-1",
  liveVersion: () => (isLive ? fakeApp : null),
};

const dataDir = await mkdtemp(path.join(tmpdir(), "traffic-test-"));
const store = new DeliveryStore(dataDir);
await store.init();
let channel = new TrafficChannel(store, router);

const delivery = (request_id: string): DeliveryInput => ({
  product_id: "prod-1",
  request_id,
  kind: "ticket.created",
  virtual_now: "2026-12-14T09:00:00Z",
  payload: { text: "customer message" },
});

// 1. Same request_id twice: the app runs once, same answer both times.
const a1 = await channel.deliver(delivery("req-A"));
const a2 = await channel.deliver(delivery("req-A"));
check("repeat request_id: app called once", calls.get("req-A") === 1, `called ${calls.get("req-A")}x`);
check("repeat request_id: same result", JSON.stringify(a1) === JSON.stringify(a2));
check("result names the version that served it", a1.served_by_version === "v1");

// 2. Five copies at the same moment (a retry arriving mid-processing): app runs once.
const burst = await Promise.all(Array.from({ length: 5 }, () => channel.deliver(delivery("req-B"))));
check("5 simultaneous copies: app called once", calls.get("req-B") === 1, `called ${calls.get("req-B")}x`);
check("5 simultaneous copies: all get the same result", new Set(burst.map((r) => JSON.stringify(r))).size === 1);

// 3. Different request_ids are each handled.
await Promise.all(["req-C", "req-D"].map((id) => channel.deliver(delivery(id))));
check("different request_ids each handled once", calls.get("req-C") === 1 && calls.get("req-D") === 1);

// 4. No live version: rejected, NOT saved, so a later retry can succeed.
isLive = false;
const notRouted = await channel.deliver(delivery("req-E"));
check("no live version: rejected", notRouted.status === "rejected" && notRouted.served_by_version === "none");
check("no live version: app not called", !calls.has("req-E"));
isLive = true;
const retried = await channel.deliver(delivery("req-E"));
check("retry after going live: handled", retried.status === "handled", retried.summary);

// 5. After a restart (a new channel on the same files): saved results still win.
channel = new TrafficChannel(store, router);
const afterRestart = await channel.deliver(delivery("req-A"));
check("after restart: first result returned", JSON.stringify(afterRestart) === JSON.stringify(a1));
check("after restart: app not called again", calls.get("req-A") === 1);

// 6. The delivery log: one line per answer, repeats marked, no customer text.
const lines = (await readFile(path.join(dataDir, "records", "deliveries.jsonl"), "utf8"))
  .trim().split("\n").map((l) => JSON.parse(l));
check("log has one line per answer", lines.length === 12, `${lines.length} lines`);
check("log marks repeats", lines.filter((l) => l.repeat).length === 6);
check("log has no customer text", !lines.some((l) => JSON.stringify(l).includes("customer message")));

console.log(allPassed ? "\nAll traffic checks passed." : "\nSome traffic checks FAILED.");
process.exit(allPassed ? 0 : 1);

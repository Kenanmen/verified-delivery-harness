// End to end on one machine: fake world + real harness (as a child process).
// Order -> discovery -> build -> gate -> deploy -> mark_build_complete ->
// tickets -> approvals (twice) -> change order -> switch -> report_change_live.
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { connect, signedHeaders } from "./fake-sim-hours.js";
import { startFakeWorld } from "./fake-world-server.js";

const HARNESS_PORT = 4400, WORLD_PORT = 4401;
const secret = "whsec_" + Buffer.from("e2e-signing-secret-0123456789").toString("base64");
const webhookSecret = "whsec_" + Buffer.from("e2e-webhook-secret-0123456789").toString("base64");
const line = (id: string, name: string, paid: number, extra: any = {}) => ({ line_id: id, name, paid, list_price: paid, final_sale: false, refunded: 0, credited: 0, remaining: paid, ...extra });
const ship = (paid: number) => ({ line_id: "SHIP", name: "Shipping", kind: "shipping", paid, refunded: 0, remaining: paid });
const order = (id: string, c: string, delivered: string, lines: any[], extra: any = {}) => ({ order_id: id, customer_id: c, customer_email: `${c}@x.com`, gift: false, dispute_open: false, delivered_on: delivered, lines, ...extra });

const world = startFakeWorld(WORLD_PORT, {
  orders: [
    order("HT-1", "c1", "2026-12-01", [line("L1", "Rain jacket", 18000), ship(0)]),
    order("HT-2", "c2", "2026-11-28", [line("L1", "Two-person tent", 42000), ship(0)]),
    order("HT-3", "c3", "2026-10-20", [line("L1", "Hiking boots", 16000), ship(0)]),
    order("HT-21", "c21", "2026-12-01", [line("L1", "Rain jacket", 18000), ship(0)]),
    order("HT-23", "c23", "2026-10-20", [line("L1", "Hiking boots", 16000), ship(0)]),
  ],
  tickets: {
    T1: { customer_id: "c1", text: "Tags on, too big, I want my money back." },
    T2: { customer_id: "c2", text: "The tent is unused, please refund." },
    T3: { customer_id: "c3", text: "Unworn boots, refund please." },
    T21: { customer_id: "c21", text: "Tags on, too big, I want my money back." },
    T23: { customer_id: "c23", text: "Unworn boots, refund please." },
  },
});

const dataDir = await mkdtemp(path.join(tmpdir(), "e2e-harness-"));
const harness = spawn(process.execPath, [...process.execArgv, "src/index.ts"], {
  env: { ...process.env, PORT: String(HARNESS_PORT), SIMHOURS_SIGNING_SECRET: secret, HARNESS_DATA_DIR: dataDir, HARNESS_BUILDER: "template", HARNESS_ALLOW_HTTP_WORLD: "1", PUBLIC_URL: `http://localhost:${HARNESS_PORT}`, GITHUB_APP_ID: "" },
});
let harnessLog = "";
harness.stdout.on("data", (b) => (harnessLog += b));
harness.stderr.on("data", (b) => (harnessLog += b));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 50 && !harnessLog.includes("listening"); i++) await sleep(200);

process.env.SIMHOURS_SIGNING_SECRET = secret;
const sim = await connect(new URL(`http://localhost:${HARNESS_PORT}/mcp`));
const call = async (name: string, args: any) => (await sim.callTool({ name, arguments: args })).structuredContent as any;

let failures = 0;
const check = (name: string, pass: boolean, detail = "") => {
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const waitLive = async (orderId: string) => {
  for (let i = 0; i < 150; i++) {
    const s = await call("order_status", { order_id: orderId });
    if (s.state === "live" || s.state === "failed") return s;
    await sleep(200);
  }
  return call("order_status", { order_id: orderId });
};
const w = { mcp_url: `http://localhost:${WORLD_PORT}/mcp`, factory_token: "ft", app_token: "at", webhook_secret: webhookSecret, expires_at: "2026-12-31T00:00:00Z" };

try {
  // 1. The order.
  const sub = await call("submit_order", { order_id: "ORD-1", run_id: "RUN-1", kind: "new_product", client_name: "Halden Trail", request_text: "Returns desk.", world: w, virtual_now: "2026-12-14T13:00:00Z" });
  check("submit_order accepted", sub.accepted === true, sub.product_id);
  const pid = sub.product_id;
  const st = await waitLive("ORD-1");
  check("order reaches live with release 1.0.0", st.state === "live" && st.release === "1.0.0", JSON.stringify(st));
  const asked = world.calls.filter((c) => c.tool === "ask_person").length;
  check("discovery asked the people", asked >= 10, `${asked} questions`);
  const mbc = world.calls.find((c) => c.tool === "mark_build_complete");
  check("mark_build_complete sent with product_id, version and commit", mbc?.args.release?.product_id === pid && mbc?.args.release?.version === "1.0.0" && /^[0-9a-f]{40}$/.test(mbc?.args.release?.commit_sha), JSON.stringify(mbc?.args.release ?? {}).slice(0, 160));

  // 2. Tickets.
  const d = (t: string, rid: string, now = "2026-12-14T15:00:00Z") => call("deliver", { product_id: pid, request_id: rid, kind: "ticket.created", virtual_now: now, payload: { ticket_id: t, order_id: `HT-${t.slice(1)}` } });
  const r1 = await d("T1", "R1");
  check("E1 handled by 1.0.0: refund $172", r1.status === "handled" && r1.served_by_version === "1.0.0" && world.fw.money.some((m) => m.order_id === "HT-1" && m.amount === 17200), r1.summary);
  const r2 = await d("T2", "R2");
  check("E2 deferred for approval", r2.status === "deferred", r2.summary);
  const r3 = await d("T3", "R3");
  check("E3 offer $152 credit or exchange", r3.summary.includes("$152.00"), r3.summary);
  const r1b = await d("T1", "R1");
  check("same request_id again: same answer", JSON.stringify(r1b) === JSON.stringify(r1));

  // 3. The approval, as a signed webhook, sent twice with the same webhook-id.
  const approvalId = Object.keys(world.fw.approvals)[0];
  const body = JSON.stringify({ type: "approval.decided", timestamp: new Date().toISOString(), data: { approval_id: approvalId, subject: "T2", amount: 41200, decision: "approved", by: "tomas" } });
  const hdr = signedHeaders(webhookSecret, body, "wh-approval-1");
  for (let i = 0; i < 2; i++) await fetch(`http://localhost:${HARNESS_PORT}/webhooks/${encodeURIComponent(pid)}`, { method: "POST", headers: { "Content-Type": "application/json", ...hdr }, body });
  const tent = world.fw.money.filter((m) => m.order_id === "HT-2").reduce((s, m) => s + m.amount, 0);
  check("approval webhook twice: tent refunded $412 exactly once", tent === 41200, `${tent}`);
  const bad = await fetch(`http://localhost:${HARNESS_PORT}/webhooks/${encodeURIComponent(pid)}`, { method: "POST", headers: { "Content-Type": "application/json", ...signedHeaders("whsec_" + Buffer.from("wrong").toString("base64"), body, "wh-x") }, body });
  check("unsigned/wrong-signature webhook rejected", bad.status === 401);

  // 4. The change order, with deliveries arriving during the switch.
  const ch = await call("submit_order", { order_id: "ORD-2", run_id: "RUN-1", kind: "change", product_id: pid, client_name: "Halden Trail", request_text: "Our holiday returns policy starts now. Orders delivered from November 15 to December 31 get 45 days for a full refund; other orders keep 30. Store credit for late returns gets a 10% bonus on the credit amount, after the label fee. And finance wants to see more of the refunds: the approval limit drops to $150. Everything else stays the same.", world: w, virtual_now: "2026-12-14T17:00:00Z" });
  check("change order accepted", ch.accepted === true);
  const during = await Promise.all([1, 2, 3, 4, 5].map((i) => call("deliver", { product_id: pid, request_id: `DURING-${i}`, kind: "ticket.created", virtual_now: "2026-12-14T17:00:00Z", payload: { ticket_id: "T1", order_id: "HT-1" } })));
  check("deliveries during the switch all answered", during.every((x) => x.status === "handled"), during.map((x) => x.served_by_version).join(","));
  const cs = await waitLive("ORD-2");
  check("change live as 1.1.0", cs.state === "live" && cs.release === "1.1.0", JSON.stringify(cs));
  const rcl = world.calls.find((c) => c.tool === "report_change_live");
  check("report_change_live sent for the change order", rcl?.args.order_id === "ORD-2" && rcl?.args.version === "1.1.0");

  // 5. Tickets after the change follow the new policy.
  const r21 = await d("T21", "R21", "2026-12-14T18:00:00Z");
  check("after change: $172 refund now needs approval (limit $150)", r21.status === "deferred" && r21.served_by_version === "1.1.0", r21.summary);
  const r23 = await d("T23", "R23", "2026-12-14T18:00:00Z");
  check("after change: late credit offer $167.20", r23.summary.includes("$167.20"), r23.summary);

  // 6. Re-delivery of an old ticket under a new request_id: no second payment.
  const before = world.fw.money.length;
  await d("T1", "R1-NEW-ID", "2026-12-14T19:00:00Z");
  check("re-delivery under new request_id: no new money", world.fw.money.length === before);
  // 7. A NEW run that reuses the same order id (Sim Hours does this): a new product, built from scratch.
  const sub2 = await call("submit_order", { order_id: "ORD-1", run_id: "RUN-2", kind: "new_product", client_name: "Halden Trail", request_text: "Returns desk.", world: w, virtual_now: "2026-12-14T13:00:00Z" });
  check("new run, same order id: a different product", sub2.accepted === true && sub2.product_id !== pid, sub2.product_id);
  for (let i = 0; i < 150; i++) {
    const s2 = await call("order_status", { order_id: "ORD-1" });
    if (s2.state === "live" || s2.state === "failed") break;
    await sleep(200);
  }
  const builds = world.calls.filter((c) => c.tool === "mark_build_complete").length;
  check("new run built and released again", builds === 2, `${builds} mark_build_complete calls`);
  const fresh = await call("deliver", { product_id: sub2.product_id, request_id: "R1", kind: "ticket.created", virtual_now: "2026-12-14T15:00:00Z", payload: { ticket_id: "T1", order_id: "HT-1" } });
  check("same request id in the new run is handled fresh by its 1.0.0", fresh.status === "handled" && fresh.served_by_version === "1.0.0", fresh.summary);
} catch (e) {
  failures++;
  console.log("ERROR", e);
} finally {
  await sim.close().catch(() => {});
  harness.kill();
  world.close();
  if (failures) console.log("\n--- harness log ---\n" + harnessLog.slice(-4000));
  console.log(failures === 0 ? "\nEnd-to-end: ALL PASSED." : `\nEnd-to-end: ${failures} FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

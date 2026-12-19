import path from "node:path";
import express from "express";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { verifySimHoursRequest } from "./auth.js";
import { DeliveryStore } from "./deliveries.js";
import { Deployments } from "./deploy.js";
import { Factory } from "./factory.js";
import { GitHubApp, githubConfigFromEnv } from "./github.js";
import { createHandlers, type HarnessInfo } from "./handlers.js";
import { OrderStore } from "./orders.js";
import { Records } from "./records.js";
import { startRelay, type WebhookEvent } from "./relay.js";
import { HarnessRouter } from "./router.js";
import { Models, ROLES } from "./models.js";
import { appendFile, mkdir } from "node:fs/promises";
import { registerTools } from "./tools.js";
import { TrafficChannel } from "./traffic.js";

// ---------- configuration (all from the environment; no secrets in code) ----------
const port = Number(process.env.PORT ?? 3000); // the sandbox sets $PORT
const signingSecret = process.env.SIMHOURS_SIGNING_SECRET; // whsec_... (HTTPS transport)
const relayKey = process.env.SIMHOURS_RELAY_KEY; // swrelay.v1... (Relay transport)
const relayUrl = process.env.SIMHOURS_RELAY_URL ?? "https://simhours.10academy.org/api/mcp/relay";
const publicUrl = process.env.PUBLIC_URL ?? null; // HTTPS transport: our public https address
const toleranceSeconds = Number(process.env.SIMHOURS_SIGNATURE_TOLERANCE_SECONDS ?? 300); // guide: 5 minutes
const dataDir = path.resolve(process.env.HARNESS_DATA_DIR ?? process.env.SIMHOURS_WORKDIR ?? "./data");
const harnessRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

if (!signingSecret && !relayKey) {
  console.error("Set SIMHOURS_RELAY_KEY (Relay transport) or SIMHOURS_SIGNING_SECRET (HTTPS transport). Refusing to start.");
  process.exit(1);
}

// ---------- the harness ----------
const orders = new OrderStore(dataDir);
await orders.init();
const deliveryStore = new DeliveryStore(dataDir);
await deliveryStore.init();
const records = new Records(path.join(dataDir, "records"));
const deployments = new Deployments(dataDir);
const ghConfig = githubConfigFromEnv();
const github = ghConfig ? new GitHubApp(ghConfig) : null;
// Models: with keys set, the generic path (models discover, build and check).
// HARNESS_BUILDER=template keeps the interim's refund-desk template path.
let models: Models | null = null;
if (process.env.HARNESS_BUILDER !== "template") {
  try {
    const callLog = path.join(dataDir, "records", "model-calls.jsonl");
    await mkdir(path.dirname(callLog), { recursive: true });
    const onCall = (e: unknown) => appendFile(callLog, JSON.stringify(e) + "\n").catch(() => {});
    if (process.env.HARNESS_FAKE_MODELS === "bakery") {
      // Offline wiring test only: scripted answers instead of real models.
      const { scriptedFetch } = await import("../checks/fake-clients/bakery-scripted.js");
      const fake = { GEMINI_API_KEY: "x", NVIDIA_API_KEY: "x", GROQ_API_KEY: "x", OPENROUTER_API_KEY: "x" };
      const { loadProviders, loadRouting } = await import("./models.js");
      const providers = loadProviders(fake);
      models = new Models(providers, loadRouting(fake, providers), { fetch: scriptedFetch(), onCall });
    } else models = Models.fromEnv(process.env, onCall);
    for (const role of ROLES) console.log(`model ${role}: ${models.routing[role].map((m) => `${m.provider}:${m.model}`).join(" then ")}`);
  } catch (err) {
    console.error(`No models (${err instanceof Error ? err.message : err}); using the template path.`);
  }
}
const factory = new Factory({
  harnessRoot, dataDir, orders, records, deployments, github,
  transport: relayKey ? "relay" : "https",
  publicUrl,
  models,
  gateReleaseBest: process.env.GATE_RELEASE_BEST === "1", // off: the brief's gate releases only when every check passes
});
const traffic = new TrafficChannel(deliveryStore, new HarnessRouter(orders, deployments));

const HARNESS_INFO: HarnessInfo = {
  contract_version: "1",
  name: "verified-delivery-harness",
  version: "0.2.0",
  repo_url: process.env.HARNESS_REPO_URL ?? "",
  harnesses: models ? ["interview", "read-only-probe", "examiner", "builder+gate", "change-reader"] : ["fixed-questions", "template-builder", "fixed-checks"],
  models: models ? [...new Set(Object.values(models.routing).flat().map((m) => `${m.provider}:${m.model}`))] : [],
};
const handlers = createHandlers({ info: HARNESS_INFO, orders, traffic, onNewOrder: (id) => factory.start(id) });

const restored = await factory.restore();
if (restored.length) console.log(`Restored live versions: ${restored.join(", ")}`);

// Webhooks (approval.decided, refund.settled) go to the product's live version.
async function routeWebhook(productId: string | null, ev: WebhookEvent) {
  let pid = productId;
  if (!pid && ev.runId) pid = (await orders.all()).find((o) => o.kind === "new_product" && o.run_id === ev.runId)?.product_id ?? null;
  const app = pid ? deployments.liveApp(pid) : deployments.allLive()[0] ?? null;
  await records.event({ type: "webhook", product_id: pid, webhook_id: ev.webhookId, event: ev.envelope.type, routed: !!app });
  if (!app) return { received: true, note: "no live product for this webhook" };
  return app.handleWebhook({ webhookId: ev.webhookId, envelope: ev.envelope });
}

// Fallback for lost or misread approval webhooks: check pending approvals every 10 s.
setInterval(() => {
  for (const app of deployments.allLive()) app.pollPendingApprovals?.().catch((e) => console.warn("approval poll:", e));
}, 10_000).unref();

// ---------- Relay transport ----------
if (relayKey) {
  startRelay({ url: relayUrl, key: relayKey, handlers, dataDir, pollers: 4, onWebhook: (ev) => routeWebhook(null, ev) }); // 4: the most the relay allows
}

// ---------- HTTPS transport (and /health for any setup) ----------
const app = express();
app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

const verify = (req: express.Request, rawBody: Buffer, secret: string) =>
  verifySimHoursRequest({
    webhookId: req.get("webhook-id"),
    webhookTimestamp: req.get("webhook-timestamp"),
    webhookSignature: req.get("webhook-signature"),
    rawBody,
    secret,
    nowSeconds: Math.floor(Date.now() / 1000),
    toleranceSeconds,
  });

if (signingSecret) {
  app.post("/mcp", express.raw({ type: "*/*", limit: "5mb" }), async (req, res) => {
    const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const check = verify(req, rawBody, signingSecret);
    if (!check.ok) {
      console.warn(`Rejected /mcp call: ${check.reason}`);
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.status(400).json({ error: "body is not valid JSON" });
      return;
    }
    const server = new McpServer({ name: HARNESS_INFO.name, version: HARNESS_INFO.version });
    registerTools(server, handlers);
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  });

  // Outbound webhooks from the world, signed with that run's world.webhook_secret.
  app.post("/webhooks/:productId", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
    const productId = String(req.params.productId);
    const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const order = await orders.findProductOrder(productId);
    const secret = order?.world.webhook_secret as string | undefined;
    if (!order || !secret) {
      res.status(404).json({ error: "unknown product" });
      return;
    }
    const check = verify(req, rawBody, secret);
    if (!check.ok) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const envelope = JSON.parse(rawBody.toString("utf8"));
    const result = await routeWebhook(productId, { webhookId: check.webhookId, runId: order.run_id, envelope: { type: envelope.type, timestamp: envelope.timestamp, data: envelope.data ?? {} } });
    res.json(result ?? { received: true });
  });
}

app.listen(port, (error) => {
  if (error) {
    console.error(`Front door FAILED to start on port ${port}:`, error);
    process.exit(1);
  }
  console.log(`Front door listening on http://localhost:${port} (${relayKey ? "relay" : "https"} transport)`);
});

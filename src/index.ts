import express from "express";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { verifySimHoursRequest } from "./auth.js";
import { OrderStore } from "./orders.js";
import { registerTools, type HarnessInfo } from "./tools.js";
import { DeliveryStore } from "./deliveries.js";
import { TrafficChannel } from "./traffic.js";
import { HarnessRouter } from "./router.js";

// The sandbox tells us which port to use through $PORT.
// On your Mac we fall back to 3000.
const port = Number(process.env.PORT ?? 3000);

// The registration secret Sim Hours shows once when the harness is registered.
const secret = process.env.SIMHOURS_REGISTRATION_SECRET;
if (!secret) {
  console.error("SIMHOURS_REGISTRATION_SECRET is not set. Refusing to start.");
  process.exit(1);
}

// How old a signed request may be. OUR DEFAULT: the brief does not state a value.
const toleranceSeconds = Number(process.env.SIMHOURS_SIGNATURE_TOLERANCE_SECONDS ?? 300);

// Where the harness keeps its working files. These include world tokens: never commit them.
const dataDir = process.env.HARNESS_DATA_DIR ?? "./data";
const orders = new OrderStore(dataDir);
await orders.init();
const deliveries = new DeliveryStore(dataDir);
await deliveries.init();
const traffic = new TrafficChannel(deliveries, new HarnessRouter(orders));

// What `describe` reports about this harness (Factory contract v1).
const HARNESS_INFO: HarnessInfo = {
  contract_version: "1",
  name: "verified-delivery-harness",
  version: "0.1.0",
  repo_url: process.env.HARNESS_REPO_URL ?? "",
  harnesses: [], // coding harnesses: filled in once we register them
  models: [], // models: filled in once we route stages to them
};

// Background work on a new order. Placeholder until discovery is built:
// it only logs, and the order stays "queued".
function onNewOrder(orderId: string): void {
  console.log(`New order queued: ${orderId} (background work not built yet)`);
}

// Layer 3: the MCP server and its tools.
function createMcpServer(): McpServer {
  const server = new McpServer({
    name: HARNESS_INFO.name,
    version: HARNESS_INFO.version,
  });
  registerTools(server, { info: HARNESS_INFO, orders, traffic, onNewOrder });
  return server;
}

// Layer 1: the HTTP server.
const app = express();

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post(
  "/mcp",
  // Keep the body as RAW BYTES: the signature covers the exact bytes Sim Hours sent.
  express.raw({ type: "*/*", limit: "5mb" }),
  async (req, res) => {
    const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

    // The security gate: nothing reaches MCP unless it came from Sim Hours.
    const check = verifySimHoursRequest({
      authorization: req.get("authorization"),
      signature: req.get("x-simhours-signature"),
      rawBody,
      secret,
      nowSeconds: Math.floor(Date.now() / 1000),
      toleranceSeconds,
    });
    if (!check.ok) {
      console.warn(`Rejected /mcp call: ${check.reason}`);
      res.status(401).json({ error: "unauthorized" });
      return;
    }

    // Only now parse the JSON, from the same bytes we verified.
    let body: unknown;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.status(400).json({ error: "body is not valid JSON" });
      return;
    }

    // Layer 2: each MCP request gets a fresh server + transport (stateless mode).
    const server = createMcpServer();
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  },
);

app.listen(port, (error) => {
  // Express 5 passes startup errors (e.g. port already in use) to this callback.
  if (error) {
    console.error(`Front door FAILED to start on port ${port}:`, error);
    process.exit(1);
  }
  console.log(`Front door listening on http://localhost:${port}`);
});

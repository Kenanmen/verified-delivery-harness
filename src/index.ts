import express from "express";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { z } from "zod";

// The sandbox tells us which port to use through $PORT.
// On your Mac we fall back to 3000.
const port = Number(process.env.PORT ?? 3000);

// What `describe` reports about this harness (Factory contract v1).
const HARNESS_INFO = {
  contract_version: "1",
  name: "verified-delivery-harness",
  version: "0.1.0",
  repo_url: process.env.HARNESS_REPO_URL ?? "",
  harnesses: [] as string[], // coding harnesses: filled in once we register them
  models: [] as string[], // models: filled in once we route stages to them
};

// Layer 3: the MCP server and its tools.
function createMcpServer(): McpServer {
  const server = new McpServer({
    name: HARNESS_INFO.name,
    version: HARNESS_INFO.version,
  });

  server.registerTool(
    "describe",
    {
      description: "Who this harness is (Factory contract v1).",
      inputSchema: z.object({}),
      outputSchema: z.object({
        contract_version: z.literal("1"),
        name: z.string(),
        version: z.string(),
        repo_url: z.string(),
        harnesses: z.array(z.string()),
        models: z.array(z.string()),
      }),
    },
    async () => ({
      content: [{ type: "text", text: JSON.stringify(HARNESS_INFO) }],
      structuredContent: HARNESS_INFO,
    }),
  );

  return server;
}

// Layer 1: the HTTP server.
const app = express();
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// Layer 2: each MCP request gets a fresh server + transport (stateless mode).
app.post("/mcp", async (req, res) => {
  const server = createMcpServer();
  const transport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

app.listen(port, (error) => {
  // Express 5 passes startup errors (e.g. port already in use) to this callback.
  if (error) {
    console.error(`Front door FAILED to start on port ${port}:`, error);
    process.exit(1);
  }
  console.log(`Front door listening on http://localhost:${port}`);
});

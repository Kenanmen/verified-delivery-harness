import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deliverInput, orderStates, orderStatusInput, submitOrderInput, type Handlers } from "./handlers.js";

// Registers the four contract tools on an MCP server (HTTPS transport).
// The logic lives in handlers.ts, shared with the Relay transport.

function result<T extends Record<string, unknown>>(data: T) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data };
}

function errorResult(err: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
}

export function registerTools(server: McpServer, handlers: Handlers): void {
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
    async () => result(await handlers.describe()),
  );

  server.registerTool(
    "submit_order",
    {
      description: "Place a new-product or change order (Factory contract v1).",
      inputSchema: submitOrderInput,
      outputSchema: z.object({ accepted: z.boolean(), product_id: z.string(), message: z.string() }),
    },
    async (input) => result(await handlers.submit_order(input)),
  );

  server.registerTool(
    "order_status",
    {
      description: "Where an order stands (Factory contract v1).",
      inputSchema: orderStatusInput,
      outputSchema: z.object({
        state: z.enum(orderStates),
        stage: z.string().optional(),
        note: z.string().optional(),
        release: z.string().optional(),
      }),
    },
    async (input) => {
      try {
        return result(await handlers.order_status(input));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "deliver",
    {
      description: "Live traffic for a product (Factory contract v1).",
      inputSchema: deliverInput,
      outputSchema: z.object({
        request_id: z.string(),
        status: z.enum(["handled", "deferred", "rejected"]),
        served_by_version: z.string(),
        summary: z.string(),
      }),
    },
    async (input) => result(await handlers.deliver(input)),
  );
}

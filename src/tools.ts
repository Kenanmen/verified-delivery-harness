import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { OrderStore, productIdFor, type OrderRecord } from "./orders.js";
import type { TrafficChannel } from "./traffic.js";

export interface HarnessInfo {
  contract_version: "1";
  name: string;
  version: string;
  repo_url: string;
  harnesses: string[];
  models: string[];
}

// Builds an MCP tool result with both a text form and a structured form.
function result<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

// The brief does not give formats for these two fields, so accept a string or a number.
const timeValue = z.union([z.string(), z.number()]);

const orderStates = ["queued", "discovering", "building", "testing", "deploying", "live", "failed"] as const;

export function registerTools(
  server: McpServer,
  deps: {
    info: HarnessInfo;
    orders: OrderStore;
    traffic: TrafficChannel;
    onNewOrder: (orderId: string) => void;
  },
): void {
  const { info, orders, traffic, onNewOrder } = deps;

  // describe: who this harness is. Answers within 5 s.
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
    async () => result({ ...info }),
  );

  // submit_order: accept an order fast, then work on it in the background.
  // Answers within 10 s. The same order_id twice is one order.
  server.registerTool(
    "submit_order",
    {
      description: "Place a new-product or change order (Factory contract v1).",
      inputSchema: z.object({
        order_id: z.string().min(1),
        run_id: z.string().min(1),
        kind: z.enum(["new_product", "change"]),
        product_id: z.string().optional(),
        client_name: z.string(),
        request_text: z.string(),
        world: z.object({
          mcp_url: z.string(),
          factory_token: z.string(),
          app_token: z.string(),
          expires_at: timeValue,
        }),
        virtual_now: timeValue,
        model_gateway: z.unknown().optional(),
      }),
      outputSchema: z.object({
        accepted: z.boolean(),
        product_id: z.string(),
        message: z.string(),
      }),
    },
    async (input) => {
      // A change order must say which product it changes.
      if (input.kind === "change" && !input.product_id) {
        return result({
          accepted: false,
          product_id: "",
          message: "A change order needs product_id.",
        });
      }

      const record: OrderRecord = {
        ...input,
        product_id:
          input.kind === "change" ? input.product_id! : productIdFor(input.client_name, input.order_id),
        received_at: new Date().toISOString(),
        state: "queued",
        stage: null,
        note: "Accepted.",
        release: null,
      };

      const { created, record: stored } = await orders.createIfAbsent(record);
      if (created) {
        // Start the background work. Not awaited: we answer now.
        onNewOrder(stored.order_id);
      }

      return result({
        accepted: true,
        product_id: stored.product_id,
        message: created ? "Order accepted." : "Order already received; same order.",
      });
    },
  );

  // order_status: where an order stands. Answers within 5 s.
  server.registerTool(
    "order_status",
    {
      description: "Where an order stands (Factory contract v1).",
      inputSchema: z.object({ order_id: z.string().min(1) }),
      outputSchema: z.object({
        state: z.enum(orderStates),
        stage: z.string().nullable(),
        note: z.string(),
        release: z.unknown(),
      }),
    },
    async ({ order_id }) => {
      const order = await orders.get(order_id);
      if (!order) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: `Unknown order_id: ${order_id}` }],
        };
      }
      return result({
        state: order.state,
        stage: order.stage,
        note: order.note,
        release: order.release,
      });
    },
  );

  // deliver: live traffic for a product. Passed to the product's live version.
  // Answers within the scenario's deadline. The same request_id twice returns
  // the first result and changes nothing.
  server.registerTool(
    "deliver",
    {
      description: "Live traffic for a product (Factory contract v1).",
      inputSchema: z.object({
        product_id: z.string().min(1),
        request_id: z.string().min(1),
        kind: z.string().min(1),
        virtual_now: timeValue,
        payload: z.unknown(),
      }),
      outputSchema: z.object({
        request_id: z.string(),
        status: z.enum(["handled", "deferred", "rejected"]),
        served_by_version: z.string(),
        summary: z.string(),
      }),
    },
    async (input) => result({ ...(await traffic.deliver(input)) }),
  );
}

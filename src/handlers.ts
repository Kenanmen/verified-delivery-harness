import { z } from "zod";
import { OrderStore, orderKey, productIdFor, type OrderRecord } from "./orders.js";
import type { TrafficChannel } from "./traffic.js";

// The four Factory contract v1 tools as plain functions, shared by the HTTPS
// front door and the Relay transport, so both behave exactly the same.

export interface HarnessInfo {
  contract_version: "1";
  name: string;
  version: string;
  repo_url: string;
  harnesses: string[];
  models: string[];
}

// The guide gives virtual_now and expires_at as ISO strings; numbers are accepted too.
const timeValue = z.union([z.string(), z.number()]);

export const submitOrderInput = z.object({
  order_id: z.string().min(1),
  run_id: z.string().min(1),
  kind: z.enum(["new_product", "change"]),
  product_id: z.string().optional(),
  client_name: z.string(),
  request_text: z.string(),
  // Keep every field Sim Hours sends (webhook_secret, inbound_url, inbound_secret ...).
  world: z.looseObject({
    mcp_url: z.string(),
    factory_token: z.string(),
    app_token: z.string(),
    expires_at: timeValue.optional(),
  }),
  virtual_now: timeValue,
  model_gateway: z.unknown().optional(),
});

export const orderStatusInput = z.object({ order_id: z.string().min(1) });

export const deliverInput = z.object({
  product_id: z.string().min(1),
  request_id: z.string().min(1),
  kind: z.string().min(1),
  virtual_now: timeValue,
  payload: z.unknown(),
});

export const orderStates = ["queued", "discovering", "building", "testing", "deploying", "live", "failed"] as const;

export interface HandlerDeps {
  info: HarnessInfo;
  orders: OrderStore;
  traffic: TrafficChannel;
  onNewOrder: (orderId: string) => void;
}

export function createHandlers(deps: HandlerDeps) {
  const { info, orders, traffic, onNewOrder } = deps;

  return {
    async describe() {
      return { ...info };
    },

    // Accept fast (10 s), work in the background. Idempotent on order_id.
    async submit_order(raw: unknown) {
      const input = submitOrderInput.parse(raw);
      if (input.kind === "change" && !input.product_id) {
        return { accepted: false, product_id: "", message: "A change order needs product_id." };
      }
      const key = orderKey(input.run_id, input.order_id);
      const record: OrderRecord = {
        ...input,
        key,
        // Product ids are unique per run, so a new run never reuses an old product.
        product_id: input.kind === "change" ? input.product_id! : productIdFor(input.client_name, key),
        received_at: new Date().toISOString(),
        state: "queued",
        stage: null,
        note: "Accepted.",
        release: null,
      };
      const { created, record: stored } = await orders.createIfAbsent(record);
      if (created) onNewOrder(stored.key);
      // The same order_id must get exactly the same answer every time (contract rule
      // "idempotent"), so the answer is built only from what was stored the first time.
      return { accepted: true, product_id: stored.product_id, message: "Order accepted." };
    },

    // Where an order stands (5 s). release is a version string, per the guide.
    async order_status(raw: unknown) {
      const { order_id } = orderStatusInput.parse(raw);
      const order = await orders.latestByOrderId(order_id);
      if (!order) throw new Error(`Unknown order_id: ${order_id}`);
      const out: { state: string; stage?: string; note?: string; release?: string } = { state: order.state };
      if (order.stage) out.stage = order.stage;
      if (order.note) out.note = order.note;
      if (typeof order.release === "string") out.release = order.release;
      return out;
    },

    // Live traffic, passed to the product's live version. Idempotent on request_id.
    async deliver(raw: unknown) {
      const input = deliverInput.parse(raw);
      const result = await traffic.deliver(input);
      return { ...result, summary: result.summary.slice(0, 2000) };
    },
  };
}

export type Handlers = ReturnType<typeof createHandlers>;

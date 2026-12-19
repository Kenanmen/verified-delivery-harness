import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Handlers } from "./handlers.js";
import { sleep } from "./world.js";

// The Relay transport (Factory contract v1 guide): the harness connects OUT to
// Sim Hours and pulls work from an inbox, so no public URL is needed.
// Loop: endpoint_inbox_next -> endpoint_inbox_ack -> handle -> endpoint_reply.
// Items: kind "call" (a contract tool call), "health", "webhook", "probe".
// Nothing is signed over the relay: the relay key itself authenticates us.

export interface WebhookEvent {
  webhookId: string;
  runId: string | null;
  envelope: { type: string; timestamp?: string; data: Record<string, unknown> };
}

interface RelayOptions {
  url: string;
  key: string;
  handlers: Handlers;
  onWebhook: (event: WebhookEvent) => Promise<unknown>;
  dataDir: string;
  pollers?: number; // the guide allows at most 4 concurrent polls
}

type Item = Record<string, any>;

// Pulls the tool name and arguments out of a "call" item. The exact item shape
// isn't in the guide, so this accepts the likely layouts; raw items are logged.
function callOf(item: Item): { name: string | null; args: Record<string, unknown> } {
  const req = item.request ?? item.message ?? item.call ?? item.payload ?? {};
  const name =
    item.tool ?? item.name ?? item.tool_name ?? req.tool ?? req.name ?? req.params?.name ?? item.params?.name ?? null;
  const args =
    item.arguments ?? item.args ?? item.input ?? req.arguments ?? req.args ?? req.input ?? req.params?.arguments ??
    item.params?.arguments ?? {};
  return { name, args };
}

function webhookOf(item: Item): WebhookEvent {
  // Call items carry "tool" and "args"; a webhook item may carry its envelope the same way.
  const body = item.args?.envelope ?? item.args?.body ?? (item.args?.type ? item.args : null) ?? item.body ?? item.payload ?? item.webhook ?? item.event ?? item.data ?? {};
  const envelope = typeof body === "string" ? JSON.parse(body) : body;
  const headers = item.headers ?? {};
  return {
    webhookId: String(item.webhook_id ?? item.args?.webhook_id ?? headers["webhook-id"] ?? envelope.webhook_id ?? item.message_id),
    runId: item.run_id ?? envelope.run_id ?? null,
    envelope: { type: envelope.type, timestamp: envelope.timestamp, data: envelope.data ?? {} },
  };
}

export function startRelay(opts: RelayOptions): { stop: () => void } {
  let stopped = false;
  const itemsLog = path.join(opts.dataDir, "relay", "items.jsonl");

  const logItem = async (entry: Record<string, unknown>) => {
    await mkdir(path.dirname(itemsLog), { recursive: true });
    await appendFile(itemsLog, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  };

  const connect = async () => {
    const client = new Client({ name: "verified-delivery-harness-relay", version: "0.2.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(opts.url), {
        requestInit: { headers: { Authorization: `Bearer ${opts.key}` } },
      }),
    );
    return client;
  };

  // Every relay call has a time limit: on a slow or broken connection a call can
  // otherwise hang forever and hold up an order. A timed-out poller reconnects.
  const tool = async (client: Client, name: string, args: Record<string, unknown>) => {
    const limit = name === "endpoint_inbox_next" ? (Number(args.wait_s ?? 20) + 15) * 1000 : 15000;
    let timer: NodeJS.Timeout | undefined;
    const res = await Promise.race([
      client.callTool({ name, arguments: args }),
      new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error(`${name} took longer than ${limit / 1000} s`)), limit))),
    ]).finally(() => clearTimeout(timer));
    const text = (res.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === "text")?.text;
    const data = res.structuredContent ?? (text ? JSON.parse(text) : null);
    if (res.isError) throw new Error(`${name} failed: ${text}`);
    return data as Record<string, any>;
  };

  // The relay says "try again" / "server is busy" when it is overloaded: retry the
  // same call quickly, as long as the item's own deadline allows, instead of giving up.
  const BUSY = /try again|busy|service_unavailable|internal|overloaded|took longer than|fetch failed|ECONNRESET|socket/i;
  const persist = async <T,>(what: () => Promise<T>, deadlineMs: number | undefined): Promise<T> => {
    const until = (deadlineMs ?? Date.now() + 10000) - 300;
    for (let i = 0; ; i++) {
      try {
        return await what();
      } catch (err) {
        if (!BUSY.test(String(err)) || Date.now() + 250 * 2 ** Math.min(i, 3) > until) throw err;
        await sleep(250 * 2 ** Math.min(i, 3));
      }
    }
  };

  const handle = async (item: Item): Promise<{ output?: unknown; error?: { code: string; message?: string } }> => {
    switch (item.kind) {
      case "health":
        return { output: await opts.handlers.describe() };
      case "probe":
        return { output: { ok: true } };
      case "webhook":
        return { output: (await opts.onWebhook(webhookOf(item))) ?? { received: true } };
      case "call": {
        const { name, args } = callOf(item);
        switch (name) {
          case "describe":
            return { output: await opts.handlers.describe() };
          case "submit_order":
            return { output: await opts.handlers.submit_order(args) };
          case "order_status":
            return { output: await opts.handlers.order_status(args) };
          case "deliver":
            return { output: await opts.handlers.deliver(args) };
          default:
            return { error: { code: "unknown_tool", message: String(name) } };
        }
      }
      default:
        return { error: { code: "unsupported_kind", message: String(item.kind) } };
    }
  };

  const poller = async (n: number) => {
    let client: Client | null = null;
    let failures = 0;
    while (!stopped) {
      try {
        client ??= await connect();
        const next = await tool(client, "endpoint_inbox_next", { wait_s: 20 });
        failures = 0;
        const item = next?.item as Item | null;
        if (!item) continue;
        void logItem({ poller: n, item }); // in the background: claim the item first, time counts
        const c = client;
        // Health checks allow 5 s: answer at once, and claim the item only if the relay
        // insists on it (one round-trip saved when it does not).
        if (item.kind === "health" || item.kind === "probe") {
          void (async () => {
            const reply = await handle(item).catch((err) => ({ error: { code: "handler_error", message: String(err) } }));
            let status: unknown = null;
            const dl = Number((item as any).deadline_ms) || undefined;
            try {
              status = await persist(() => tool(c, "endpoint_reply", { message_id: item.message_id, ...reply }), dl);
              if ((status as any)?.status !== "accepted") throw new Error(`reply without claim: ${JSON.stringify(status)}`);
            } catch {
              await persist(() => tool(c, "endpoint_inbox_ack", { message_id: item.message_id }), dl).catch(() => {});
              status = await persist(() => tool(c, "endpoint_reply", { message_id: item.message_id, ...reply }), dl).catch((e) => String(e));
            }
            await logItem({ poller: n, replied: item.message_id, kind: item.kind, status, error: null, fast_path: true });
          })();
          continue;
        }
        const deadline = Number((item as any).deadline_ms) || undefined;
        await persist(() => tool(c, "endpoint_inbox_ack", { message_id: item.message_id }), deadline);
        // Handle without blocking the poller, so a slow delivery doesn't hold up others.
        void (async () => {
          let reply: { output?: unknown; error?: { code: string; message?: string } };
          try {
            reply = await handle(item);
          } catch (err) {
            reply = { error: { code: "handler_error", message: err instanceof Error ? err.message : String(err) } };
          }
          try {
            const status = await persist(() => tool(c, "endpoint_reply", { message_id: item.message_id, ...reply }), deadline);
            await logItem({ poller: n, replied: item.message_id, kind: item.kind, status, error: reply.error ?? null });
          } catch (err) {
            await logItem({ poller: n, reply_failed: item.message_id, error: String(err) });
          }
        })();
      } catch (err) {
        failures++;
        console.warn(`Relay poller ${n}: ${err instanceof Error ? err.message : err}`);
        await client?.close().catch(() => {});
        client = null;
        await sleep(BUSY.test(String(err)) ? Math.min(300 * failures, 2000) : Math.min(500 * 2 ** failures, 10_000));
      }
    }
    await client?.close().catch(() => {});
  };

  const count = Math.min(opts.pollers ?? 2, 4);
  for (let i = 1; i <= count; i++) void poller(i);
  console.log(`Relay connected to ${opts.url} with ${count} pollers`);
  return { stop: () => (stopped = true) };
}

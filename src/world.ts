import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// A connection to the Sim Hours world (world.mcp_url) with one token:
// the factory_token (discovery, practice services, release calls) or the
// app_token (live services in the shift). Retries temporary failures such as
// the help desk's 503s. Every call is logged (without tokens) for the records.

export class WorldError extends Error {
  constructor(
    readonly tool: string,
    readonly code: string,
    message: string,
  ) {
    super(`${tool}: ${code}: ${message}`);
  }
}

const TEMPORARY = /\b(503|502|504|unavailable|temporar|timeout|timed out|try again|brownout|overloaded|rate.?limit|429)\b/i;

export class WorldClient {
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;

  constructor(
    readonly mcpUrl: string,
    private readonly token: string,
    private readonly logFile: string | null = null,
    readonly label = "world",
  ) {}

  // During Sim Hours' "Check contract", mcp_url is synthetic: don't call it.
  get isReal(): boolean {
    // HARNESS_ALLOW_HTTP_WORLD=1 lets local end-to-end tests use a fake world on http://localhost.
    return this.mcpUrl.startsWith("https://") || (process.env.HARNESS_ALLOW_HTTP_WORLD === "1" && this.mcpUrl.startsWith("http://"));
  }

  private async connected(): Promise<Client> {
    if (this.client) return this.client;
    this.connecting ??= (async () => {
      const client = new Client({ name: "verified-delivery-harness", version: "0.2.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
          requestInit: { headers: { Authorization: `Bearer ${this.token}` } },
        }),
      );
      this.client = client;
      return client;
    })().finally(() => (this.connecting = null));
    return this.connecting;
  }

  async listTools(): Promise<{ name: string; inputSchema?: unknown }[]> {
    const client = await this.connected();
    return (await client.listTools()).tools;
  }

  // Calls a world tool and returns its result as data. Retries temporary failures.
  async call<T = any>(tool: string, args: Record<string, unknown>, opts: { retries?: number } = {}): Promise<T> {
    const retries = opts.retries ?? 8;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const started = Date.now();
      try {
        const client = await this.connected();
        const res = await client.callTool({ name: tool, arguments: args });
        const text = (res.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === "text")?.text ?? "";
        let data: any = res.structuredContent;
        if (data === undefined && text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = { text };
          }
        }
        // Sim Hours wraps every answer: {"ok": bool, "data": ..., "error": {code, message} | null}
        const enveloped = data && typeof data === "object" && "ok" in data && ("data" in data || "error" in data);
        const failed = res.isError || (enveloped && data.ok === false);
        if (failed) {
          const e = enveloped ? data.error : data;
          const code = (e && typeof e === "object" ? e.code : e) || "tool_error";
          const message = (e && typeof e === "object" ? e.message : null) || text || "error";
          const err = new WorldError(tool, String(code), String(message));
          await this.log({ tool, args, attempt, ms: Date.now() - started, ok: false, error: err.message });
          if (TEMPORARY.test(`${code} ${message}`) && attempt < retries) {
            lastError = err;
            await sleep(backoff(attempt));
            continue;
          }
          throw err;
        }
        // Inside the envelope, service tools answer {"replayed", "response": {...}, "status", "tool"}.
        let out: any = enveloped ? data.data : data;
        if (out && typeof out === "object" && "response" in out && ("tool" in out || "replayed" in out || "status" in out)) out = out.response;
        // A service can answer "ok" with an error inside, e.g. {"error":"service_unavailable","status":503}.
        if (out && typeof out === "object" && out.error && (Number(out.status) >= 500 || TEMPORARY.test(String(out.error)))) {
          await this.log({ tool, args, attempt, ms: Date.now() - started, ok: false, error: `inner ${out.status} ${out.error}` });
          lastError = new WorldError(tool, String(out.error), `status ${out.status}`);
          if (attempt < retries) {
            await sleep(backoff(attempt));
            continue;
          }
          throw lastError;
        }
        await this.log({ tool, args, attempt, ms: Date.now() - started, ok: true });
        return out as T;
      } catch (err) {
        if (err instanceof WorldError) throw err;
        // Network-level failure: reconnect and retry.
        lastError = err;
        await this.log({ tool, args, attempt, ms: Date.now() - started, ok: false, error: String(err) });
        this.client = null;
        if (attempt < retries) {
          await sleep(backoff(attempt));
          continue;
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => {});
    this.client = null;
  }

  private async log(entry: Record<string, unknown>): Promise<void> {
    if (!this.logFile) return;
    await mkdir(path.dirname(this.logFile), { recursive: true });
    await appendFile(this.logFile, JSON.stringify({ at: new Date().toISOString(), via: this.label, ...entry }) + "\n");
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// About 35 s of retries in all: enough to ride out a help-desk outage inside a 60-120 s delivery.
const backoff = (attempt: number) => Math.min(250 * 2 ** attempt, 8000);

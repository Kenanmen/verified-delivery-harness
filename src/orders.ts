import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile, link, unlink, rename } from "node:fs/promises";
import path from "node:path";

// Order records, one JSON file per order: <dataDir>/orders/<order_id>.json
// These files hold world tokens, so <dataDir> must never be committed.

export type OrderState =
  | "queued"
  | "discovering"
  | "building"
  | "testing"
  | "deploying"
  | "live"
  | "failed";

// Order ids repeat across runs (e.g. "check-order-1" in every practice run),
// so an order is identified by its run AND its order id.
export const orderKey = (runId: string, orderId: string) => `${runId}:${orderId}`;

export interface OrderRecord {
  key: string; // orderKey(run_id, order_id)
  order_id: string;
  run_id: string;
  kind: "new_product" | "change";
  product_id: string;
  client_name: string;
  request_text: string;
  world: {
    mcp_url: string;
    factory_token: string;
    app_token: string;
    expires_at?: string | number;
    webhook_secret?: string;
    inbound_url?: string;
    inbound_secret?: string;
    [key: string]: unknown;
  };
  virtual_now: string | number;
  model_gateway?: unknown;
  // Our bookkeeping:
  received_at: string; // real time we accepted it (ISO)
  state: OrderState;
  stage: string | null;
  note: string;
  release: string | null; // the live version, e.g. "1.0.0"
}

export class OrderStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "orders");
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  private fileFor(key: string): string {
    // Hash the key for the file name, so any characters in an id are safe on disk.
    const safe = createHash("sha256").update(`v2:${key}`).digest("hex").slice(0, 32);
    return path.join(this.dir, `${safe}.json`);
  }

  async get(key: string): Promise<OrderRecord | null> {
    try {
      return JSON.parse(await readFile(this.fileFor(key), "utf8")) as OrderRecord;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  // Creates the order only if no order with this id exists.
  // Returns { created: true } for the first call, and the existing record for repeats.
  // Atomic: write a temp file, then link() it to the final name. link() fails with
  // EEXIST if the final file already exists, so two racing calls can't both create.
  async createIfAbsent(record: OrderRecord): Promise<{ created: boolean; record: OrderRecord }> {
    const final = this.fileFor(record.key);
    const tmp = `${final}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(record, null, 2));
    try {
      await link(tmp, final);
      return { created: true, record };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const existing = await this.get(record.key);
      if (!existing) throw new Error(`Order file vanished: ${record.order_id}`);
      return { created: false, record: existing };
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  // All orders on disk. Fine for a handful of orders per run.
  async all(): Promise<OrderRecord[]> {
    const names = (await readdir(this.dir)).filter((f) => f.endsWith(".json"));
    const records = await Promise.all(
      names.map(async (f) => JSON.parse(await readFile(path.join(this.dir, f), "utf8")) as OrderRecord),
    );
    return records.filter((r) => r.key); // records from before run-scoping are ignored
  }

  // The new_product order that created a product, if any.
  async findProductOrder(productId: string): Promise<OrderRecord | null> {
    return (await this.all()).find((o) => o.kind === "new_product" && o.product_id === productId) ?? null;
  }

  // Replaces an existing order's record without ever leaving a half-written file:
  // write a temp file, then rename() it over the old one (atomic on the same disk).
  // order_status only carries order_id: the most recent order with that id.
  async latestByOrderId(orderId: string): Promise<OrderRecord | null> {
    const matches = (await this.all()).filter((o) => o.order_id === orderId && o.key);
    matches.sort((a, b) => a.received_at.localeCompare(b.received_at));
    return matches[matches.length - 1] ?? null;
  }

  async update(key: string, change: Partial<OrderRecord>): Promise<OrderRecord> {
    const current = await this.get(key);
    if (!current) throw new Error(`Unknown order: ${key}`);
    const next = { ...current, ...change, key: current.key, order_id: current.order_id };
    const final = this.fileFor(key);
    const tmp = `${final}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2));
    await rename(tmp, final);
    return next;
  }
}

// A stable product id for a new product, derived from the order id, so a repeated
// order always gets the same product id.
export function productIdFor(clientName: string, orderId: string): string {
  const slug = clientName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "product";
  const short = createHash("sha256").update(orderId).digest("hex").slice(0, 8);
  return `${slug}-${short}`;
}

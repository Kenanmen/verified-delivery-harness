import { createHash, randomUUID } from "node:crypto";
import { appendFile, link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

// Delivery results and the delivery log.
//   <dataDir>/deliveries/<hash of request_id>.json  the first result for each request_id
//   <dataDir>/records/deliveries.jsonl              one line per answered delivery (for Final 3)

export type DeliveryStatus = "handled" | "deferred" | "rejected";

export interface DeliveryResult {
  request_id: string;
  status: DeliveryStatus;
  served_by_version: string;
  summary: string;
}

// One line of the delivery log. No tokens, no customer text.
export interface DeliveryLogLine {
  request_id: string;
  product_id: string;
  run_id: string | null;
  kind: string;
  status: DeliveryStatus;
  served_by_version: string;
  received_at: string;
  answered_at: string;
  repeat: boolean; // true when this answer came from the saved first result
}

export class DeliveryStore {
  private readonly resultsDir: string;
  private readonly logFile: string;

  constructor(dataDir: string) {
    this.resultsDir = path.join(dataDir, "deliveries");
    this.logFile = path.join(dataDir, "records", "deliveries.jsonl");
  }

  async init(): Promise<void> {
    await mkdir(this.resultsDir, { recursive: true });
    await mkdir(path.dirname(this.logFile), { recursive: true });
  }

  private fileFor(requestId: string): string {
    const safe = createHash("sha256").update(requestId).digest("hex").slice(0, 32);
    return path.join(this.resultsDir, `${safe}.json`);
  }

  // request ids repeat across runs ("CK-1"), so results are keyed by product + request id.
  async getResult(productId: string, requestId: string): Promise<DeliveryResult | null> {
    try {
      return JSON.parse(await readFile(this.fileFor(`${productId}:${requestId}`), "utf8")) as DeliveryResult;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  // Saves the first result for a request_id. If one is already saved, keeps it and returns it.
  // Same atomic temp-file + link() technique as the order store.
  async saveFirstResult(productId: string, result: DeliveryResult): Promise<DeliveryResult> {
    const final = this.fileFor(`${productId}:${result.request_id}`);
    const tmp = `${final}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(result, null, 2));
    try {
      await link(tmp, final);
      return result;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const existing = await this.getResult(productId, result.request_id);
      if (!existing) throw new Error(`Delivery result vanished: ${result.request_id}`);
      return existing;
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  // Appends one line. Each line is a single small write in append mode, so lines
  // from deliveries answered at the same moment don't mix.
  async log(line: DeliveryLogLine): Promise<void> {
    await appendFile(this.logFile, JSON.stringify(line) + "\n");
  }
}

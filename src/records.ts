import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

// Token-free records that become Final 3's files: ledger/, conversations/, deliveries/.

export class Records {
  constructor(readonly dir: string) {}

  private async append(file: string, entry: Record<string, unknown>) {
    const full = path.join(this.dir, file);
    await mkdir(path.dirname(full), { recursive: true });
    await appendFile(full, JSON.stringify(entry) + "\n");
  }

  // One line per stage run: product, stage, harness, model, tokens, cost, time, outcome, commit.
  ledger(entry: {
    product_id: string;
    order_id: string;
    run_id: string;
    stage: string;
    harness: string;
    model: string;
    tokens: number;
    cost_usd: number;
    started_at: string;
    ended_at: string;
    ms: number;
    outcome: string;
    commit: string | null;
    note?: string;
  }) {
    return this.append("ledger.jsonl", entry);
  }

  conversation(productId: string, entry: Record<string, unknown>) {
    return this.append(path.join("conversations", `${productId}.jsonl`), entry);
  }

  event(entry: Record<string, unknown>) {
    return this.append("events.jsonl", { at: new Date().toISOString(), ...entry });
  }
}

// Times a stage and writes its ledger line.
export async function stage<T>(
  records: Records,
  base: { product_id: string; order_id: string; run_id: string },
  name: string,
  harness: string,
  fn: () => Promise<{ value: T; outcome?: string; commit?: string | null; note?: string; model?: string; tokens?: number }>,
): Promise<T> {
  const started = new Date();
  try {
    const { value, outcome, commit, note, model, tokens } = await fn();
    const ended = new Date();
    await records.ledger({
      ...base, stage: name, harness, model: model ?? "none", tokens: tokens ?? 0, cost_usd: 0,
      started_at: started.toISOString(), ended_at: ended.toISOString(), ms: ended.getTime() - started.getTime(),
      outcome: outcome ?? "ok", commit: commit ?? null, note,
    });
    return value;
  } catch (err) {
    const ended = new Date();
    await records.ledger({
      ...base, stage: name, harness, model: "none", tokens: 0, cost_usd: 0,
      started_at: started.toISOString(), ended_at: ended.toISOString(), ms: ended.getTime() - started.getTime(),
      outcome: "failed", commit: null, note: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

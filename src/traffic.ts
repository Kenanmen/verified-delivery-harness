import { DeliveryStore, type DeliveryResult } from "./deliveries.js";

// The traffic channel: passes each delivery to the product's live version,
// exactly once per request_id, and records which version served it.

export interface DeliveryInput {
  product_id: string;
  request_id: string;
  kind: string;
  virtual_now: string | number;
  payload: unknown;
}

// A running version of a product that can handle deliveries.
export interface LiveVersion {
  version: string;
  handle(delivery: DeliveryInput): Promise<Omit<DeliveryResult, "request_id" | "served_by_version">>;
}

// Finds a product's live version. Deployment will provide the real one.
export interface Router {
  liveVersion(productId: string): LiveVersion | null;
  knowsProduct(productId: string): Promise<boolean>;
  runIdFor(productId: string): Promise<string | null>;
}

export class TrafficChannel {
  // Requests being processed right now, so a retry that arrives meanwhile
  // waits for the same result instead of running a second time.
  private readonly inFlight = new Map<string, Promise<DeliveryResult>>();

  constructor(
    private readonly store: DeliveryStore,
    private readonly router: Router,
  ) {}

  async deliver(input: DeliveryInput): Promise<DeliveryResult> {
    const receivedAt = new Date().toISOString();

    // 1. Already answered (even before a restart)? Return the first result, change nothing.
    const saved = await this.store.getResult(input.product_id, input.request_id);
    if (saved) {
      await this.logAnswer(input, saved, receivedAt, true);
      return saved;
    }

    // 2. Being processed right now? Wait for that same result.
    const flightKey = `${input.product_id}:${input.request_id}`;
    const running = this.inFlight.get(flightKey);
    if (running) {
      const result = await running;
      await this.logAnswer(input, result, receivedAt, true);
      return result;
    }

    // 3. First time: process it once.
    const work = this.processOnce(input).finally(() => this.inFlight.delete(flightKey));
    this.inFlight.set(flightKey, work);
    const result = await work;
    await this.logAnswer(input, result, receivedAt, false);
    return result;
  }

  private async processOnce(input: DeliveryInput): Promise<DeliveryResult> {
    // The harness could not route it: nothing reached an app, so this answer is
    // NOT saved as the request's result, and a retry may still succeed.
    if (!(await this.router.knowsProduct(input.product_id))) {
      return this.notRouted(input, `Unknown product_id: ${input.product_id}`);
    }
    const live = this.router.liveVersion(input.product_id);
    if (!live) {
      return this.notRouted(input, `No live version of ${input.product_id} yet.`);
    }

    // The app handled it: save this as THE result for this request_id.
    let outcome: Awaited<ReturnType<LiveVersion["handle"]>>;
    try {
      outcome = await live.handle(input);
    } catch (err) {
      // An unexpected error: answer in time, but don't save it, so a retry runs again.
      // (Money calls carry idempotency keys, so a retry can't pay twice.)
      return { request_id: input.request_id, status: "rejected", served_by_version: live.version, summary: `Error: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500) };
    }
    return this.store.saveFirstResult(input.product_id, {
      request_id: input.request_id,
      served_by_version: live.version,
      ...outcome,
    });
  }

  private notRouted(input: DeliveryInput, summary: string): DeliveryResult {
    return { request_id: input.request_id, status: "rejected", served_by_version: "none", summary };
  }

  private async logAnswer(input: DeliveryInput, result: DeliveryResult, receivedAt: string, repeat: boolean) {
    await this.store.log({
      request_id: input.request_id,
      product_id: input.product_id,
      run_id: await this.router.runIdFor(input.product_id),
      kind: input.kind,
      status: result.status,
      served_by_version: result.served_by_version,
      received_at: receivedAt,
      answered_at: new Date().toISOString(),
      repeat,
    });
  }
}

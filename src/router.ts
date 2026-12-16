import type { Deployments } from "./deploy.js";
import type { OrderStore } from "./orders.js";
import type { LiveVersion, Router } from "./traffic.js";

// Finds where a product's deliveries should go: its live version.
export class HarnessRouter implements Router {
  constructor(
    private readonly orders: OrderStore,
    private readonly deployments: Deployments,
  ) {}

  async knowsProduct(productId: string): Promise<boolean> {
    return (await this.orders.findProductOrder(productId)) !== null;
  }

  async runIdFor(productId: string): Promise<string | null> {
    return (await this.orders.findProductOrder(productId))?.run_id ?? null;
  }

  liveVersion(productId: string): LiveVersion | null {
    return this.deployments.liveVersion(productId);
  }
}

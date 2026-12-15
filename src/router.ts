import type { OrderStore } from "./orders.js";
import type { LiveVersion, Router } from "./traffic.js";

// Finds where a product's deliveries should go.
// Deployment is not built yet, so no product has a live version: liveVersion returns null.
export class HarnessRouter implements Router {
  constructor(private readonly orders: OrderStore) {}

  async knowsProduct(productId: string): Promise<boolean> {
    return (await this.orders.findProductOrder(productId)) !== null;
  }

  async runIdFor(productId: string): Promise<string | null> {
    return (await this.orders.findProductOrder(productId))?.run_id ?? null;
  }

  liveVersion(_productId: string): LiveVersion | null {
    return null; // filled in when deployment exists
  }
}

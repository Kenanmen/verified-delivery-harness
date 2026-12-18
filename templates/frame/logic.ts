// Placeholder: the builder replaces this file with the product's logic.
import type { Ctx, Delivery, Result } from "./frame.js";
export async function handle(_d: Delivery, _ctx: Ctx): Promise<Result> {
  return { status: "rejected", summary: "This product has no logic yet." };
}

// An in-memory Halden Trail world for testing the app: tickets, orders,
// approvals, idempotency keys, and a recorded log of every money movement.
import type { World } from "../../templates/refund-desk/src/app.js";

export interface FakeOrder {
  order_id: string;
  customer_id: string;
  customer_email: string;
  gift: boolean;
  dispute_open: boolean;
  delivered_on: string;
  lines: any[];
}

export function createFakeWorld(opts: { orders: FakeOrder[]; tickets: Record<string, any>; returns?: Record<string, number>; outOfStock?: string[] }) {
  const done = new Map<string, unknown>(); // idempotency_key -> first result
  const money: { tool: string; order_id: string; line_id: string; amount: number; key: string }[] = [];
  const replies: { ticket_id: string; text: string }[] = [];
  const statuses: Record<string, string> = {};
  const approvals: Record<string, any> = {};
  const labels: any[] = [];
  let nextApproval = 1;
  const failNext: Record<string, number> = {};

  const idem = (key: string, fn: () => unknown) => {
    if (done.has(key)) return done.get(key);
    const r = fn();
    done.set(key, r);
    return r;
  };

  const world: World & { failNext: typeof failNext } = {
    failNext,
    toolNames: new Set(["helpdesk_get_ticket", "helpdesk_reply", "helpdesk_note", "helpdesk_set_ticket_status", "helpdesk_customer_returns",
      "payments_get_order", "payments_find_orders", "payments_refund_line", "payments_credit_line", "payments_exchange",
      "payments_replacement", "payments_label", "teamchat_request_approval", "teamchat_get_approval"]),
    async call(tool: string, a: any): Promise<any> {
      if (failNext[tool] && failNext[tool] > 0) {
        failNext[tool]--;
        throw new Error(`${tool}: 503: service unavailable`);
      }
      switch (tool) {
        case "helpdesk_get_ticket": {
          // The real Halden Trail shape (seen in a real run).
          const t = opts.tickets[a.ticket_id];
          if (!t) throw new Error("not_found");
          const o = opts.orders.find((x) => x.customer_id === t.customer_id);
          return {
            merged_into: "", notes: 0, replies: 0, text: t.text, ticket_id: a.ticket_id,
            ticket: { channel: "email", created_at: "2026-12-14T08:20:00-05:00", customer: t.customer_id, email: t.email ?? o?.customer_email ?? "", id: a.ticket_id, order_id: t.order_id ?? "", status: statuses[a.ticket_id] ?? "open", text: t.text },
          };
        }
        case "helpdesk_reply":
          return idem(a.idempotency_key, () => (replies.push({ ticket_id: a.ticket_id, text: a.text }), { ok: true }));
        case "helpdesk_note":
          return idem(a.idempotency_key, () => ({ ok: true }));
        case "helpdesk_set_ticket_status":
          return idem(a.idempotency_key, () => ((statuses[a.ticket_id] = a.status), { ok: true }));
        case "helpdesk_customer_returns":
          return { count: opts.returns?.[a.customer] ?? 0 };
        case "payments_get_order": {
          // The real shape: {order: {id, customer, email, delivered_on, gift, dispute_open, lines: {L1: {...}}}}
          const o = opts.orders.find((x) => x.order_id === a.order_id);
          if (!o) throw new Error("not_found");
          const lines: Record<string, any> = {};
          for (const l of o.lines) lines[l.line_id] = { qty: 1, sku: l.kind === "shipping" ? "shipping" : String(l.name).toLowerCase().replace(/ /g, "-"), parts: l.kit_parts ?? [], ...structuredClone(l) };
          for (const l of Object.values(lines)) delete (l as any).kit_parts;
          return { order: { id: o.order_id, customer: o.customer_id, email: o.customer_email, delivered_on: o.delivered_on, gift: o.gift, dispute_open: o.dispute_open, lines } };
        }
        case "payments_find_orders":
          return { order_ids: opts.orders.filter((o) => o.customer_email === a.query || o.customer_id === a.query).map((o) => o.order_id) };
        case "payments_refund_line":
        case "payments_credit_line":
          return idem(a.idempotency_key, () => {
            const o = opts.orders.find((x) => x.order_id === a.order_id)!;
            const l = o.lines.find((x: any) => x.line_id === a.line_id);
            if (a.amount > l.remaining) throw new Error("exceeds_remaining");
            l.remaining -= a.amount;
            l[tool === "payments_refund_line" ? "refunded" : "credited"] = (l[tool === "payments_refund_line" ? "refunded" : "credited"] ?? 0) + a.amount;
            money.push({ tool, order_id: a.order_id, line_id: a.line_id, amount: a.amount, key: a.idempotency_key });
            return { ok: true };
          });
        case "payments_replacement":
          return idem(a.idempotency_key, () => {
            if (opts.outOfStock?.includes(a.line_id)) return { error: "out_of_stock", sku: String(a.line_id) }; // the real world answers, it does not throw
            return { ok: true };
          });
        case "payments_label":
          return idem(a.idempotency_key, () => (labels.push(a), { ok: true }));
        case "teamchat_request_approval":
          return idem(a.idempotency_key, () => {
            const id = `AP-${nextApproval++}`;
            approvals[id] = { approval_id: id, ...a, status: "pending" };
            return { approval_id: id };
          });
        case "teamchat_get_approval":
          return approvals[a.approval_id];
        default:
          throw new Error(`fake world: unknown tool ${tool}`);
      }
    },
  };
  return { world, money, replies, statuses, approvals, labels };
}
